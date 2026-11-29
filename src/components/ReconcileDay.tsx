"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { api, ApiError, errorMessage, qs } from "@/lib/api";
import { Button, Field, Modal, TextInput, toast } from "@/components/ui";
import { formatMoney } from "@/domain/money";
import { formatClock } from "@/domain/time";
import { validDayBookDate } from "@/domain/daybook";
import { balanceLabel, moneyRupees, readReconcileDraft } from "@/domain/reconciliation";
import type { DayBookEntry } from "@/types";
import type { ReconcileBalance, ReconcileResponse, ReconciliationReport } from "@/types/reconciliation";

interface Draft { counts: Record<string,string>; bankActual: string; notes: string }
interface Mutation { report: ReconciliationReport; serverTime: number }
const rupees = (value: number | null) => value === null ? "" : moneyRupees(value);
/** A denomination the counter has not touched yet counts as zero, per the form. */
const shownCount = (value: string | undefined) => value === undefined || value === "" ? "0" : value;
/** ...and zero is what gets sent: a blank row would otherwise stay unconfirmed. */
const sentCount = (report: ReconciliationReport,rowLabel: string,value: string | undefined) => {
  // A closed day renders its saved figures, not the draft, so never overwrite them.
  if (report.status === "closed") return value ?? "";
  return value === undefined || value.trim() === "" ? "0" : value;
};
function fromReport(report: ReconciliationReport): Draft { return {counts:Object.fromEntries(report.counts.map(row=>[row.label,row.counted===null?"":String(row.counted)])),bankActual:rupees(report.bank?.actual??null),notes:report.notes}; }
function payload(report: ReconciliationReport,draft:Draft) { return {date:report.date,counts:report.counts.map(row=>({denomination:row.label,counted:sentCount(report,row.label,draft.counts[row.label])})),bankActual:draft.bankActual,notes:draft.notes}; }
const blank = (value:number|null|undefined) => value===null||value===undefined ? "—" : formatMoney(value);

export default function ReconcileDay() {
  const { allowed } = useStore();
  const authorized=allowed("reports.zreport");
  const [date,setDate]=useState("");
  const [patch,setPatch]=useState<Mutation|null>(null);
  const acceptReport=useCallback((result:Mutation)=>setPatch(previous=>previous&&previous.report.date===result.report.date&&(previous.serverTime>result.serverTime||previous.report.status==="closed")?previous:result),[]);
  const {data,error,reload}=usePoll<ReconcileResponse>(authorized?`reports/reconcile${qs({date})}`:null,{enabled:authorized,interval:5000,keepPrevious:false});
  useLiveEvents(event=>{if(["daybook.updated","payment.updated","order.updated"].includes(event.type))void reload();},{enabled:authorized});
  useEffect(()=>{const chosen=new URLSearchParams(window.location.search).get("date");if(chosen&&validDayBookDate(chosen))setDate(chosen);},[]);
  useEffect(()=>{if(data&&!date)setDate(data.report.date);},[data,date]);
  const report=data&&(patch&&patch.report.date===data.report.date&&patch.serverTime>=data.serverTime?patch.report:data.report);
  if(!authorized)return <div className="p-6"><h1 className="text-xl font-bold">Reconcile Day / Z Report</h1><p className="mt-3 text-ink-soft">Report permission is required.</p></div>;
  return <div className="space-y-5 p-4 lg:p-6">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-4">
      <div><h1 className="text-xl font-bold text-ink">Reconcile Day / Z Report</h1>{report&&<p className="mt-1 text-sm text-ink-soft">{report.date} · {report.status==="closed"?"Closed":report.reopenedAt?"Reopened":report.openingConfirmed?"Open":"Confirm opening balances"}</p>}</div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs font-semibold text-ink-soft">Business date<input className="field mt-1 !w-auto" type="date" value={date||data?.report.date||""} onChange={event=>{setDate(event.target.value);setPatch(null);}} /></label>
        {data&&<label className="text-xs font-semibold text-ink-soft">Previous Z Reports<select className="field mt-1 max-w-48" value="" onChange={event=>{if(event.target.value){setDate(event.target.value);setPatch(null);}}}><option value="">Select a closed date</option>{data.dates.filter(row=>row.status==="closed").map(row=><option key={row.date} value={row.date}>{row.date}</option>)}</select></label>}
        <Button variant="ghost" onClick={()=>window.print()}>Print</Button>
      </div>
    </header>
    {error&&<p role="alert" className="text-sm text-late">{error}</p>}
    {!report?<p role="status">Loading reconciliation…</p>:<ReconcileView key={report.date} report={report} currentDate={data!.currentDate} onReport={acceptReport} onReload={()=>void reload()} onSelectDate={chosen=>{setDate(chosen);setPatch(null);}} />}
  </div>;
}

