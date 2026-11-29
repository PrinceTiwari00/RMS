import { createHash } from "node:crypto";
import { all, get, run, tx, uuid } from "@/db/client";
import { can } from "@/domain/permissions";
import { CASH_DENOMINATIONS, moneyRupees, readReconcileDraft, reconcileAmount, safeMoney } from "@/domain/reconciliation";
import { businessDateNow, clockSettings, nowStamp, shiftDate } from "@/domain/time";
import { addDayBookEntry, dayBookReport } from "@/server/daybook";
import { assertBusinessDate, businessDayRow, ensureDay, proposedOpening, supersededReports } from "@/server/business-days";
import { audit } from "@/server/audit";
import { badRequest, conflict, forbidden } from "@/server/errors";
import { orderRequest } from "@/server/order-requests";
import { emitEvent } from "@/server/events";
import type { DayBookEntry, SessionUser, ZReport } from "@/types";
import type { ReconcileBalance, ReconcileCloseInput, ReconcileDraft, ReconciliationReport, SupersededReport } from "@/types/reconciliation";

function authorized(actor: SessionUser | null) { if (!actor || !can(actor.permissions,"reports.zreport")) throw forbidden("Reconcile Day requires reports.zreport permission"); return actor; }
function validate<T>(action: () => T): T { try { return action(); } catch (error) { throw badRequest((error as Error).message); } }
const normalizedMethod = (method: string) => method === "cash" ? "cash" : ["bank","card","wallet","esewa","khalti","qr","online","bank_transfer"].includes(method) ? "bank" : null;
/** The active close for a date; reports a reopen replaced are excluded. */
function frozenRow(date: string) { return get<{id:string;payload:string}>("SELECT id,payload FROM z_reports WHERE business_date=? AND superseded_at IS NULL ORDER BY generated_at DESC,rowid DESC LIMIT 1",date); }
function historyOf(date: string): SupersededReport[] {
  return supersededReports(date).map((row) => {
    const closed = (JSON.parse(row.payload) as ZReport).reconciliation;
    const cash = closed?.cash, bank = closed?.bank ?? null;
    return { id: row.id, closedAt: closed?.closedAt ?? "", closedBy: closed?.closedBy ?? null,
      cash: { expected: cash?.expected ?? 0, actual: cash?.actual ?? null, variance: cash?.variance ?? null },
      bank: bank ? { expected: bank.expected, actual: bank.actual, variance: bank.variance } : null,
      supersededAt: row.superseded_at, supersededBy: row.superseded_by, reason: row.superseded_reason };
  });
}
/**
 * Why the day can be reopened into, or null when it is already open.
 *
 * A day only closes after it is fully counted, so this is the safety net for
 * a close that was recorded against the wrong figures: the day must be the
 * latest one closed, and every day after it must still be open.
 */
