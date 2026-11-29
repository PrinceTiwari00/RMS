import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { all, db, get, migrate, resetConnection, run, scalar, uuid, withTenant } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createInventoryItem, getInventoryItem, receiveStock } from "@/server/inventory";
import { createMenuItem } from "@/server/menu";
import { setStockLink } from "@/server/sellable-stock";
import { addLine, addLines, approveOrder, cancelOrder, createStaffOrder, getOrder, removeLine, sendToKitchen, updateLine } from "@/server/orders";
import { closeCheck } from "@/server/checkout";
import { markReady } from "./kitchen-actions";
import { guestJoinSession, payGuestOrder, resolveToken, submitGuestOrder } from "@/server/customer";
import { cleanTable, getTables } from "@/server/floor";
import { dayBookReport } from "@/server/daybook";
import { buildZReport } from "@/server/reports";
import { businessDateNow } from "@/domain/time";
import { signInWithPin } from "@/server/staff";
import type { SessionUser } from "@/types";

const directory=fs.mkdtempSync(path.join(os.tmpdir(),"rms-order-payments-"));
process.env.RMS_DB_PATH=path.join(directory,"restaurant.db");
let manager:SessionUser;
beforeAll(()=>{seedIfEmpty();manager=signInWithPin("1357",false).user;});
afterAll(()=>{resetConnection();fs.rmSync(directory,{recursive:true,force:true});});
function stock(amount=100){
  const item=createInventoryItem({name:"Order stock",sku:uuid()},manager);
  receiveStock(item.id,{saleMode:"both",pieces:amount,packSize:12},manager);
  const piece=createMenuItem({name:"Order single",price:1000,course:"drink",station:"bar"});
  const pack=createMenuItem({name:"Order pack",price:10000,course:"drink",station:"bar"});
  setStockLink(item.id,piece.id,"piece",manager);setStockLink(item.id,pack.id,"packet",manager);
  return {item,piece,pack};
}
const draft=(lines:{menuItemId:string;quantity:number}[])=>addLines(createStaffOrder({channel:"takeout",guests:1},manager).id,lines,manager);
function ready(id:string){for(const line of getOrder(id)!.activeItems)markReady(line.id,manager);return getOrder(id)!;}
function visit(){const table=getTables().find(t=>t.status==="available"&&!t.orderId)!;const token=resolveToken(table.label)!.token;const guest=guestJoinSession(token,{name:"Payment test guest"});return {table,token,guest};}
const payments=(id:string)=>Number(scalar("SELECT COUNT(*) FROM payments WHERE order_id=?",id));
const sales=(id:string)=>Number(scalar("SELECT COUNT(*) FROM inventory_transactions WHERE inventory_item_id=? AND reason='sale'",id));

