import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { all, get, migrate, resetConnection, run, scalar } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { getRoles, signInWithPin } from "@/server/staff";
import { loadUser } from "@/server/identity";
import { buildBootstrap } from "@/server/state";
import { dispatch, routeTable } from "@/server/router";
import { PERMISSIONS, permissionsFor } from "@/domain/permissions";
import { NAV } from "@/domain/navigation";
import { notificationFeed } from "@/server/notifications";
import { createInventoryItem, getInventoryItem, receiveStock, updateInventoryItem } from "@/server/inventory";
import { createMenuItem, deleteMenuItem, getMenuItem, refreshItemCost } from "@/server/menu";
import { setStockLink } from "@/server/sellable-stock";
import { deleteTable, getTable } from "@/server/floor";
import { nowStamp } from "@/domain/time";
import "@/server/routes";
import type { SessionUser } from "@/types";

process.env.RMS_DB_PATH=":memory:";
let manager:SessionUser;
beforeAll(()=>{seedIfEmpty();manager=signInWithPin("1357",false).user;});
afterAll(()=>resetConnection());
const archived=["vendors","purchase_orders","po_items","po_transmissions","recipes","waitlist_parties","reservations","guest_alerts"];
describe("approved recipe, supplier and host-only retirement",()=>{
 it("removes dedicated API registrations even for legacy callers holding retired grants",async()=>{
  const paths=[['GET','recipes'],['POST','recipes/item/components'],['DELETE','recipes/item/components/stock'],['POST','menu/items/item/recost'],['GET','vendors'],['POST','vendors'],['GET','purchase-orders'],['POST','purchase-orders/order/receive'],['GET','host'],['POST','host/reservations'],['POST','host/waitlist'],['GET','floor/suggest'],['POST','floor/tables/table/seat'],['POST','floor/tables/table/status']];
  const legacy={...manager,permissions:[...manager.permissions,"admin.recipes","admin.purchasing","host.waitlist"]} as SessionUser;
  for(const[method,path]of paths)expect((await dispatch({method,segments:path.split('/'),query:new URLSearchParams(),body:{},user:legacy})).kind,path).toBe('no-match');
  expect(routeTable().some(r=>/^\/(recipes|vendors|purchase-orders|host)(\/|$)/.test(r.pattern))).toBe(false);
 });
 it("removes retired navigation and capabilities without widening shared permissions",()=>{
  const links=NAV.flatMap(group=>group.items.map(item=>item.href));
  for(const url of ['/admin/recipes','/admin/vendors','/host'])expect(links).not.toContain(url);
  for(const key of ['admin.recipes','admin.purchasing','host.waitlist']){expect(Object.keys(PERMISSIONS)).not.toContain(key);expect(permissionsFor('manager',['*'])).not.toContain(key);}
  expect(links).toContain('/floor');expect(links).toContain('/admin/floorplan');expect(links).toContain('/kitchen');
  expect(permissionsFor('cook')).not.toContain('admin.inventory');
 });
 it("treats persisted retired grants as inert while preserving each remaining role grant",()=>{
  const role=get<{id:string}>("SELECT id FROM roles WHERE name='manager'")!.id;
  const original=loadUser(manager.id)!.permissions;
  for(const permission of ['admin.recipes','admin.purchasing','host.waitlist'])run('INSERT OR IGNORE INTO role_permissions(role_id,permission) VALUES(?,?)',role,permission);
  expect(loadUser(manager.id)!.permissions).toEqual(original);
  expect(getRoles().find(entry=>entry.id===role)!.permissions).toEqual(original);
 });
 it("keeps all archived records and foreign keys through migration and bootstrap",()=>{
  const table=get<{id:string}>('SELECT id FROM tables LIMIT 1')!.id;
  const item=get<{id:string}>('SELECT id FROM inventory_items LIMIT 1')!.id;
  const menu=get<{id:string}>('SELECT id FROM menu_items LIMIT 1')!.id;
  run("INSERT INTO vendors(id,name) VALUES('archive-vendor','Archived supplier')");
  run("INSERT INTO purchase_orders(id,po_number,vendor_id,status,total) VALUES('archive-po','PO-HISTORY','archive-vendor','received',2400)");
  run("INSERT INTO po_items(id,po_id,inventory_item_id,quantity_packs,unit_price,pack_size_snapshot) VALUES('archive-po-line','archive-po',?,1,2400,24)",item);
  run("INSERT INTO po_transmissions(id,po_id,payload) VALUES('archive-transmission','archive-po','Historical document')");
  run("INSERT INTO recipes(menu_item_id,inventory_item_id,quantity_required) VALUES(?,?,2)",menu,item);
  run("INSERT INTO waitlist_parties(id,guest_name,table_id,status) VALUES('archive-waitlist','Archived party',?,'seated')",table);
  run("INSERT INTO reservations(id,guest_name,reservation_at,table_id) VALUES('archive-reservation','Archived guest','2026-11-01 18:00:00',?)",table);
  run("INSERT INTO guest_alerts(id,party_id,message) VALUES('archive-alert','archive-waitlist','Historical SMS')");
  const before=archived.map(table=>all(`SELECT * FROM ${table}`));migrate();
  const state=buildBootstrap(manager,null);expect(state.menu.length).toBeGreaterThan(0);expect(state.tables.length).toBeGreaterThan(0);
  expect(archived.map(table=>all(`SELECT * FROM ${table}`))).toEqual(before);expect(all('PRAGMA foreign_key_check')).toEqual([]);
 });
 it("preserves archived booking notifications without offering dead booking links",()=>{
  run("INSERT INTO staff_notifications(id,event_key,kind,title,message,created_at,created_ms) VALUES('archived-booking','archived-booking','reservation','Old booking','Historical alert',?,?)",nowStamp(),Date.now());
  expect(notificationFeed(manager).notifications.some(n=>n.id==='archived-booking')).toBe(false);
  expect(scalar("SELECT COUNT(*) FROM staff_notifications WHERE id='archived-booking'")).toBe(1);
 });
 it("keeps stock addition and selling-unit costs independent of archived suppliers/recipes",()=>{
  const item=createInventoryItem({name:'Shared stock remains',sku:'RETAINED-STOCK'},manager);
  expect(item).not.toHaveProperty('vendorId');expect(item).not.toHaveProperty('recipesUsedIn');
  receiveStock(item.id,{saleMode:'both',packSize:12,packets:5,pieces:3},manager);
  expect(getInventoryItem(item.id)!.availablePieces).toBe(63);
  const dish=createMenuItem({name:'Historical dish cost',price:10000});
  run('UPDATE menu_items SET cost=900 WHERE id=?',dish.id);
  run('INSERT INTO recipes(menu_item_id,inventory_item_id,quantity_required) VALUES(?,?,10)',dish.id,item.id);
  updateInventoryItem(item.id,{unitCost:2500},manager);
  expect(refreshItemCost(dish.id)).toBe(900);expect(getMenuItem(dish.id)!.cost).toBe(900);
  expect(()=>deleteMenuItem(dish.id)).toThrow(/archived recipe references/);
  expect(scalar('SELECT COUNT(*) FROM recipes WHERE menu_item_id=?',dish.id)).toBe(1);
  const packet=createMenuItem({name:'Retained packed sale',price:36000});setStockLink(item.id,packet.id,'packet',manager);
  expect(refreshItemCost(packet.id)).toBe(30000);
 });
 it("protects menu records referenced by historical receipts with a clear validation error",()=>{
  const item=get<{id:string}>(`SELECT mi.id FROM menu_items mi WHERE EXISTS(SELECT 1 FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.menu_item_id=mi.id AND o.status='closed') AND NOT EXISTS(SELECT 1 FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.menu_item_id=mi.id AND o.status!='closed') LIMIT 1`)!;
  expect(item).toBeTruthy();
  const before=all('SELECT * FROM order_items WHERE menu_item_id=?',item.id);
  expect(()=>deleteMenuItem(item.id)).toThrow(/historical ticket/);
  expect(all('SELECT * FROM order_items WHERE menu_item_id=?',item.id)).toEqual(before);
  expect(getMenuItem(item.id)).toBeTruthy();expect(all('PRAGMA foreign_key_check')).toEqual([]);
 });
 it("protects table history and QR references instead of failing a foreign key or cascading customer records",()=>{
  const table=get<{id:string}>(`SELECT t.id FROM tables t WHERE EXISTS(SELECT 1 FROM orders o WHERE o.table_id=t.id AND o.status='closed') AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.table_id=t.id AND o.status IN ('open','sent')) LIMIT 1`)!;
  expect(table).toBeTruthy();
  const before=all('SELECT * FROM qr_tokens WHERE table_id=?',table.id);
  expect(()=>deleteTable(table.id)).toThrow(/historical activity/);
  expect(getTable(table.id)).toBeTruthy();expect(all('SELECT * FROM qr_tokens WHERE table_id=?',table.id)).toEqual(before);
  expect(all('PRAGMA foreign_key_check')).toEqual([]);
 });
});