function reopenGuard(date: string): { activeId: string } | null {
  const active = frozenRow(date);
  if (!active) return null;
  if (businessDayRow(date)?.status !== "closed") throw conflict("This business day is not closed");
  const later = all<{ business_date: string }>(
    "SELECT business_date FROM z_reports WHERE business_date > ? AND superseded_at IS NULL ORDER BY business_date LIMIT 1", date);
  if (later.length) throw conflict(`Business day ${later[0].business_date} was closed after this one. Reopen the latest closed day first.`);
  const opened = get<{ business_date: string }>(
    "SELECT business_date FROM business_days WHERE business_date > ? ORDER BY business_date LIMIT 1", date);
  if (opened && opened.business_date <= businessDateNow())
    throw badRequest(`Business day ${opened.business_date} has already started. Its opening balances depend on this close, so it cannot be reopened.`);
  return { activeId: active.id };
}
function assertOpen(date: string) {
  assertBusinessDate(date);
  if (date > businessDateNow()) throw badRequest("Future business days cannot accept transactions or be closed");
  if (businessDayRow(date)?.status === "closed" || frozenRow(date)) throw conflict("This business day is closed; its Z Report is preserved");
}
/** A review prepared before a reopen is no longer valid; force a fresh count. */
function assertActiveReport(date: string, reviewToken: unknown) {
  const active = frozenRow(date);
  if (!active) return;
  const frozen = (JSON.parse(active.payload) as ZReport).reconciliation;
  if (!reviewToken || reviewToken !== frozen?.reviewToken) throw conflict("This business day was reopened after that review. Review the current figures before closing again");
}
function validateRevision(value: unknown): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw badRequest("Refresh the reconciliation before continuing"); return value; }
function signedToken(report: ReconciliationReport) {
  const { reviewToken: _token, closedAt: _closed, closedBy: _by, closedById: _id, ...basis } = report;
  return createHash("sha256").update(JSON.stringify(basis)).digest("hex");
}
function section(opening: number, entries: DayBookEntry[], actual: number | null): ReconcileBalance {
  return validate(()=>{
  const active = entries.filter(row => !row.voidedAt);
  const sum = (matches: (row: DayBookEntry) => boolean) => active.filter(matches).reduce((total,row) => safeMoney(total+row.amount),0);
  const orderIncome = sum(row=>row.source==="pos"), extraIncome = sum(row=>row.source==="manual"&&row.kind==="income"), income = safeMoney(orderIncome+extraIncome), expenses = sum(row=>row.kind==="expense");
  const expected = safeMoney(safeMoney(opening+income)-expenses);
  return { opening,orderIncome,extraIncome,income,expenses,expected,actual,variance:actual===null?null:safeMoney(actual-expected),transactions:entries };
  });
}
function legacyReport(date: string, original: ZReport): ReconciliationReport {
  // Older snapshots come in two shapes: the checkout-era report (opening float,
  // collections, per-denomination counts) and the seeded history snapshot
  // (expected/counted totals plus tender totals). Read both without throwing.
  const legacy = original as Partial<ZReport> & { cash?: Record<string, unknown>; tenders?: { method: string; amount: number }[] };
  const cash = (legacy.cash ?? {}) as NonNullable<ZReport["cash"]> & Record<string, unknown>;
  const tenderList = Array.isArray(legacy.tenders) ? legacy.tenders : [];
  const orderIncome = Number(cash.posCollections ?? tenderList.filter(row=>row.method==="cash").reduce((sum,row)=>sum+Number(row.amount||0),0));
  const opening = Number(cash.openingFloat ?? cash.float ?? 0);
  const expected = Number(cash.expectedCash ?? cash.expected ?? 0);
  const actual = cash.countedCash !== undefined && cash.countedCash !== null ? Number(cash.countedCash) : cash.counted !== undefined && cash.counted !== null ? Number(cash.counted) : null;
  const savedCounts = Array.isArray(cash.counts) ? cash.counts as { denomination: string; countedCount?: number; value?: number }[] : [];
  return { version:1,legacy:true,date,status:"closed",openingConfirmed:true,openingSource:null,
    cash:{opening,orderIncome,extraIncome:Number(cash.dayBookIncome??0),income:orderIncome+Number(cash.dayBookIncome??0),expenses:Number(cash.dayBookExpenses??0),expected,actual,variance:actual===null?null:Number(cash.variance??actual-expected),transactions:[]},
    bank:null,counts:CASH_DENOMINATIONS.map(row=>{const saved=savedCounts.find(count=>count.denomination===row.label);return{...row,counted:saved?.countedCount??null,subtotal:saved?.value??0};}),draftRevision:0,notes:String(cash.notes??""),reviewToken:"",openOrders:0,pendingPayments:0,earlierOpenDay:null,unclassified:[],closedAt:original.closedAt??null,closedBy:original.closedBy??null,closedById:null,timeZone:clockSettings().timeZone,rolloverHour:clockSettings().rolloverHour,carryover:null,
    superseded:historyOf(date),reopenedAt:null,reopenedBy:null };
}