export function ReconcileView({report,currentDate,onReport,onReload,onSelectDate}:{report:ReconciliationReport;currentDate:string;onReport:(result:Mutation)=>void;onReload:()=>void;onSelectDate?:(date:string)=>void}) {
  const [draft,setDraft]=useState<Draft>(()=>fromReport(report));
  const [saved,setSaved]=useState(()=>JSON.stringify(fromReport(report)));
  const revision=useRef(report.draftRevision);
  const [saving,setSaving]=useState(false),savingRef=useRef(false);
  const [saveError,setSaveError]=useState<string|null>(null),[conflict,setConflict]=useState(false);
  const [entry,setEntry]=useState<{kind:"income"|"expense";method:"cash"|"bank"}|null>(null);
  const [review,setReview]=useState<ReconciliationReport|null>(null),[reviewing,setReviewing]=useState(false),[closing,setClosing]=useState(false);
  const closeKey=useRef("");
  const actionRunning=useRef(false);
  const [actionError,setActionError]=useState<string|null>(null);
  const [reviewed,setReviewed]=useState(false),[bankConfirmed,setBankConfirmed]=useState(false),[varianceReviewed,setVarianceReviewed]=useState(false);
  const [voiding,setVoiding]=useState<DayBookEntry|null>(null),[voidReason,setVoidReason]=useState(""),[voidBusy,setVoidBusy]=useState(false);
  const [reopening,setReopening]=useState(false),[reopenReason,setReopenReason]=useState(""),[reopenError,setReopenError]=useState<string|null>(null),[reopenBusy,setReopenBusy]=useState(false);
  const reopenKey=useRef("");
  const closed=report.status==="closed",writable=report.status==="open"&&report.date<=currentDate&&report.openingConfirmed;
  const fingerprint=JSON.stringify(draft),dirty=fingerprint!==saved;
  const parsed=useMemo(()=>{try{return {data:readReconcileDraft(payload(report,draft)),error:null};}catch(caught){return {data:null,error:errorMessage(caught)};}},[report,draft]);
  useEffect(()=>{
    if(report.draftRevision<=revision.current||savingRef.current)return;
    if(dirty){setConflict(true);return;}
    const next=fromReport(report);revision.current=report.draftRevision;setDraft(next);setSaved(JSON.stringify(next));
  },[report,dirty]);
  const saveDraft=useCallback(async()=>{
    if(savingRef.current||actionRunning.current||!writable)return;
    savingRef.current=true;setSaving(true);
    try{const result=await api.put<Mutation>("reports/reconcile/draft",{...payload(report,draft),revision:revision.current});revision.current=result.report.draftRevision;setSaved(JSON.stringify(draft));setSaveError(null);onReport(result);}
    catch(caught){setSaveError(errorMessage(caught));if(caught instanceof ApiError&&caught.status===409)setConflict(true);onReload();}
    finally{savingRef.current=false;setSaving(false);}
  },[writable,report,draft,onReport,onReload]);
  useEffect(()=>{
    if(!dirty||!writable||saving||saveError||conflict||parsed.error||review||reviewing)return;
    const timer=window.setTimeout(()=>void saveDraft(),650);return()=>window.clearTimeout(timer);
  },[dirty,writable,saving,saveError,conflict,parsed.error,review,reviewing,saveDraft]);
  async function loadSaved(){try{const result=await api.get<ReconcileResponse>(`reports/reconcile${qs({date:report.date})}`);const next=fromReport(result.report);revision.current=result.report.draftRevision;setDraft(next);setSaved(JSON.stringify(next));setConflict(false);setSaveError(null);onReport({report:result.report,serverTime:result.serverTime});}catch(caught){toast(errorMessage(caught),"late");}}
  function edit(next:Partial<Draft>){setDraft(previous=>({...previous,...next}));setSaveError(null);}
  const physical=closed?report.cash.actual:parsed.data?.counts.every(row=>row.counted!==null)?parsed.data.physicalCash:null;
  const actualBank=closed?report.bank?.actual??null:parsed.data?.bankActual??null;
  // Zeros on screen are a starting point, not a count. The cash variance stays
  // unconfirmed until the operator has entered a real drawer figure.
  const cash={...report.cash,actual:physical,variance:physical===null?null:physical-report.cash.expected};
  const bank=report.bank?{...report.bank,actual:actualBank,variance:actualBank===null?null:actualBank-report.bank.expected}:null;
  async function beginReview(){
    if(actionRunning.current||savingRef.current)return;
    setActionError(null);
    if(parsed.error||!parsed.data?.complete){setActionError(parsed.error||"Enter the actual Bank / Online balance before reviewing.");return;}
    if(blocked){setActionError(report.earlierOpenDay?`Close ${report.earlierOpenDay} first. Its actual balances must carry forward before this day can close.`:"Settle open tickets, resolve pending payments and review unclassified transactions before closing.");return;}
    actionRunning.current=true;setReviewing(true);
    try{
      if(dirty){const savedDraft=await api.put<Mutation>("reports/reconcile/draft",{...payload(report,draft),revision:revision.current});revision.current=savedDraft.report.draftRevision;setSaved(JSON.stringify(draft));setSaveError(null);onReport(savedDraft);}
      const result=await api.post<{report:ReconciliationReport}>("reports/reconcile/review",{...payload(report,draft),revision:revision.current});setReview(result.report);closeKey.current=crypto.randomUUID();setReviewed(false);setBankConfirmed(false);setVarianceReviewed(false);
    }catch(caught){setActionError(errorMessage(caught));onReload();}finally{actionRunning.current=false;setReviewing(false);}
  }
  async function closeDay(){if(actionRunning.current||!review)return;actionRunning.current=true;setClosing(true);setActionError(null);try{const result=await api.post<{report:{reconciliation:ReconciliationReport};serverTime:number}>("reports/zreport/close",{...payload(review,draft),revision:review.draftRevision,reviewToken:review.reviewToken,reviewed,bankConfirmed,varianceReviewed,requestId:closeKey.current});onReport({report:result.report.reconciliation,serverTime:result.serverTime});setReview(null);toast("Business day closed. Actual closing balances carried forward.","ok");onReload();}catch(caught){setActionError(errorMessage(caught));if(caught instanceof ApiError&&caught.status===409)setReview(null);onReload();}finally{actionRunning.current=false;setClosing(false);}}
  async function reopenDay(){
    if(actionRunning.current||reopenBusy)return;
    actionRunning.current=true;setReopenBusy(true);setReopenError(null);
    try{
      if(!reopenKey.current)reopenKey.current=crypto.randomUUID();
      const result=await api.post<{report:ReconciliationReport;serverTime:number}>("reports/zreport/reopen",{date:report.date,reason:reopenReason.trim(),requestId:reopenKey.current});
      onReport({report:result.report,serverTime:result.serverTime});setReopening(false);setReopenReason("");reopenKey.current="";
      toast("Business day reopened. The previous closing is kept as a superseded report.","ok");onReload();
    }catch(caught){setReopenError(errorMessage(caught));onReload();}
    finally{actionRunning.current=false;setReopenBusy(false);}
  }
  // Only the most recent closed day may be reopened, while its next day is still
  // untouched; the server enforces that too, this drives the visible explanation.
  const reopenable=closed;
  const fieldDisabled=!writable||Boolean(review)||closing||reviewing;
  const blocked=report.openOrders>0||report.pendingPayments>0||Boolean(report.earlierOpenDay)||report.unclassified.length>0;
  return <div className="space-y-5">
    {report.legacy&&<p className="rounded-lg border border-rule p-3 text-sm text-ink-soft">Legacy saved report. Bank balances and transaction details were not recorded in this version; the original saved figures are preserved.</p>}
    {!closed&&(!report.openingConfirmed||report.status==="not_opened")&&report.date<=currentDate&&<OpeningBalances report={report} onSaved={onReport} />}
    {!report.legacy&&<p className="text-xs text-ink-faint">Business day: {report.timeZone} · rollover at {String(report.rolloverHour).padStart(2,"0")}:00</p>}
    {!closed&&report.reopenedAt&&<p className="rounded-lg border border-late bg-warn-soft p-3 text-sm"><b>This day was reopened</b> by {report.reopenedBy} · {report.reopenedAt}. Correct what was missed, then close the day again. The previous closing is kept on record.</p>}
    {report.superseded.length>0&&<section className="rounded-xl border border-rule p-4"><h2 className="font-bold">Replaced closings</h2><p className="mt-1 text-xs text-ink-soft">Earlier Z Reports for this date, kept unchanged for the audit trail.</p><div className="mt-3 space-y-2 text-sm">{report.superseded.map(row=><div key={row.id} className="flex flex-wrap justify-between gap-2 border-t border-rule pt-2 first:border-0 first:pt-0"><span>{row.closedAt} · closed by {row.closedBy??"—"}</span><span className="text-ink-soft">Cash {blank(row.cash.actual)}{row.bank?` · Bank ${blank(row.bank.actual)}`:""}</span><span className="text-xs text-ink-faint">Reopened by {row.supersededBy??"—"} · {row.supersededAt} — {row.reason}</span></div>)}</div></section>}
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <FinancialSection title="Cash" balance={cash} editable={writable} onEntry={kind=>setEntry({kind,method:"cash"})} onVoid={setVoiding}>
        <h3 className="mt-5 border-t border-rule pt-4 text-base font-bold">Cash drawer count</h3>
        <p className="mt-1 text-xs text-ink-soft">Count the notes and coins physically in the drawer. Every denomination starts at 0; change only the ones you have.</p>
        <div className="mt-3 space-y-2">{report.counts.map(row=><div key={row.label} className="grid grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1fr)] items-center gap-2 text-sm sm:grid-cols-[1fr_6rem_1fr] sm:gap-3">
          <label htmlFor={`cash-${row.value}`} className="font-semibold">{row.label}</label><input id={`cash-${row.value}`} aria-label={`${row.label} count`} className="field tnum text-right" type="number" min="0" step="1" inputMode="numeric" placeholder="0" value={closed?row.counted??"":shownCount(draft.counts[row.label])} disabled={fieldDisabled} onFocus={event=>{if(shownCount(draft.counts[row.label])==="0")event.currentTarget.select();}} onChange={event=>edit({counts:{...draft.counts,[row.label]:event.target.value}})} />
          <span className="tnum text-right text-ink-soft">{blank(closed?row.subtotal:parsed.data?.counts.find(count=>count.label===row.label)?.subtotal??null)}</span>
        </div>)}</div><Variance method="cash" balance={cash} />
      </FinancialSection>
      <FinancialSection title="Bank / Online" balance={bank} editable={writable} onEntry={kind=>setEntry({kind,method:"bank"})} onVoid={setVoiding}>
        {bank&&<div className="mt-5 border-t border-rule pt-4"><Field label="Actual closing Bank / Online balance">{closed?<p className="text-lg font-bold">{blank(bank.actual)}</p>:<TextInput value={draft.bankActual===""?"0.00":draft.bankActual} onChange={value=>edit({bankActual:value})} disabled={fieldDisabled} inputMode="decimal" placeholder="0.00" />}</Field><Variance method="bank" balance={bank} /></div>}
      </FinancialSection>
    </div>
    {report.unclassified.length>0&&<section className="rounded-lg border border-late p-4"><h2 className="font-bold text-late">Transactions needing payment-method review</h2>{report.unclassified.map(row=><p key={row.id} className="mt-2 text-sm">{row.voucher} · {row.description} · {formatMoney(row.amount)} · {row.method}{writable&&row.source==="manual"&&<Button variant="ghost" size="sm" onClick={()=>setVoiding(row)}>Void entry</Button>}</p>)}</section>}
    <section className="rounded-xl border border-rule bg-paper p-4 lg:p-5"><h2 className="text-lg font-bold">Final Reconciliation</h2>
      <div className="mt-4 grid gap-5 md:grid-cols-2"><BalanceSummary title="Cash" balance={cash}/><BalanceSummary title="Bank / Online" balance={bank}/></div>
      {closed?<div className="mt-4 border-t border-rule pt-4 text-sm"><p className="font-semibold">Closed by {report.closedBy} · {report.closedAt}</p>{report.superseded.length>0&&<p className="mt-1 text-ink-soft">Reopened {report.superseded.length} time{report.superseded.length===1?"":"s"} and closed again; the earlier closings are listed above.</p>}{report.carryover&&<p className="mt-2">Opening balances for {report.carryover.date}: Cash {formatMoney(report.carryover.cash)} · Bank / Online {formatMoney(report.carryover.bank)}</p>}{report.notes&&<p className="mt-2 whitespace-pre-wrap">{report.notes}</p>}<p className="mt-3 text-ink-soft">For a correction, add an income or expense on an open business date and reference this Z Report in its note. The original closing remains preserved.</p>
        {reopenable&&<div className="mt-4 rounded-lg border border-rule bg-paper-sunken p-3"><p className="font-semibold">Was this day closed by mistake?</p><p className="mt-1 text-ink-soft">Reopening unlocks this date so missing sales, entries or the drawer count can be corrected, then closed again. The current closing stays on record as a superseded report.</p>{reopenError&&!reopening&&<p role="alert" className="mt-2 text-late">{reopenError}</p>}<Button className="mt-3" variant="soft" onClick={()=>{setReopenError(null);setReopenReason("");reopenKey.current="";setReopening(true);}}>Reopen business day</Button></div>}
      </div>:<div className="mt-4 space-y-3 border-t border-rule pt-4">
        <Field label="Closing note (optional)"><TextInput value={draft.notes} onChange={value=>edit({notes:value})} maxLength={280} disabled={fieldDisabled}/></Field>
        {parsed.error&&<p role="alert" className="text-sm text-late">{parsed.error}</p>}{saveError&&<p role="alert" className="text-sm text-late">{saveError}</p>}
        {actionError&&<p role="alert" className="text-sm text-late">{actionError}</p>}
        {conflict?<Button variant="soft" onClick={()=>void loadSaved()}>Load saved counts</Button>:saveError?<Button variant="soft" onClick={()=>setSaveError(null)}>Retry saving count</Button>:<p role="status" className="text-xs text-ink-faint">{saving||dirty?"Saving count progress…":writable?"Count progress saved":"Confirm opening balances to begin"}</p>}
        {!parsed.data?.complete&&writable&&<p className="text-sm text-ink-soft">Confirm the actual Bank / Online balance; missing denominations count as zero.</p>}
        {report.openOrders>0&&<p className="text-sm text-late">{report.openOrders} ticket(s) still open for this day.</p>}{report.pendingPayments>0&&<p className="text-sm text-late">Resolve {report.pendingPayments} pending or stored payment(s) before closing.</p>}{report.earlierOpenDay&&<p className="text-sm text-late">Close {report.earlierOpenDay} first to carry its balances forward.</p>}
        {report.earlierOpenDay&&onSelectDate&&<Button variant="soft" onClick={()=>onSelectDate(report.earlierOpenDay!)}>Reconcile {report.earlierOpenDay} first</Button>}
        <Button variant="primary" disabled={!writable||saving||conflict||reviewing} onClick={()=>void beginReview()}>{reviewing?"Preparing review…":saving?"Saving count…":"Review & Close Day / Generate Z Report"}</Button>
      </div>}
    </section>
    {entry&&<ManualEntry date={report.date} kind={entry.kind} method={entry.method} onClose={()=>setEntry(null)} onSaved={result=>{onReport(result);setEntry(null);onReload();}} />}
    <Modal open={Boolean(review)} onClose={()=>{if(!closing)setReview(null);}} title="Review & Close Day" width="max-w-3xl">{review&&<div className="space-y-4"><div className="grid gap-5 sm:grid-cols-2"><BalanceSummary title="Cash" balance={review.cash}/><BalanceSummary title="Bank / Online" balance={review.bank}/></div>
      <p className="rounded-lg bg-paper-sunken p-3 text-sm">These actual closing balances become the next day's opening balances: Cash {blank(review.cash.actual)} · Bank / Online {blank(review.bank?.actual)}.</p>
      <p className="text-sm text-ink-soft">Closing locks this business date against further sales and entries. Historical Z Reports stay unchanged; corrections must reference this report on an open day.</p>
      {actionError&&<p role="alert" className="text-sm text-late">{actionError}</p>}
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={reviewed} onChange={event=>setReviewed(event.target.checked)}/>I reviewed the cash count and final figures.</label><label className="flex gap-2 text-sm"><input type="checkbox" checked={bankConfirmed} onChange={event=>setBankConfirmed(event.target.checked)}/>I confirmed the actual Bank / Online balance.</label>
      {(review.cash.variance!==0||review.bank?.variance!==0)&&<label className="flex gap-2 text-sm font-semibold text-late"><input type="checkbox" checked={varianceReviewed} onChange={event=>setVarianceReviewed(event.target.checked)}/>I reviewed and acknowledge the cash and bank variances.</label>}
      <Button variant="primary" disabled={closing||!reviewed||!bankConfirmed||((review.cash.variance!==0||review.bank?.variance!==0)&&!varianceReviewed)} onClick={()=>void closeDay()}>{closing?"Closing…":"Close Day / Generate Z Report"}</Button>
    </div>}</Modal>
    <Modal open={reopening} onClose={()=>{if(!reopenBusy)setReopening(false);}} title="Reopen business day" width="max-w-lg"><div className="space-y-3">
      <p className="text-sm">Reopening {report.date} unlocks it for corrections and another close. The closing saved{report.closedBy?` by ${report.closedBy}`:""} at {report.closedAt} is kept as a superseded Z Report, so nothing is deleted.</p>
      <p className="rounded-lg bg-paper-sunken p-3 text-xs text-ink-soft">Only the latest closed day can be reopened, and only while the following business day has not started. Its opening balances were carried forward from this closing and are withdrawn when the day reopens.</p>
      {reopenError&&<p role="alert" className="text-sm text-late">{reopenError}</p>}
      <Field label="Reason (required)"><TextInput value={reopenReason} onChange={setReopenReason} maxLength={280} disabled={reopenBusy} placeholder="e.g. Closed before the late delivery was entered"/></Field>
      <div className="flex gap-2"><Button variant="ghost" disabled={reopenBusy} onClick={()=>setReopening(false)}>Cancel</Button><Button variant="primary" disabled={reopenBusy||reopenReason.trim().length<3} onClick={()=>void reopenDay()}>{reopenBusy?"Reopening…":"Reopen business day"}</Button></div>
    </div></Modal>
    <Modal open={Boolean(voiding)} onClose={()=>{if(!voidBusy){setVoiding(null);setVoidReason("");}}} title="Void manual entry">{voiding&&<div className="space-y-3"><p className="text-sm">{voiding.description} · {formatMoney(voiding.amount)}. The original entry remains in history.</p><Field label="Reason (required)"><TextInput value={voidReason} onChange={setVoidReason} maxLength={280}/></Field><Button variant="primary" disabled={voidBusy||voidReason.trim().length<3} onClick={async()=>{setVoidBusy(true);try{await api.post(`reports/daybook/entries/${voiding.id}/void`,{reason:voidReason});setVoiding(null);setVoidReason("");onReload();}catch(caught){toast(errorMessage(caught),"late");}finally{setVoidBusy(false);}}}>Void entry</Button></div>}</Modal>
  </div>;
}

