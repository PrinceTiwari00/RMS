import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { migrate, resetConnection, run, uuid } from "@/db/client";
import { addReconcileEntry, openReconciliationDay, reconciliationReport, reviewReconciliation, saveReconcileDraft } from "@/server/reconciliation";
import { closeBusinessDay } from "@/server/reports";
import { CASH_DENOMINATIONS } from "@/domain/reconciliation";
import type { SessionUser } from "@/types";
const state=vi.hoisted(()=>({response:null as unknown,allowed:true}));
vi.mock("@/lib/store",()=>({useStore:()=>({allowed:()=>state.allowed}),usePoll:()=>({data:state.response,error:null,reload:async()=>{}}),useLiveEvents:()=>true}));
import ReconcileDay,{ReconcileView} from "@/components/ReconcileDay";
process.env.RMS_DB_PATH=":memory:";
const admin:SessionUser={id:"admin",name:"Reconcile Manager",role:"manager",roleTitle:"Manager",initials:"RM",color:"#000",permissions:["reports.zreport"]};
const date="2020-01-15";
beforeAll(()=>{migrate();run("INSERT INTO employees(id,name,pin) VALUES('admin','Reconcile Manager','1357')");openReconciliationDay(date,{cash:"1000",bank:"2000"},admin);});
afterAll(()=>resetConnection());
describe("minimal Reconcile Day screen",()=>{
  it("renders Cash and Bank sections, manual entry actions, nine blank physical counts and final summary",()=>{
    const report=JSON.parse(JSON.stringify(reconciliationReport(date)));
    const html=renderToStaticMarkup(React.createElement(ReconcileView,{report,currentDate:"2026-11-28",onReport:()=>{},onReload:()=>{}}));
    for(const text of["Cash","Bank / Online","Add Income","Add Expense","Final Reconciliation","Customer order income","Additional income","Expected balance","Actual closing Bank / Online balance","Generate Z Report"])expect(html).toContain(text);
    expect((html.match(/aria-label="Rs /g)??[])).toHaveLength(9);
    expect(html).not.toContain("expectedCount");expect(html).not.toMatch(/<svg|<canvas|Executive|Product Mix|Recipe|Supplier|Purchase order|Open Day Book/);
    expect(html).toContain("Every denomination starts at 0");
  });
  it("starts every denomination and the bank balance at zero so nothing reads as blank",()=>{
    const report=JSON.parse(JSON.stringify(reconciliationReport(date)));
    const html=renderToStaticMarkup(React.createElement(ReconcileView,{report,currentDate:"2026-11-28",onReport:()=>{},onReload:()=>{}}));
    // Nine denomination inputs plus the bank field, all pre-filled rather than empty.
    expect((html.match(/aria-label="Rs [^"]* count"[^>]*placeholder="0" value="0"/g)??[])).toHaveLength(9);
    expect(html).toContain('value="0.00"');
  });
  it("renders persisted real transaction descriptions, method separation, counters and variances",()=>{
    addReconcileEntry(date,{kind:"income",method:"cash",amount:"200",description:"Additional catering receipt",requestId:uuid()},admin);
    addReconcileEntry(date,{kind:"expense",method:"bank",amount:"50",description:"Electricity payment",requestId:uuid()},admin);
    const report=saveReconcileDraft(date,{counts:CASH_DENOMINATIONS.map(row=>({denomination:row.label,counted:row.value===100000?1:0})),bankActual:"1940"},0,admin);
    const html=renderToStaticMarkup(React.createElement(ReconcileView,{report:JSON.parse(JSON.stringify(report)),currentDate:"2026-11-28",onReport:()=>{},onReload:()=>{}}));
    for(const text of["Additional catering receipt","Electricity payment","Cash Short","Bank Short","Reconcile Manager"])expect(html).toContain(text);
    expect(html).toContain('value="1"');expect(html).toContain('value="1940.00"');
  });
  it("renders a frozen historical report with no income actions, count editing or reopen control",()=>{
    const report=reconciliationReport(date),input={counts:report.counts.map(row=>({denomination:row.label,counted:row.counted})),bankActual:"1940",revision:report.draftRevision};
    const review=reviewReconciliation(date,input,admin);closeBusinessDay(date,{...input,reviewToken:review.reviewToken,reviewed:true,bankConfirmed:true,varianceReviewed:true,requestId:uuid()},admin);
    state.response={report:reconciliationReport(date),currentDate:"2026-11-28",dates:[{date,status:"closed"}],serverTime:Date.now()};
    const html=renderToStaticMarkup(React.createElement(ReconcileDay));
    expect(html).toContain("Reconcile Day / Z Report");expect(html).toContain("Previous Z Reports");expect(html).toContain("Closed by Reconcile Manager");expect(html).toContain("Opening balances for 2020-01-16");expect(html).toContain("For a correction");expect(html).not.toContain("Add Income");expect(html).not.toContain("Reopen");expect((html.match(/disabled=""/g)??[]).length).toBeGreaterThanOrEqual(9);
  });
  it("blocks the screen without report permission",()=>{state.allowed=false;expect(renderToStaticMarkup(React.createElement(ReconcileDay))).toContain("Report permission is required");state.allowed=true;});
});