/** Read-only for unopened dates; closed figures come exclusively from their saved snapshot. */
export function reconciliationReport(date: string): ReconciliationReport {
  assertBusinessDate(date);
  return tx(() => {
    const frozen = frozenRow(date);
    if (frozen) { const payload=JSON.parse(frozen.payload) as ZReport; return payload.reconciliation ?? legacyReport(date,payload); }
    const day=businessDayRow(date), opening=day?{cash:day.opening_float,bank:day.opening_bank,source:day.opening_source_report_id,confirmed:Boolean(day.opening_confirmed)}:proposedOpening(date);
    // The screen treats a blank denomination as zero. Reflect that here so the
    // report's physical cash and variance match what the counter sees while
    // typing, and never show "not confirmed" for a figure the form implies.
    const stored=day?.reconcile_draft?JSON.parse(day.reconcile_draft):{counts:[],bankActual:null};
    const draft=validate(()=>readReconcileDraft({...stored,counts:(stored.counts??[]).map((row:{denomination?:unknown;counted?:unknown})=>({denomination:row.denomination,counted:row.counted===null||row.counted===undefined||row.counted===""?0:row.counted}))}));
    const history=historyOf(date);
    const entries=dayBookReport(date).entries.map(entry=>({...entry,method:normalizedMethod(entry.method)??entry.method})).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
    const openOrders=Number(get<{n:number}>("SELECT COUNT(*) n FROM orders WHERE status IN ('open','sent') AND business_date=?",date)?.n??0);
    const pendingPayments=Number(get<{n:number}>("SELECT COUNT(*) n FROM payments p LEFT JOIN orders o ON o.id=p.order_id WHERE COALESCE(p.business_date,o.business_date,substr(p.created_at,1,10))=? AND p.status IN ('stored','authorized','pending')",date)?.n??0);
    const report: ReconciliationReport={version:1,legacy:false,date,status:!day?"not_opened":"open",openingConfirmed:opening.confirmed,openingSource:opening.source,
      // Rows showing 0 are a starting point, not a count. Until something has
      // actually been entered (or the day is closed) cash stays unconfirmed, so
      // the screen cannot report a full-till cash shortage.
      cash:section(opening.cash,entries.filter(row=>row.method==="cash"),day?.reconcile_draft&&draft.counts.some(row=>(row.counted??0)>0)?draft.physicalCash:null),
      bank:section(opening.bank,entries.filter(row=>row.method==="bank"),draft.bankActual),counts:draft.counts,draftRevision:day?.reconcile_revision??0,notes:draft.notes,reviewToken:"",openOrders,pendingPayments,
      earlierOpenDay:get<{business_date:string}>(`SELECT business_date FROM business_days d WHERE status='open' AND business_date < ?
        AND business_date > COALESCE((SELECT MAX(business_date) FROM z_reports WHERE business_date < ?),'0000-00-00')
        AND ((opening_confirmed=1 AND opening_source_report_id IS NULL) OR reconcile_draft IS NOT NULL OR counted_cash IS NOT NULL
          OR EXISTS(SELECT 1 FROM orders o WHERE o.business_date=d.business_date AND o.status IN ('open','sent','closed'))
          OR EXISTS(SELECT 1 FROM day_book_entries e WHERE e.business_date=d.business_date)) ORDER BY business_date LIMIT 1`,date,date)?.business_date??null,
      unclassified:entries.filter(row=>!row.voidedAt&&!normalizedMethod(row.method)),closedAt:null,closedBy:null,closedById:null,...clockSettings(),rolloverHour:clockSettings().rolloverHour,carryover:null,
      // A closed day that is open again says so, and keeps the replaced closings on record.
      superseded:history,reopenedAt:history.at(-1)?.supersededAt??null,reopenedBy:history.at(-1)?.supersededBy??null};
    report.reviewToken=signedToken(report);return report;
  });
}

export function openReconciliationDay(date: string, input: {cash?:unknown;bank?:unknown}, actor: SessionUser | null) {
  const admin=authorized(actor);
  return tx(()=>{
    assertOpen(date);
    const current=businessDayRow(date);
    if(current?.opening_confirmed)return reconciliationReport(date);
    const cash=validate(()=>reconcileAmount(input.cash,"Opening cash balance")),bank=validate(()=>reconcileAmount(input.bank,"Opening Bank / Online balance",true));
    const day=ensureDay(date,admin);
    if(day.opening_confirmed) {
      if(day.opening_float!==cash||day.opening_bank!==bank)throw conflict("Opening balances were carried forward automatically. Review the saved balances");
    }else{
      run("UPDATE business_days SET opening_float=?,opening_bank=?,opening_confirmed=1 WHERE id=? AND opening_confirmed=0",cash,bank,day.id);
      audit(admin,"reconcile.opening_confirmed","business_day",day.id,JSON.stringify({date,cash,bank,previousCash:day.opening_float,previousBank:day.opening_bank}));
    }
    return reconciliationReport(date);
  });
}

