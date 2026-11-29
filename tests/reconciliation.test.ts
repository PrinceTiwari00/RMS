import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { all, db, get, migrate, resetConnection, run, scalar, uuid, withTenant } from "@/db/client";
import { addReconcileEntry, openReconciliationDay, reconciliationReport, reviewReconciliation, saveReconcileDraft } from "@/server/reconciliation";
import { buildZReport, closeBusinessDay, reopenBusinessDay } from "@/server/reports";
import { addDayBookEntry, voidDayBookEntry } from "@/server/daybook";
import { businessDateNow, nowStamp, shiftDate, zoned } from "@/domain/time";
import { ensureDay } from "@/server/business-days";
import { CASH_DENOMINATIONS, moneyRupees, readReconcileDraft, reconcileAmount } from "@/domain/reconciliation";
import { signInWithPin } from "@/server/staff";
import { dispatch } from "@/server/router";
import "@/server/routes/reconcile";
import "@/server/routes/reports";
import "@/server/routes/daybook";
import type { SessionUser } from "@/types";
import type { ReconcileCloseInput } from "@/types/reconciliation";

process.env.RMS_DB_PATH=":memory:";
const date="2026-11-20",directory=fs.mkdtempSync(path.join(os.tmpdir(),"rms-reconcile-"));
let admin:SessionUser;
function initialize(){migrate();run("INSERT INTO roles(id,name,title) VALUES('accountant','manager','Manager')");run("INSERT INTO role_permissions(role_id,permission) VALUES('accountant','reports.zreport')");run("INSERT INTO employees(id,name,role_id,pin) VALUES('admin','Closing manager','accountant','1357')");for(const[key,value]of Object.entries({time_zone:"Asia/Kathmandu",business_day_rollover:"4",cash_float:"100000"}))run("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)",key,value);}
beforeEach(()=>{resetConnection();vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-11-28T06:15:00Z"));initialize();admin=signInWithPin("1357",false).user;});
afterAll(()=>{resetConnection();fs.rmSync(directory,{recursive:true,force:true});vi.useRealTimers();});
function open(day=date,cash="1000",bank="2000"){return openReconciliationDay(day,{cash,bank},admin);}
function receipt(method="cash",amount=50000,status="captured",day=date,options:{orderStatus?:string;category?:string|null;tip?:number;total?:number}={}){
  const orderId=uuid(),id=uuid(),tip=options.tip??0;
  run("INSERT INTO orders(id,check_number,status,total,tip,business_date,created_at) VALUES(?,1001,?,?,?,?,?)",orderId,options.orderStatus??"closed",options.total??amount+tip,tip,day,`${day} 12:00:00`);
  run("INSERT INTO payments(id,order_id,method,payment_category,amount,tip,status,business_date,created_at) VALUES(?,?,?,?,?,?,?,?,?)",id,orderId,method,options.category===undefined?(method==="cash"?"cash":"bank"):options.category,amount,tip,status,day,`${day} 12:01:00`);
  return{id,orderId};
}
function entry(kind="income",method="cash",amount="250",day=date,extra:Record<string,unknown>={}){return addReconcileEntry(day,{kind,method,amount,description:`${method} ${kind}`,requestId:uuid(),...extra},admin);}
function counts(total=165000){let remaining=total;return CASH_DENOMINATIONS.map(row=>{const counted=Math.floor(remaining/row.value);remaining-=counted*row.value;return{denomination:row.label,counted};});}
function closing(day=date,physical=165000,bank="2850"):ReconcileCloseInput{
  const saved=saveReconcileDraft(day,{counts:counts(physical),bankActual:bank},reconciliationReport(day).draftRevision,admin);
  const input={counts:counts(physical),bankActual:bank,revision:saved.draftRevision};
  const review=reviewReconciliation(day,input,admin);
  return{...input,reviewToken:review.reviewToken,reviewed:true,bankConfirmed:true,varianceReviewed:true,requestId:uuid()};
}
function flow(){open();receipt();receipt("bank",75000);entry();entry("income","bank","300");entry("expense","cash","100");entry("expense","bank","200");}
async function request(url:string,body?:Record<string,unknown>,user:SessionUser|null=admin,method=body?"POST":"GET"){
  const[path,search]=url.split("?");const result=await dispatch({method,segments:path.split("/"),query:new URLSearchParams(search),body:body??{},user});if(result.kind==="no-match")throw Error("Missing route");return result.response;
}

describe("Reconcile Day financial workflow",()=>{
  it("views an unopened date without creating a day or fabricating cash counts",()=>{
    const report=reconciliationReport(date);expect(report.status).toBe("not_opened");
    // Counts display as zero (the form starts there) but the drawer figure is
    // only confirmed once the day is opened and the bank balance entered.
    expect(report.counts.every(row=>row.counted===0)).toBe(true);expect(report.cash.actual).toBeNull();expect(report.bank?.actual).toBeNull();expect(scalar("SELECT COUNT(*) FROM business_days")).toBe(0);
  });
  it("does not report a cash shortage while every row still shows the zero default",()=>{
    open();
    // Nothing typed yet: zeros on screen must not become an actual count.
    expect(reconciliationReport(date).cash.actual).toBeNull();
    expect(reconciliationReport(date).cash.variance).toBeNull();
    // Once any denomination is entered, the blank rows are genuine zeros.
    saveReconcileDraft(date,{counts:[{denomination:"Rs 100",counted:4}],bankActual:""},reconciliationReport(date).draftRevision,admin);
    expect(reconciliationReport(date).cash.actual).toBe(40000);
  });
  it("opens initial balances once and prevents resetting confirmed openings",()=>{
    expect(open().cash.opening).toBe(100000);expect(open().bank?.opening).toBe(200000);
    expect(openReconciliationDay(date,{cash:"999",bank:"999"},admin).cash.opening).toBe(100000);
    expect(scalar("SELECT COUNT(*) FROM business_days")).toBe(1);
  });
  it("counts actual cash and online payments once and keeps both methods separate",()=>{
    open();const cash=receipt(),bank=receipt("bank",75000);const first=reconciliationReport(date),second=reconciliationReport(date);
    expect(first.cash).toMatchObject({opening:100000,orderIncome:50000,extraIncome:0,expenses:0,expected:150000});expect(first.bank).toMatchObject({opening:200000,orderIncome:75000,expected:275000});
    expect(first.cash.transactions[0].id).toBe(`pos:${cash.id}`);expect(first.bank?.transactions[0].id).toBe(`pos:${bank.id}`);expect(first).toEqual(second);expect(scalar("SELECT COUNT(*) FROM day_book_entries")).toBe(0);
  });
  it("excludes failed, pending, stored, refunded and cancelled payments and respects captured partial receipts",()=>{
    open();receipt("cash",10000,"failed");receipt("bank",10000,"authorized");receipt("bank",10000,"stored");receipt("cash",10000,"refunded");receipt("cash",10000,"captured",date,{orderStatus:"voided"});receipt("bank",4000,"captured",date,{orderStatus:"sent",total:10000});
    const report=reconciliationReport(date);expect(report.cash.orderIncome).toBe(0);expect(report.bank?.orderIncome).toBe(4000);expect(report.pendingPayments).toBe(2);expect(report.openOrders).toBe(1);
  });
  it("uses the recorded payment category and excludes cash change while counting tips once",()=>{
    open();receipt("card",50000,"captured",date,{category:"cash",total:45000,tip:1000});
    const report=reconciliationReport(date);expect(report.cash.orderIncome).toBe(45000);expect(report.bank?.orderIncome).toBe(0);
  });
  it.each(["cash","bank"])("adds %s income and expenses with permanent IDs, actor and date",method=>{
    open();const income=entry("income",method,"100.25"),expense=entry("expense",method,"30.10");const balance=method==="cash"?reconciliationReport(date).cash:reconciliationReport(date).bank!;
    expect(balance).toMatchObject({orderIncome:0,extraIncome:10025,income:10025,expenses:3010});expect(income.entry).toMatchObject({businessDate:date,amount:10025,method,createdBy:admin.name,createdById:admin.id});expect(expense.entry.id).not.toBe(income.entry.id);expect(income.entry.createdAt).toBeTruthy();
  });
  it("calculates both expected balances from opening plus income less expenses",()=>{
    flow();const report=reconciliationReport(date);expect(report.cash).toMatchObject({opening:100000,orderIncome:50000,extraIncome:25000,income:75000,expenses:10000,expected:165000});expect(report.bank).toMatchObject({opening:200000,orderIncome:75000,extraIncome:30000,income:105000,expenses:20000,expected:285000});
  });
  it("makes manual-entry retries idempotent and rejects the same key with different data",async()=>{
    open();const body={date,kind:"expense",method:"cash",amount:"50",description:"Cleaning",requestId:uuid()};const results=await Promise.all([1,2].map(()=>request("reports/reconcile/entries",body)));expect(results.map(row=>row.status)).toEqual([201,201]);expect((await results[0].json()).entry.id).toBe((await results[1].json()).entry.id);expect(scalar("SELECT COUNT(*) FROM day_book_entries")).toBe(1);expect((await request("reports/reconcile/entries",{...body,amount:"51"})).status).toBe(409);
  });
  it.each(["0","-1","1.001","NaN","1e3",""])("rejects invalid manual amount %s",amount=>{open();expect(()=>entry("income","cash",amount)).toThrow();expect(scalar("SELECT COUNT(*) FROM day_book_entries")).toBe(0);});
  it("rejects missing descriptions, unsupported methods, future or invalid dates",()=>{
    open();expect(()=>entry("income","cash","1",date,{description:" "})).toThrow(/Description/);expect(()=>entry("income","card","1")).toThrow(/Cash or Bank/);expect(()=>entry("income","cash","1","2099-01-01")).toThrow(/Future/);expect(()=>reconciliationReport("2026-02-31")).toThrow(/valid business date/);expect(()=>openReconciliationDay("2099-01-01",{cash:"0",bank:"0"},admin)).toThrow(/Future/);
  });
  it("calculates all nine requested denominations and the example physical total exactly",()=>{
    const values=[5,4,10,4,5,5,4,5,10];const result=readReconcileDraft({counts:CASH_DENOMINATIONS.map((row,i)=>({denomination:row.label,counted:values[i]})),bankActual:"0"},true);
    expect(result.physicalCash).toBe(839000);expect(result.counts.map(row=>row.subtotal)).toEqual(CASH_DENOMINATIONS.map((row,i)=>row.value*values[i]));expect(CASH_DENOMINATIONS.filter(row=>row.kind==="coin").map(row=>row.value)).toEqual([200,100]);
  });
  it.each([-1,0.5,NaN,Infinity,true,Number.MAX_SAFE_INTEGER])("rejects invalid cash denomination count %s",counted=>{expect(()=>readReconcileDraft({counts:[{denomination:"Rs 1,000",counted}]})).toThrow();});
  it("rejects duplicate/unknown denominations and incomplete final counts",()=>{
    expect(()=>readReconcileDraft({counts:[{denomination:"Rs 3",counted:1}]})).toThrow(/Unknown/);expect(()=>readReconcileDraft({counts:[{denomination:"Rs 1,000",counted:1},{denomination:"Rs 1,000",counted:1}]})).toThrow(/duplicate/);
    // Denominations left out are zero counts, but the bank balance is still
    // something only the counter can confirm.
    expect(readReconcileDraft({counts:[],bankActual:"0"},true)).toMatchObject({complete:true,physicalCash:0});
    expect(()=>readReconcileDraft({counts:[],bankActual:""},true)).toThrow(/Bank/);
    expect(reconcileAmount("-100.25","Bank",true)).toBe(-10025);expect(()=>reconcileAmount("-1","Cash")).toThrow();
  });
  it("saves partial count progress and bank balance permanently and detects conflicting counters",()=>{
    open();const first=saveReconcileDraft(date,{counts:[{denomination:"Rs 1,000",counted:2}],bankActual:"500.25",notes:"Counter one"},0,admin);expect(first.draftRevision).toBe(1);
    // A denomination left blank counts as zero, so two Rs 1,000 notes read as
    // Rs 2,000 rather than as an unconfirmed count.
    expect(first.counts.find(row=>row.label==="Rs 1,000")?.counted).toBe(2);
    expect(first.counts.filter(row=>row.label!=="Rs 1,000").every(row=>row.counted===0)).toBe(true);
    expect(first.cash.actual).toBe(200000);
    expect(first.bank?.actual).toBe(50025);expect(reconciliationReport(date)).toEqual(first);expect(()=>saveReconcileDraft(date,{counts:[]},0,admin)).toThrow(/another screen/);
  });
  it("calculates variances without altering expected balances",()=>{
    flow();const prepared=closing(date,164000,"2800"),review=reviewReconciliation(date,prepared,admin);expect(review.cash).toMatchObject({expected:165000,actual:164000,variance:-1000});expect(review.bank).toMatchObject({expected:285000,actual:280000,variance:-5000});expect(reconciliationReport(date).cash.expected).toBe(165000);
  });
  it("requires final review, bank confirmation and variance acknowledgement",()=>{
    flow();const body=closing(date,164000,"2800");expect(()=>closeBusinessDay(date,{...body,reviewed:false},admin)).toThrow(/reviewed/);expect(()=>closeBusinessDay(date,{...body,bankConfirmed:false},admin)).toThrow(/reviewed/);expect(()=>closeBusinessDay(date,{...body,varianceReviewed:false},admin)).toThrow(/variances/);expect(scalar("SELECT COUNT(*) FROM z_reports")).toBe(0);
  });
  it("closes once, saves all counts/totals, and carries actual cash and bank balances to the next day",()=>{
    flow();const closed=closeBusinessDay(date,closing(date,164000,"2800"),admin),report=closed.reconciliation!;expect(report.status).toBe("closed");expect(report.closedById).toBe(admin.id);expect(report.cash.variance).toBe(-1000);expect(report.bank?.variance).toBe(-5000);expect(report.carryover).toEqual({date:"2026-11-21",cash:164000,bank:280000});
    const next=reconciliationReport("2026-11-21");expect(next).toMatchObject({status:"open",openingConfirmed:true,cash:{opening:164000},bank:{opening:280000}});expect(scalar("SELECT COUNT(*) FROM cash_counts")).toBe(9);expect(scalar("SELECT COUNT(*) FROM z_reports")).toBe(1);expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='day.close'")).toBe(1);expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='day.carryover'")).toBe(1);
    expect(buildZReport(date)).toEqual(closed);
  });
  it("makes successful close retries harmless and prevents different or concurrent closing requests",async()=>{
    flow();const body=closing();const results=await Promise.all([1,2].map(()=>request("reports/zreport/close",{date,...body})));expect(results.map(row=>row.status)).toEqual([200,200]);expect(scalar("SELECT COUNT(*) FROM z_reports")).toBe(1);expect((await request("reports/zreport/close",{date,...body,requestId:uuid()})).status).toBe(409);expect(scalar("SELECT COUNT(*) FROM business_days WHERE business_date='2026-11-21'")).toBe(1);
  });
  it("serializes different screens closing the same business day",async()=>{
    flow();const body=closing();const results=await Promise.all([1,2].map(()=>request("reports/zreport/close",{date,...body,requestId:uuid()})));expect(results.map(row=>row.status).sort()).toEqual([200,409]);expect(scalar("SELECT COUNT(*) FROM z_reports")).toBe(1);
  });
  it("rejects financial changes made after the final review",()=>{
    flow();const body=closing();entry("expense","cash","1");expect(()=>closeBusinessDay(date,body,admin)).toThrow(/changed after the review/);expect(scalar("SELECT COUNT(*) FROM z_reports")).toBe(0);
  });
  it("preserves the frozen closing even if current transaction data changes, and only a reopen unfreezes it",()=>{
    flow();const closed=closeBusinessDay(date,closing(),admin),snapshot=JSON.stringify(closed.reconciliation);run("UPDATE payments SET amount=amount+99999 WHERE business_date=?",date);run("UPDATE settings SET value='999999' WHERE key='cash_float'");expect(JSON.stringify(reconciliationReport(date).cash)).toBe(JSON.stringify(closed.reconciliation!.cash));expect(scalar("SELECT COUNT(*) FROM z_reports WHERE superseded_at IS NULL")).toBe(1);expect(()=>entry()).toThrow(/closed/);expect(()=>saveReconcileDraft(date,{counts:[]},1,admin)).toThrow(/closed/);
    // The reopen keeps the old figures readable and makes the day writable again.
    // It is only allowed while the next day has not started, i.e. on the day itself.
    vi.setSystemTime(new Date("2026-11-20T12:15:00Z"));
    reopenBusinessDay(date,{reason:"Closed against the wrong drawer count",requestId:uuid()},admin);
    const reopened=reconciliationReport(date);expect(reopened.status).toBe("open");expect(reopened.superseded).toHaveLength(1);
    expect(reopened.superseded[0].cash.actual).toBe(closed.reconciliation!.cash.actual);
    expect(JSON.stringify(JSON.parse(scalar("SELECT payload FROM z_reports WHERE superseded_at IS NOT NULL")!).reconciliation)).toBe(snapshot);
    expect(()=>entry()).not.toThrow();
  });
  it("blocks new captured payments and manual changes on a closed business day at database level",()=>{
    flow();const manual=reconciliationReport(date).cash.transactions.find(row=>row.source==="manual")!;closeBusinessDay(date,closing(),admin);expect(()=>receipt()).toThrow(/closed/);expect(()=>run("UPDATE day_book_entries SET amount=1 WHERE id=?",manual.id)).toThrow(/closed/);expect(()=>voidDayBookEntry(manual.id,"Incorrect amount",admin)).toThrow(/closed/);
  });
  it.each(["report","audit","carryover"])("rolls back closing and next-day balances if %s persistence fails",failure=>{
    flow();const body=closing(),clause=failure==="report"?"BEFORE INSERT ON z_reports":failure==="audit"?"BEFORE INSERT ON audit_log WHEN NEW.action='day.close'":"BEFORE INSERT ON business_days WHEN NEW.business_date='2026-11-21'";
    db().exec(`CREATE TEMP TRIGGER fail_reconciliation ${clause} BEGIN SELECT RAISE(ABORT,'Closing write failure'); END`);try{expect(()=>closeBusinessDay(date,body,admin)).toThrow(/Closing write failure/);}finally{db().exec("DROP TRIGGER fail_reconciliation");}
    expect(reconciliationReport(date).status).toBe("open");expect(scalar("SELECT COUNT(*) FROM z_reports")).toBe(0);expect(scalar("SELECT COUNT(*) FROM cash_counts")).toBe(0);expect(scalar("SELECT COUNT(*) FROM business_days WHERE business_date='2026-11-21'")).toBe(0);expect(scalar("SELECT COUNT(*) FROM order_requests WHERE request_id=?",body.requestId)).toBe(0);
  });
  it("blocks open tickets, unsettled payments and earlier active days",()=>{
    open();receipt("bank",10000,"stored");const input={counts:counts(100000),bankActual:"2000",revision:0};expect(()=>reviewReconciliation(date,input,admin)).toThrow(/Pending or stored/);run("DELETE FROM payments");run("DELETE FROM orders");run("INSERT INTO orders(id,status,business_date) VALUES('open-ticket','open',?)",date);expect(()=>reviewReconciliation(date,input,admin)).toThrow(/still open/);run("DELETE FROM orders");open("2026-11-19");expect(()=>reviewReconciliation(date,input,admin)).toThrow(/2026-11-19/);
  });
  it("does not require re-entering carried openings across inactive calendar days",()=>{
    flow();closeBusinessDay(date,closing(),admin);const skipped=reconciliationReport("2026-11-24");expect(skipped).toMatchObject({status:"not_opened",openingConfirmed:true,cash:{opening:165000},bank:{opening:285000},earlierOpenDay:null});openReconciliationDay("2026-11-24",{cash:"1650",bank:"2850"},admin);expect(()=>closeBusinessDay("2026-11-24",closing("2026-11-24"),admin)).not.toThrow();
  });
  it("uses active tenant timezone and rollover settings consistently at the boundary",()=>{
    expect(zoned(new Date("2026-11-20T22:14:59Z")).businessDate).toBe("2026-11-20");expect(zoned(new Date("2026-11-20T22:15:00Z")).businessDate).toBe("2026-11-21");
    run("UPDATE settings SET value='America/New_York' WHERE key='time_zone'");run("UPDATE settings SET value='5' WHERE key='business_day_rollover'");expect(zoned(new Date("2026-11-21T09:59:59Z")).businessDate).toBe("2026-11-20");expect(zoned(new Date("2026-11-21T10:00:00Z")).businessDate).toBe("2026-11-21");
    vi.setSystemTime(new Date("2026-11-21T09:59:59Z"));expect(businessDateNow()).toBe("2026-11-20");expect(nowStamp()).toBe("2026-11-21 04:59:59");
  });
  it("requires report permission on every financial action and endpoint",async()=>{
    const denied={...admin,permissions:[]};expect((await request("reports/reconcile",undefined,null)).status).toBe(401);expect((await request("reports/reconcile",undefined,denied)).status).toBe(403);for(const route of ["reports/reconcile/open","reports/reconcile/review","reports/reconcile/entries","reports/zreport/close","reports/zreport/reopen"])expect((await request(route,{date},denied)).status).toBe(403);expect((await request("reports/reconcile/draft",{date},denied,"PUT")).status).toBe(403);expect(()=>openReconciliationDay(date,{cash:"0",bank:"0"},denied)).toThrow(/permission/);
  });
  it("persists transactions, count drafts, frozen reports and carryover after reconnect and re-login",()=>{
    withTenant({tenantId:"persistent",dbPath:path.join(directory,`${uuid()}.db`)},()=>{
      const scope={tenantId:"saved",dbPath:path.join(directory,"saved.db")};withTenant(scope,()=>{initialize();const user=signInWithPin("1357",false).user;openReconciliationDay(date,{cash:"100",bank:"200"},user);addReconcileEntry(date,{kind:"income",method:"cash",amount:"50",description:"Extra receipt",requestId:uuid()},user);saveReconcileDraft(date,{counts:counts(15000),bankActual:"200"},0,user);});
      resetConnection();withTenant(scope,()=>{migrate();const user=signInWithPin("1357",false).user;const restored=reconciliationReport(date);expect(restored.cash.expected).toBe(15000);expect(restored.cash.actual).toBe(15000);const body={counts:counts(15000),bankActual:"200",revision:restored.draftRevision};const reviewed=reviewReconciliation(date,body,user);closeBusinessDay(date,{...body,reviewToken:reviewed.reviewToken,reviewed:true,bankConfirmed:true,requestId:uuid()},user);});
      resetConnection();withTenant(scope,()=>{migrate();signInWithPin("1357",false);expect(reconciliationReport(date).status).toBe("closed");expect(reconciliationReport(shiftDate(date,1)).cash.opening).toBe(15000);expect(all("PRAGMA foreign_key_check")).toEqual([]);expect(scalar("PRAGMA integrity_check")).toBe("ok");});
    });
  });
  it("carries a cash overage and a negative confirmed bank balance accurately",()=>{
    open(date,"0","0");entry("expense","bank","100");
    const input=closing(date,1000,"-100"),review=reviewReconciliation(date,input,admin);expect(review.cash.variance).toBe(1000);expect(review.bank).toMatchObject({expected:-10000,actual:-10000,variance:0});
    closeBusinessDay(date,input,admin);expect(reconciliationReport(shiftDate(date,1))).toMatchObject({cash:{opening:1000},bank:{opening:-10000}});
  });
  it("allows matching balances without a variance override and blocks count revisions changed after review",()=>{
    flow();const body=closing();saveReconcileDraft(date,{counts:counts(),bankActual:"2850"},1,admin);expect(()=>closeBusinessDay(date,body,admin)).toThrow(/another screen/);
    const refreshed=closing();expect(()=>closeBusinessDay(date,{...refreshed,varianceReviewed:false},admin)).not.toThrow();
  });
  it("rolls back an entry whose resulting totals exceed safe integer arithmetic",async()=>{
    open();const response=await request("reports/reconcile/entries",{date,kind:"income",method:"cash",amount:"90071992547409.91",description:"Too large",requestId:uuid()});expect(response.status).toBe(400);expect(scalar("SELECT COUNT(*) FROM day_book_entries")).toBe(0);
  });
  it("preserves a legacy frozen report without reconstructing missing bank data",()=>{
    receipt();const original=buildZReport(date);const payload=JSON.stringify({...original,status:"closed",closedAt:`${date} 23:00:00`,closedBy:"Previous manager",cash:{...original.cash,countedCash:140000,variance:-10000}});
    run("UPDATE business_days SET status='closed' WHERE business_date=?",date);run("INSERT INTO z_reports(id,business_day_id,business_date,payload) VALUES(?,?,?,?)",uuid(),original.businessDayId,date,payload);
    const saved=reconciliationReport(date);expect(saved).toMatchObject({legacy:true,status:"closed",bank:null,cash:{expected:150000,actual:140000,variance:-10000}});run("UPDATE payments SET amount=1");migrate();expect(reconciliationReport(date)).toEqual(saved);expect(get<{payload:string}>("SELECT payload FROM z_reports WHERE business_date=?",date)?.payload).toBe(payload);
  });
  it("reads a seeded history snapshot that only has tender totals and expected/counted cash",()=>{
    // Demo history stores a flat snapshot (no openingFloat, no per-denomination
    // counts). Opening one of those dates used to throw a 500 on the screen.
    const day=ensureDay(date,admin),payload=JSON.stringify({businessDate:date,status:"closed",checks:12,grossSales:99000,
      tenders:[{method:"cash",amount:50000,tips:0,count:5},{method:"bank",amount:49000,tips:0,count:7}],
      cash:{expected:140000,counted:138500,variance:-1500,float:100000},closedAt:`${date} 23:10:00`,closedBy:"Seeded history"});
    run("UPDATE business_days SET status='closed' WHERE id=?",day.id);
    run("INSERT INTO z_reports(id,business_day_id,business_date,payload) VALUES(?,?,?,?)",uuid(),day.id,date,payload);
    const legacy=reconciliationReport(date);
    expect(legacy).toMatchObject({legacy:true,status:"closed",openingConfirmed:true,bank:null,closedBy:"Seeded history"});
    expect(legacy.cash).toMatchObject({opening:100000,orderIncome:50000,expected:140000,actual:138500,variance:-1500});
  });
  it("prevents late capture after closing and detects duplicate report inserts",()=>{
    flow();const late=receipt("bank",10000,"failed");closeBusinessDay(date,closing(),admin);
    expect(()=>run("UPDATE payments SET status='captured' WHERE id=?",late.id)).toThrow(/closed/);
    const saved=get<{business_day_id:string;payload:string}>("SELECT * FROM z_reports WHERE business_date=?",date)!;
    expect(()=>run("INSERT INTO z_reports(id,business_day_id,business_date,payload) VALUES(?,?,?,?)",uuid(),saved.business_day_id,date,saved.payload)).toThrow(/already has/);expect(scalar("SELECT COUNT(*) FROM z_reports")).toBe(1);
  });
  it("keeps timezone settings isolated between restaurants",()=>{
    withTenant({tenantId:"clock-other",dbPath:path.join(directory,`${uuid()}.db`)},()=>{initialize();run("UPDATE settings SET value='UTC' WHERE key='time_zone'");expect(zoned(new Date("2026-11-21T00:00:00Z")).hour).toBe(0);});
    expect(zoned(new Date("2026-11-21T00:00:00Z")).hour).toBe(5);
  });
  it("preserves every paisa when bank drafts are saved near the safe integer limit",()=>{
    open(date,"0","0");for(let offset=0;offset<5;offset++){const value=Number.MAX_SAFE_INTEGER-offset,text=moneyRupees(value);expect(reconcileAmount(text,"Bank",true)).toBe(value);saveReconcileDraft(date,{counts:counts(0),bankActual:text},offset,admin);expect(reconciliationReport(date).bank?.actual).toBe(value);}
    expect(moneyRupees(-10025)).toBe("-100.25");
  });
});