describe("order confirmation, inventory and confirmed income",()=>{
  it.each([["piece",2,2],["pack",2,24],["mixed",2,27]] as const)("deducts %s units at confirmation, once, and not again at payment",(kind,quantity,expected)=>{
    const f=stock();const lines=kind==="mixed"?[{menuItemId:f.pack.id,quantity},{menuItemId:f.piece.id,quantity:3}]:[{menuItemId:kind==="pack"?f.pack.id:f.piece.id,quantity}];
    const order=draft(lines);
    expect(getInventoryItem(f.item.id)?.currentStock).toBe(100);
    sendToKitchen(order.id,manager);
    expect(getInventoryItem(f.item.id)).toMatchObject({currentStock:100-expected,reservedPieces:0,availablePieces:100-expected});
    const count=sales(f.item.id);approveOrder(order.id,manager);expect(sales(f.item.id)).toBe(count);
    const ticket=ready(order.id),requestId=uuid();
    const input={requestId,tenders:[{method:"cash",amount:ticket.total}]};
    const paid=closeCheck(order.id,input,manager);expect(paid.stockMovements).toBe(0);
    expect(closeCheck(order.id,input,manager)).toEqual(paid);
    expect(payments(order.id)).toBe(1);expect(getInventoryItem(f.item.id)?.currentStock).toBe(100-expected);
  });

  it("keeps viewing/drafts undeducted and rechecks current reservations before confirming",()=>{
    const f=stock(30),first=draft([{menuItemId:f.pack.id,quantity:2}]);
    expect(getInventoryItem(f.item.id)).toMatchObject({currentStock:30,reservedPieces:24,availablePieces:6});
    expect(()=>draft([{menuItemId:f.pack.id,quantity:1}])).toThrow(/available/);
    // Simulate an external physical correction after this quote was composed.
    run("UPDATE inventory_items SET current_stock=20 WHERE id=?",f.item.id);
    expect(()=>sendToKitchen(first.id,manager)).toThrow(/insufficient stock/);
    expect(getOrder(first.id)?.status).toBe("open");expect(sales(f.item.id)).toBe(0);
    expect(getInventoryItem(f.item.id)?.currentStock).toBe(20);
  });

  it("prevents duplicate QR submissions and posts later rounds only when approved",()=>{
    const f=stock(),v=visit(),lines=[{menuItemId:f.pack.id,quantity:2}],meta={guestId:v.guest.guest.id,guestName:v.guest.guest.name,requestId:uuid()};
    const first=submitGuestOrder(v.token,lines,meta);const repeated=submitGuestOrder(v.token,lines,meta);
    expect(repeated.order.id).toBe(first.order.id);expect(getOrder(first.order.id)?.activeItems).toHaveLength(1);
    expect(getInventoryItem(f.item.id)?.currentStock).toBe(100);
    approveOrder(first.order.id,manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(76);
    const next=submitGuestOrder(v.token,[{menuItemId:f.piece.id,quantity:3}],{...meta,requestId:uuid()});
    expect(next.requiresStaffApproval).toBe(true);expect(getInventoryItem(f.item.id)?.currentStock).toBe(76);
    approveOrder(first.order.id,manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(73);
    expect(()=>submitGuestOrder(v.token,[{menuItemId:f.piece.id,quantity:9}],meta)).toThrow(/different details/);
    cancelOrder(first.order.id,"Test complete",manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(100);cleanTable(v.table.id,manager);
  });

  it("serializes competing customer confirmations without negative stock",async()=>{
    const f=stock(),visits=[visit(),visit()];
    const previous=get<{value:string}>("SELECT value FROM settings WHERE key='qr_require_staff_approval'");
    run("INSERT OR REPLACE INTO settings (key,value) VALUES ('qr_require_staff_approval','false')");
    try{
      const results=await Promise.allSettled(visits.map(v=>Promise.resolve().then(()=>submitGuestOrder(v.token,[{menuItemId:f.piece.id,quantity:60}],{guestId:v.guest.guest.id,requestId:uuid()}))));
      expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);expect(results.filter(r=>r.status==="rejected")).toHaveLength(1);
      expect(getInventoryItem(f.item.id)?.currentStock).toBe(40);expect(sales(f.item.id)).toBe(1);
    }finally{
      if(previous)run("UPDATE settings SET value=? WHERE key='qr_require_staff_approval'",previous.value);else run("DELETE FROM settings WHERE key='qr_require_staff_approval'");
    }
  });

  it("failed draft payments leave stock, payments and retry records unchanged",()=>{
    const f=stock(),order=draft([{menuItemId:f.pack.id,quantity:2}]),requestId=uuid();
    for(const tender of [{method:"cash",amount:1},{method:"bank",amount:order.total+1},{method:"unknown",amount:order.total},{method:"cash",amount:-1}])expect(()=>closeCheck(order.id,{requestId,tenders:[tender]},manager)).toThrow();
    expect(payments(order.id)).toBe(0);expect(getInventoryItem(f.item.id)?.currentStock).toBe(100);expect(get("SELECT request_id FROM order_requests WHERE request_id=?",requestId)).toBeUndefined();
    closeCheck(order.id,{requestId,tenders:[{method:"bank",amount:order.total}]},manager);
    expect(getInventoryItem(f.item.id)?.currentStock).toBe(76);expect(getOrder(order.id)?.tenders[0]).toMatchObject({method:"bank",paymentCategory:"bank",status:"captured"});
  });

  it("a failed payment on a confirmed order does not deduct or restore stock",()=>{
    const f=stock(),order=draft([{menuItemId:f.piece.id,quantity:3}]);sendToKitchen(order.id,manager);ready(order.id);
    expect(()=>closeCheck(order.id,{tenders:[{method:"bank",amount:1}]},manager)).toThrow();
    expect(getInventoryItem(f.item.id)?.currentStock).toBe(97);expect(sales(f.item.id)).toBe(1);expect(payments(order.id)).toBe(0);
  });

  it("rolls back payment, close and request records if checkout audit writing fails",()=>{
    const f=stock(),order=draft([{menuItemId:f.piece.id,quantity:2}]);sendToKitchen(order.id,manager);const ticket=ready(order.id);
    db().exec("CREATE TRIGGER fail_checkout_audit BEFORE INSERT ON audit_log WHEN NEW.action='pos.checkout' BEGIN SELECT RAISE(ABORT,'Audit unavailable'); END");
    const input={requestId:uuid(),tenders:[{method:"cash",amount:ticket.total}]};
    try{expect(()=>closeCheck(order.id,input,manager)).toThrow("Audit unavailable");}finally{db().exec("DROP TRIGGER fail_checkout_audit");}
    expect(payments(order.id)).toBe(0);expect(getOrder(order.id)?.status).toBe("sent");expect(getInventoryItem(f.item.id)?.currentStock).toBe(98);
    closeCheck(order.id,input,manager);expect(payments(order.id)).toBe(1);
  });

  it("rolls back stock and order confirmation together when its audit fails",()=>{
    const f=stock(),order=draft([{menuItemId:f.pack.id,quantity:2}]);
    db().exec("CREATE TRIGGER fail_send_audit BEFORE INSERT ON audit_log WHEN NEW.action='pos.send' BEGIN SELECT RAISE(ABORT,'Audit unavailable'); END");
    try{expect(()=>sendToKitchen(order.id,manager)).toThrow("Audit unavailable");}finally{db().exec("DROP TRIGGER fail_send_audit");}
    expect(getOrder(order.id)?.status).toBe("open");expect(getInventoryItem(f.item.id)?.currentStock).toBe(100);expect(sales(f.item.id)).toBe(0);
    sendToKitchen(order.id,manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(76);
  });

  it("records Cash/Bank income once, excludes change, and includes tips only once",()=>{
    const baseline=dayBookReport(businessDateNow()),f=stock();
    const cash=draft([{menuItemId:f.piece.id,quantity:1}]),bank=draft([{menuItemId:f.pack.id,quantity:1}]);
    closeCheck(cash.id,{tenders:[{method:"cash",amount:cash.total+5000,tip:100}]},manager);
    closeCheck(bank.id,{tenders:[{method:"bank",amount:bank.total,tip:200}]},manager);
    expect(getOrder(cash.id)?.tenders[0].paymentCategory).toBe("cash");
    expect(getOrder(bank.id)?.tenders[0].paymentCategory).toBe("bank");
    const book=dayBookReport(businessDateNow());expect(book.totals.posIncome-baseline.totals.posIncome).toBe(cash.total+bank.total+300);
    expect(book.totals.cashPos-baseline.totals.cashPos).toBe(cash.total+100);
    const report=buildZReport(businessDateNow());expect(report.tenders.every(t=>["cash","bank"].includes(t.method))).toBe(true);
    expect(report.tenders.find(t=>t.method==="cash")?.amount).toBe(book.totals.cashPos);
    expect(report.tenders.find(t=>t.method==="bank")?.amount).toBe(book.entries.filter(e=>e.source==="pos"&&e.method==="bank").reduce((sum,e)=>sum+e.amount,0));
    expect(dayBookReport(businessDateNow())).toEqual(book);
  });

  it("records online partial payments once and counter checkout collects only the remainder",()=>{
    const f=stock(),v=visit(),submitted=submitGuestOrder(v.token,[{menuItemId:f.pack.id,quantity:1}],{guestId:v.guest.guest.id});approveOrder(submitted.order.id,manager);const ticket=ready(submitted.order.id);
    const input={method:"bank",amount:Math.floor(ticket.total/2),tip:100,requestId:uuid()};
    const first=payGuestOrder(v.token,ticket.id,input);expect(payGuestOrder(v.token,ticket.id,input)).toEqual(first);expect(payments(ticket.id)).toBe(1);
    const result=closeCheck(ticket.id,{requestId:uuid(),tenders:[{method:"cash",amount:first.remainingDue}]},manager);
    expect(result.grandTotal).toBe(ticket.total+100);expect(payments(ticket.id)).toBe(2);expect(getInventoryItem(f.item.id)?.currentStock).toBe(88);
    const income=dayBookReport(ticket.businessDate!).entries.filter(e=>e.reference===ticket.id);expect(income.reduce((sum,e)=>sum+e.amount,0)).toBe(ticket.total+100);cleanTable(v.table.id,manager);
  });

  it("restores cancelled/voided quantities once and preserves paid payment history",()=>{
    const f=stock(),order=draft([{menuItemId:f.pack.id,quantity:2}]);sendToKitchen(order.id,manager);
    updateLine(order.id,order.items[0].id,{quantity:3},manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(64);
    updateLine(order.id,order.items[0].id,{quantity:1},manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(88);
    removeLine(order.id,order.items[0].id,"Mistaken line",manager);removeLine(order.id,order.items[0].id,"Repeated",manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(100);
    const second=draft([{menuItemId:f.piece.id,quantity:4}]);sendToKitchen(second.id,manager);cancelOrder(second.id,"Wrong ticket",manager);cancelOrder(second.id,"Repeat cancellation",manager);expect(getInventoryItem(f.item.id)?.currentStock).toBe(100);
    expect(dayBookReport(businessDateNow()).entries.some(e=>e.reference===second.id)).toBe(false);
    const paid=draft([{menuItemId:f.piece.id,quantity:2}]);closeCheck(paid.id,{tenders:[{method:"cash",amount:paid.total}]},manager);
    expect(()=>cancelOrder(paid.id,"Cannot auto refund",manager)).toThrow(/payment/);expect(payments(paid.id)).toBe(1);expect(getInventoryItem(f.item.id)?.currentStock).toBe(98);
    const paymentId=getOrder(paid.id)!.tenders[0].id!;run("UPDATE payments SET status='refunded' WHERE id=?",paymentId);
    expect(dayBookReport(businessDateNow()).entries.some(e=>e.reference===paid.id)).toBe(false);expect(payments(paid.id)).toBe(1);expect(getInventoryItem(f.item.id)?.currentStock).toBe(98);
  });

  it("keeps legacy payment rows and safely backfills just their income category",()=>{
    withTenant({tenantId:"legacy-payments",dbPath:path.join(directory,"legacy.db")},()=>{
      migrate();db().exec("ALTER TABLE payments DROP COLUMN payment_category");
      run("INSERT INTO orders(id,status,total,business_date) VALUES ('old-cash','closed',100,'2020-01-01'),('old-bank','closed',200,'2020-01-01')");
      run("INSERT INTO payments(id,order_id,method,amount,business_date) VALUES ('cash-payment','old-cash','cash',100,'2020-01-01'),('bank-payment','old-bank','esewa',200,'2020-01-01')");
      migrate();migrate();expect(all("SELECT id,method,amount,payment_category FROM payments ORDER BY id")).toEqual([{id:"bank-payment",method:"esewa",amount:200,payment_category:"bank"},{id:"cash-payment",method:"cash",amount:100,payment_category:"cash"}]);
      expect(db().prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");expect(db().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    resetConnection();migrate();expect(db().prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");expect(db().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