/**
 * Reopen a closed business day.
 *
 * A day closed by mistake can be opened again: the active Z Report is marked
 * superseded (never deleted), the day returns to `open`, and the next close
 * supersedes this report. Its opening balances were carried into the next
 * day, so that next day must not have started yet and no later day may have
 * been closed. Unlike closing, reopening can be done from the screen as soon
 * as the owner confirms it, without re-entering the drawer count.
 */
export function reopenReconciliation(date: string, input: { reason?: unknown; requestId?: unknown }, actor: SessionUser | null) {
  authorized(actor);
  if (typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId)) throw badRequest("A valid reopen request ID is required");
  if (typeof input.reason !== "string") throw badRequest("Enter a reason for reopening this business day");
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 280) throw badRequest("Enter a reopen reason between 3 and 280 characters");
  assertBusinessDate(date);
  if (date > businessDateNow()) throw badRequest("Future business days cannot be reopened");
  const result = orderRequest(`reconcile.reopen:${date}`, input.requestId, { reason }, () => {
    const guard = reopenGuard(date);
    if (!guard) throw conflict("This business day is already open");
    const day = businessDayRow(date)!, stamp = nowStamp();
    if (!run("UPDATE z_reports SET superseded_at=?,superseded_by=?,superseded_reason=? WHERE id=? AND superseded_at IS NULL", stamp, actor!.name, reason, guard.activeId).changes)
      throw conflict("This business day was reopened on another screen. Reload before continuing");
    // The day was fully counted to close it, so keep that count as the draft;
    // it is corrected here rather than retyped. The flags say when it was taken.
    const previous = (JSON.parse(frozenRowPayload(guard.activeId)) as ZReport).reconciliation;
    const draft = previous ? JSON.stringify({
      counts: previous.counts.map(row => ({ denomination: row.label, counted: row.counted })),
      bankActual: previous.bank?.actual === null || previous.bank?.actual === undefined ? null : moneyRupees(previous.bank.actual),
      notes: previous.notes,
      previousCount: { at: previous.closedAt ?? stamp, by: previous.closedBy ?? actor!.name },
    }) : day.reconcile_draft;
    run("UPDATE business_days SET status='open',closed_at=NULL,closed_by=NULL,closed_by_id=NULL,expected_cash=0,counted_cash=NULL,variance=NULL,expected_bank=NULL,actual_bank=NULL,bank_variance=NULL,notes='',reconcile_draft=?,reconcile_revision=reconcile_revision+1,reopened_at=?,reopened_by=? WHERE id=? AND status='closed'",
      draft, stamp, actor!.name, day.id);
    // If closing wrote the next day's opening balances, withdraw them: they
    // described a closing that no longer stands.
    const nextDate = shiftDate(date, 1), next = businessDayRow(nextDate);
    if (next && next.status === "open" && next.opening_source_report_id === guard.activeId) {
      run("UPDATE business_days SET opening_float=?,opening_bank=?,carried_from_report_id=?,opening_source_report_id=NULL,opening_confirmed=0 WHERE id=?", next.opening_float, next.opening_bank, guard.activeId, next.id);
      audit(actor, "day.carryover_withdrawn", "business_day", next.id, JSON.stringify({ nextDate, supersededReport: guard.activeId }));
    }
    run("DELETE FROM cash_counts WHERE business_day_id=?", day.id);
    emitEvent("daybook.updated");
    audit(actor, "day.reopen", "business_day", day.id, JSON.stringify({ date, reason, supersededReport: guard.activeId }));
    const report = reconciliationReport(date);
    report.reopenedAt = stamp;
    report.reopenedBy = actor!.name;
    report.reviewToken = signedToken(report);
    return report;
  });
  emitEvent("daybook.updated");
  return result;
}

function frozenRowPayload(id: string): string {
  return get<{ payload: string }>("SELECT payload FROM z_reports WHERE id=?", id)!.payload;
}