describe("reopening a day closed by mistake",()=>{
  /** Close `day` from the given clock position, then reopen it on that same day. */
  function closedDay(day:string,clock:string){
    vi.setSystemTime(new Date(`${clock}T06:15:00Z`));
    open(day);
    const body=closing(day,165000,"2850");
    const report=closeBusinessDay(day,body,admin);
    return {body,report};
  }
  it("reopens the latest closed day, keeps the replaced report and makes the day writable again",()=>{
    closedDay(date,"2026-11-20");
    const frozen=get<{id:string;payload:string}>("SELECT id,payload FROM z_reports WHERE business_date=? AND superseded_at IS NULL",date)!;
    const reopened=reopenBusinessDay(date,{reason:"Closed before the late delivery was entered",requestId:uuid()},admin);
    expect(reopened).toMatchObject({status:"open",reopenedBy:"Closing manager"});
    expect(reopened.reopenedAt).toBeTruthy();
    expect(reopened.superseded).toHaveLength(1);
    expect(reopened.superseded[0]).toMatchObject({id:frozen.id,closedBy:"Closing manager",cash:{actual:165000},reason:"Closed before the late delivery was entered"});
    // The previous closing still reads back exactly as it was saved.
    expect(get<{payload:string}>("SELECT payload FROM z_reports WHERE id=?",frozen.id)!.payload).toBe(frozen.payload);
    expect(scalar("SELECT status FROM business_days WHERE business_date=?",date)).toBe("open");
    expect(scalar("SELECT COUNT(*) FROM cash_counts WHERE business_day_id=(SELECT id FROM business_days WHERE business_date=?)",date)).toBe(0);
    // The day accepts business again, and the count taken at closing is pre-filled for review.
    expect(()=>entry("income","cash","125")).not.toThrow();
    // The closing count is carried into the reopened draft, so the counter never
    // retypes it; 165000 paisa at closing is 165 × Rs 1,000 notes.
    expect(reconciliationReport(date).counts.find(row=>row.label==="Rs 1,000")?.counted).toBe(1);
    expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='day.reopen' AND entity_id=(SELECT id FROM business_days WHERE business_date=?)",date)).toBe(1);
  });
  it("replaces rather than deletes: a second close supersedes the reopened report and matches one active close",()=>{
    const {report}=closedDay(date,"2026-11-20");
    reopenBusinessDay(date,{reason:"Bank statement arrived late",requestId:uuid()},admin);
    // Same close details but a new request: the count is re-reviewed and a new
    // active report replaces the reopened one instead of replaying the old close.
    const again={...closing(date,165000,"2850"),requestId:uuid()};
    const closedAgain=closeBusinessDay(date,again,admin);
    expect(closedAgain.reconciliation!.status).toBe("closed");
    expect(scalar("SELECT COUNT(*) FROM z_reports WHERE business_date=? AND superseded_at IS NULL",date)).toBe(1);
    expect(scalar("SELECT COUNT(*) FROM z_reports WHERE business_date=? AND superseded_at IS NOT NULL",date)).toBe(1);
    expect(reconciliationReport(date)).toEqual(closedAgain.reconciliation);
    // The new report records the reopen it was closed over, and the reopen is audited.
    expect(closedAgain.reconciliation!.reopenedAt).toBeTruthy();
    expect(closedAgain.reconciliation!.reopenedBy).toBe("Closing manager");
    expect(Number(scalar("SELECT COUNT(*) FROM audit_log WHERE action='day.reopen'"))).toBe(1);
    // Same clock, but the new close is its own active snapshot over the old one.
    expect(scalar("SELECT id FROM z_reports WHERE business_date=? AND superseded_at IS NULL",date)).not.toBe(
      scalar("SELECT id FROM z_reports WHERE business_date=? AND superseded_at IS NOT NULL",date));
    expect(report.cash.countedCash).toBe(165000);
  });
  it("withdraws the next day's automatic opening balances when that day has not started",()=>{
    closedDay(date,"2026-11-20");
    const next=get<{id:string;opening_float:number;opening_bank:number}>("SELECT id,opening_float,opening_bank FROM business_days WHERE business_date='2026-11-21'")!;
    expect(next.opening_float).toBe(165000);
    reopenBusinessDay(date,{reason:"Wrong closing date",requestId:uuid()},admin);
    expect(get<{id:string;opening_confirmed:number;opening_source_report_id:string|null;carried_from_report_id:string|null}>("SELECT id,opening_confirmed,opening_source_report_id,carried_from_report_id FROM business_days WHERE business_date='2026-11-21'")).toMatchObject({id:next.id,opening_confirmed:0,opening_source_report_id:null});
    expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='day.carryover_withdrawn'")).toBe(1);
  });
  it("refuses to reopen an open day, an unauthorized caller, or without a reason and request ID",()=>{
    closedDay(date,"2026-11-20");
    reopenBusinessDay(date,{reason:"Wrong drawer count",requestId:uuid()},admin);
    expect(()=>reopenBusinessDay(date,{reason:"Again",requestId:uuid()},admin)).toThrow(/already open/);
    expect(()=>reopenBusinessDay("2026-11-19",{reason:"Never closed",requestId:uuid()},admin)).toThrow(/already open/);
    const observer={...admin,permissions:[]} as SessionUser;
    expect(()=>reopenBusinessDay("2026-11-19",{reason:"No permission",requestId:uuid()},observer)).toThrow(/permission/);
    expect(()=>reopenBusinessDay("2026-11-19",{reason:"  ",requestId:uuid()},admin)).toThrow(/reason/);
    expect(()=>reopenBusinessDay("2026-11-19",{reason:"Valid reason",requestId:"short"},admin)).toThrow(/request ID/);
  });
  it("refuses a day whose successor has already started, and an earlier day once a later one closed",()=>{
    closedDay(date,"2026-11-20");
    // By 2026-11-22 the next day is under way, so its opening balances are final.
    vi.setSystemTime(new Date("2026-11-22T06:15:00Z"));
    expect(()=>reopenBusinessDay(date,{reason:"Too late",requestId:uuid()},admin)).toThrow(/already started/);
    // Closing a later day also protects the earlier one, on any clock.
    vi.setSystemTime(new Date("2026-11-21T06:15:00Z"));
    open("2026-11-21");
    closeBusinessDay("2026-11-21",closing("2026-11-21",165000,"2850"),admin);
    expect(()=>reopenBusinessDay(date,{reason:"Earlier day",requestId:uuid()},admin)).toThrow(/was closed after this one/);
  });
  it("exposes the reopen over the API for an authorized user",async()=>{
    closedDay(date,"2026-11-20");
    const response=await request("reports/zreport/reopen",{date,reason:"Closed too early",requestId:uuid()});
    expect(response.status).toBe(200);
    const report=reconciliationReport(date);
    expect(report.status).toBe("open");
    expect(report.superseded).toHaveLength(1);
    // Replaying the same request is harmless and does not stack history.
    const replay=await request("reports/zreport/reopen",{date,reason:"Closed too early",requestId:uuid()});
    expect(replay.status).toBe(409);
    expect(reconciliationReport(date).superseded).toHaveLength(1);
  });
});