export function BalanceSummary({title,balance}:{title:string;balance:ReconcileBalance|null}) {
  if(!balance)return <div><h3 className="font-bold">{title}</h3><p className="mt-2 text-sm text-ink-faint">Not recorded in this legacy report.</p></div>;
  const rows:[string,number|null][]=[["Opening balance",balance.opening],["Customer order income",balance.orderIncome],["Additional income",balance.extraIncome],["Total income",balance.income],["Expenses",balance.expenses],["Expected balance",balance.expected],[title==="Cash"?"Physical cash count":"Actual closing balance",balance.actual],["Variance",balance.variance]];
  return <div><h3 className="mb-2 font-bold">{title}</h3><dl className="space-y-1.5 text-sm">{rows.map(([label,value])=><div key={label} className="flex justify-between gap-3"><dt className="text-ink-soft">{label}</dt><dd className={`tnum text-right font-semibold ${label==="Variance"&&value?"text-late":"text-ink"}`}>{blank(value)}</dd></div>)}</dl></div>;
}
function Variance({method,balance}:{method:"cash"|"bank";balance:ReconcileBalance}) { return <div className="mt-4 space-y-1 border-t border-rule pt-3 text-sm"><p className="flex justify-between gap-3"><span>Expected balance</span><b>{blank(balance.expected)}</b></p><p className="flex justify-between gap-3"><span>{method==="cash"?"Physical cash":"Actual closing balance"}</span><b>{blank(balance.actual)}</b></p><p className={`flex justify-between gap-3 font-bold ${balance.variance?"text-late":"text-ink"}`}><span>{balanceLabel(balance.variance,method)}</span><span>{blank(balance.variance)}</span></p></div>; }
function FinancialSection({title,balance,editable,onEntry,onVoid,children}:{title:string;balance:ReconcileBalance|null;editable:boolean;onEntry:(kind:"income"|"expense")=>void;onVoid:(entry:DayBookEntry)=>void;children:React.ReactNode}) {
  return <section className="rounded-xl border border-rule bg-paper p-4 lg:p-5"><header className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold">{title}</h2>{editable&&<div className="flex gap-1"><Button variant="soft" size="sm" onClick={()=>onEntry("income")}>Add Income</Button><Button variant="ghost" size="sm" onClick={()=>onEntry("expense")}>Add Expense</Button></div>}</header>
    {balance&&<><p className="mt-3 text-sm">Opening balance <b className="float-right tnum">{formatMoney(balance.opening)}</b></p><div className="mt-4 max-h-80 overflow-auto"><table className="grid-table"><thead><tr><th>Transaction</th><th>Method</th><th className="text-right">Amount</th></tr></thead><tbody>{balance.transactions.map(row=><tr key={row.id} className={row.voidedAt?"opacity-50":""}><td><b className="text-xs">{row.voucher}</b><p className="mt-1 whitespace-pre-wrap text-sm">{row.description}</p><p className="mt-1 text-xs text-ink-faint">{formatClock(row.createdAt)} · {row.createdBy}{row.voidedAt?` · Voided: ${row.voidReason}`:""}</p>{editable&&row.source==="manual"&&!row.voidedAt&&<button type="button" className="mt-1 text-xs font-semibold text-ink-faint underline" onClick={()=>onVoid(row)}>Void</button>}</td><td className="text-xs">{title}<p className="mt-1 text-ink-faint">{row.source==="pos"?"Order payment":row.kind==="income"?"Extra income":"Expense"}</p></td><td className="tnum text-right font-semibold">{row.kind==="expense"?"−":"+"}{formatMoney(row.amount)}</td></tr>)}</tbody></table>{!balance.transactions.length&&<p className="py-3 text-sm text-ink-faint">No transactions for this day.</p>}</div><div className="mt-3 space-y-1 text-sm"><p className="text-xs text-ink-soft">Opening + customer orders + additional income − expenses = expected balance.</p><p className="flex justify-between gap-3"><span>Customer order income</span><b>{formatMoney(balance.orderIncome)}</b></p><p className="flex justify-between gap-3"><span>Additional income</span><b>{formatMoney(balance.extraIncome)}</b></p><p className="flex justify-between"><span>Total income</span><b>{formatMoney(balance.income)}</b></p><p className="flex justify-between"><span>Total expenses</span><b>{formatMoney(balance.expenses)}</b></p><p className="flex justify-between border-t border-rule pt-2"><span>Expected balance</span><b>{formatMoney(balance.expected)}</b></p></div></>}{children}</section>;
}
function OpeningBalances({report,onSaved}:{report:ReconciliationReport;onSaved:(result:Mutation)=>void}) {
  const [cash,setCash]=useState(rupees(report.cash.opening)),[bank,setBank]=useState(report.openingConfirmed?rupees(report.bank?.opening??0):"");const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);const guard=useRef(false);
  return <form className="rounded-xl border border-rule p-4" onSubmit={async event=>{event.preventDefault();if(guard.current)return;guard.current=true;setBusy(true);try{onSaved(await api.post<Mutation>("reports/reconcile/open",{date:report.date,cash,bank}));}catch(caught){setError(errorMessage(caught));}finally{guard.current=false;setBusy(false);}}}><h2 className="font-bold">Confirm opening balances</h2><p className="mt-1 text-sm text-ink-soft">Confirm the initial balances once. Subsequent days receive the previous closing balances automatically.</p>{report.openingConfirmed?<p className="mt-3 text-sm">Carried forward automatically: Cash {formatMoney(report.cash.opening)} · Bank / Online {formatMoney(report.bank?.opening??0)}.</p>:<div className="mt-3 grid gap-3 sm:grid-cols-2"><Field label="Opening cash (Rs)"><TextInput value={cash} onChange={setCash} disabled={busy} inputMode="decimal"/></Field><Field label="Opening Bank / Online (Rs)"><TextInput value={bank} onChange={setBank} disabled={busy} inputMode="decimal" placeholder="Enter the opening balance"/></Field></div>}{error&&<p role="alert" className="mt-3 text-sm text-late">{error}</p>}<Button className="mt-3" type="submit" variant="primary" disabled={busy||!cash.trim()||!bank.trim()}>{busy?"Saving…":report.openingConfirmed?"Open business day":"Confirm opening balances"}</Button></form>;
}
function ManualEntry({date,kind,method,onClose,onSaved}:{date:string;kind:"income"|"expense";method:"cash"|"bank";onClose:()=>void;onSaved:(result:Mutation)=>void}) {
  const [description,setDescription]=useState(""),[amount,setAmount]=useState(""),[payment,setPayment]=useState(method),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false);const submitting=useRef(false),request=useRef<{fingerprint:string;id:string}|null>(null);
  return <Modal open onClose={()=>{if(!busy)onClose();}} title={kind==="income"?"Add Income":"Add Expense"}><form className="space-y-3" onSubmit={async event=>{event.preventDefault();if(submitting.current)return;const body={date,kind,method:payment,description:description.trim(),amount:amount.trim()},fingerprint=JSON.stringify(body);if(request.current?.fingerprint!==fingerprint)request.current={fingerprint,id:crypto.randomUUID()};submitting.current=true;setBusy(true);try{onSaved(await api.post<Mutation>("reports/reconcile/entries",{...body,requestId:request.current.id}));toast(`${kind==="income"?"Income":"Expense"} saved`,"ok");}catch(caught){setError(errorMessage(caught));}finally{submitting.current=false;setBusy(false);}}}>
    {kind==="income"&&<p className="text-xs text-ink-faint">Customer payments appear automatically. Enter additional income here.</p>}<Field label="Description / Note"><TextInput value={description} onChange={setDescription} maxLength={280} disabled={busy}/></Field><Field label="Amount (Rs)"><TextInput value={amount} onChange={setAmount} disabled={busy} inputMode="decimal"/></Field><Field label="Payment method"><select className="field" value={payment} onChange={event=>setPayment(event.target.value as "cash"|"bank")} disabled={busy}><option value="cash">Cash</option><option value="bank">Bank / Online</option></select></Field>{error&&<p role="alert" className="text-sm text-late">{error}</p>}<div className="flex gap-2"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={busy||!description.trim()||!amount.trim()}>{busy?"Saving…":kind==="income"?"Save Income":"Save Expense"}</Button></div>
  </form></Modal>;
}