export function saveReconcileDraft(date: string, input: ReconcileDraft, revision: unknown, actor: SessionUser | null) {
  const admin=authorized(actor),expected=validateRevision(revision),draft=validate(()=>readReconcileDraft(input));
  return tx(()=>{
    assertOpen(date);const day=businessDayRow(date);
    if(!day?.opening_confirmed)throw badRequest("Confirm the opening balances before counting the drawer");
    const payload={counts:draft.counts.map(row=>({denomination:row.label,counted:row.counted})),bankActual:draft.bankActual===null?null:moneyRupees(draft.bankActual),notes:draft.notes};
    if(!run("UPDATE business_days SET reconcile_draft=?,reconcile_revision=reconcile_revision+1 WHERE id=? AND reconcile_revision=? AND status='open'",JSON.stringify(payload),day.id,expected).changes)throw conflict("The cash count changed on another screen. Load the saved count before continuing");
    audit(admin,"reconcile.draft","business_day",day.id,JSON.stringify({date,revision:expected+1}));
    return reconciliationReport(date);
  });
}

export function addReconcileEntry(date: string, input: {kind?:unknown;method?:unknown;amount?:unknown;description?:unknown;requestId?:unknown}, actor: SessionUser | null) {
  const admin=authorized(actor);
  if(input.method!=="cash"&&input.method!=="bank")throw badRequest("Choose Cash or Bank / Online");
  if(input.kind!=="income"&&input.kind!=="expense")throw badRequest("Choose Income or Expense");
  if(typeof input.amount!=="string"||typeof input.description!=="string"||typeof input.requestId!=="string")throw badRequest("Enter a description, positive amount and transaction request ID");
  return tx(()=>{
    // The underlying service recognizes a harmless successful retry even after closing.
    const previous=get("SELECT id FROM day_book_entries WHERE request_id=?",input.requestId);
    if(!previous){assertOpen(date);if(!businessDayRow(date)?.opening_confirmed)throw badRequest("Confirm opening balances before adding transactions");}
    const entry=addDayBookEntry({date,kind:input.kind as string,method:input.method as string,amount:input.amount as string,description:input.description as string,requestId:input.requestId as string,category:input.kind==="income"?"Other income":"Other expenses"},admin);
    return{entry,report:reconciliationReport(date)};
  });
}

export function reviewReconciliation(date:string,input:ReconcileCloseInput,actor:SessionUser|null) {
  authorized(actor);assertOpen(date);reopenGuard(date);
  return tx(()=>{
    const report=reconciliationReport(date),draft=validate(()=>readReconcileDraft(input,true));
    if(report.status!=="open"||!report.openingConfirmed)throw badRequest("Open the business day and confirm its opening balances before closing");
    if(validateRevision(input.revision)!==report.draftRevision)throw conflict("The cash count changed on another screen. Review the saved count");
    if(report.openOrders)throw conflict(`${report.openOrders} ticket(s) are still open for ${date}; settle or cancel them before closing`);
    if(report.pendingPayments)throw conflict("Pending or stored payments must be resolved before closing this business day");
    if(report.earlierOpenDay)throw conflict(`Close business day ${report.earlierOpenDay} first so its balances can carry forward`);
    if(report.unclassified.length)throw conflict("Some legacy transactions have an unknown payment category. Correct them on this open day before closing");
    const reviewed={...report,cash:{...report.cash,actual:draft.physicalCash,variance:validate(()=>safeMoney(draft.physicalCash-report.cash.expected))},bank:{...report.bank!,actual:draft.bankActual!,variance:validate(()=>safeMoney(draft.bankActual!-report.bank!.expected))},counts:draft.counts,notes:draft.notes};
    reviewed.reviewToken=signedToken(reviewed);return reviewed;
  });
}

export function closeReconciliation(date:string,input:ReconcileCloseInput,actor:SessionUser|null,legacy:()=>ZReport):ZReport {
  const admin=authorized(actor);
  if(typeof input.requestId!=="string"||!/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId))throw badRequest("A valid closing request ID is required");
  const result=orderRequest(`reconcile.close:${date}`,input.requestId,input,()=>{
    assertActiveReport(date,input.reviewToken);
    const reviewed=reviewReconciliation(date,input,admin);
    if(input.reviewToken!==reviewed.reviewToken)throw conflict("Transactions or balances changed after the review. Review the updated totals before closing");
    if(input.reviewed!==true||input.bankConfirmed!==true)throw badRequest("Confirm that the cash count and Bank / Online balance have been reviewed");
    if((reviewed.cash.variance!==0||reviewed.bank!.variance!==0)&&input.varianceReviewed!==true)throw badRequest("Review and acknowledge the cash and bank variances before closing");
    const nextDate=shiftDate(date,1);
    if(frozenRow(nextDate)||businessDayRow(nextDate)?.status==="closed")throw conflict("The next business day is already closed. Its opening balances cannot be changed");
    const day=businessDayRow(date)!,stamp=nowStamp(),reportId=uuid();
    const frozen:ReconciliationReport={...reviewed,status:"closed",closedAt:stamp,closedBy:admin.name,closedById:admin.id,carryover:{date:nextDate,cash:reviewed.cash.actual!,bank:reviewed.bank!.actual!},reopenedAt:day.reopened_at,reopenedBy:day.reopened_by};
    const original=legacy();
    const payload:ZReport={...original,status:"closed",generatedAt:stamp,closedAt:stamp,closedBy:admin.name,reconciliation:frozen,
      cash:{...original.cash,openingFloat:frozen.cash.opening,posCollections:frozen.cash.orderIncome,dayBookIncome:frozen.cash.extraIncome,dayBookExpenses:frozen.cash.expenses,expectedCash:frozen.cash.expected,countedCash:frozen.cash.actual,variance:frozen.cash.variance,notes:frozen.notes,
        counts:frozen.counts.map(row=>({denomination:row.label,expectedCount:0,countedCount:row.counted!,value:row.subtotal}))}};
    run("DELETE FROM cash_counts WHERE business_day_id=?",day.id);
    for(const row of frozen.counts)run("INSERT INTO cash_counts(id,business_day_id,denomination,expected_count,counted_count,counted_by,created_at) VALUES (?,?,?,0,?,?,?)",uuid(),day.id,row.label,row.counted,admin.name,stamp);
    const stamped=run("UPDATE business_days SET status='closed',closed_at=?,closed_by=?,closed_by_id=?,expected_cash=?,counted_cash=?,variance=?,expected_bank=?,actual_bank=?,bank_variance=?,notes=?,reopened_at=NULL,reopened_by=NULL WHERE id=? AND status='open'",stamp,admin.name,admin.id,frozen.cash.expected,frozen.cash.actual,frozen.cash.variance,frozen.bank!.expected,frozen.bank!.actual,frozen.bank!.variance,frozen.notes,day.id);
    if(!stamped.changes)throw conflict("This day was already closed on another screen");
    run("INSERT INTO z_reports(id,business_day_id,business_date,generated_at,payload) VALUES(?,?,?,?,?)",reportId,day.id,date,stamp,JSON.stringify(payload));
    const next=businessDayRow(nextDate);
    if(next)run("UPDATE business_days SET opening_float=?,opening_bank=?,opening_source_report_id=?,opening_confirmed=1 WHERE id=? AND status='open'",frozen.cash.actual,frozen.bank!.actual,reportId,next.id);
    else run("INSERT INTO business_days(id,business_date,opened_at,opening_float,opening_bank,opening_source_report_id,opening_confirmed,status) VALUES (?,?,?,?,?,?,1,'open')",uuid(),nextDate,stamp,frozen.cash.actual,frozen.bank!.actual,reportId);
    audit(admin,"day.close","business_day",day.id,JSON.stringify({date,reportId,cash:frozen.cash,bank:frozen.bank,carryover:frozen.carryover,reviewed:input.reviewed,bankConfirmed:input.bankConfirmed,varianceReviewed:input.varianceReviewed===true}));
    audit(admin,"day.carryover","z_report",reportId,JSON.stringify({nextDate,cash:frozen.cash.actual,bank:frozen.bank!.actual,previousOpening:next?{cash:next.opening_float,bank:next.opening_bank}:null}));
    return payload;
  });
  emitEvent("daybook.updated");return result;
}
