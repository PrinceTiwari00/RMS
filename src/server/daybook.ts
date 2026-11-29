import { all, get, run, tx, uuid } from "@/db/client";
import { can } from "@/domain/permissions";
import { DAY_BOOK_CATEGORIES, DAY_BOOK_METHODS, dayBookAmount, dayBookCsvCell, validDayBookDate, type DayBookKind, type DayBookMethod } from "@/domain/daybook";
import { businessDateNow, nowStamp } from "@/domain/time";
import { audit } from "@/server/audit";
import { badRequest, conflict, forbidden, notFound } from "@/server/errors";
import { emitEvent } from "@/server/events";
import type { DayBookEntry, DayBookReport, SessionUser } from "@/types";

interface ManualRow {
  id: string; sequence: number; request_id: string; business_date: string; kind: DayBookKind; amount: number;
  category: string; method: string; description: string; party: string; reference: string;
  created_by: string | null; created_by_name: string; created_at: string; voided_at: string | null; voided_by: string | null; void_reason: string;
}
interface PosRow {
  payment_category: string | null;
  id: string; order_id: string; check_number: number | null; method: string; amount: number; tip: number;
  status: string; created_at: string; business_date: string; order_total: number; order_tip: number;
  order_status: string; guest_name: string;
}
function assertDate(date: string) { if (!validDayBookDate(date)) throw badRequest("Choose a valid business date in YYYY-MM-DD format"); }
function assertWritable(date: string) {
  assertDate(date);
  if (date > businessDateNow()) throw badRequest("Future income and expenses cannot be posted");
  if (get<{ status: string }>("SELECT status FROM business_days WHERE business_date=?", date)?.status === "closed" || get("SELECT id FROM z_reports WHERE business_date=? AND superseded_at IS NULL", date)) throw conflict("This business day is closed. Record corrections on an open business day with a reference to the original Z Report.");
}
function manualView(row: ManualRow): DayBookEntry {
  return { id: row.id, voucher: `DB-${String(row.sequence).padStart(6, "0")}`, businessDate: row.business_date, kind: row.kind, amount: row.amount,
    category: row.category, method: row.method, description: row.description, party: row.party, reference: row.reference,
    createdById: row.created_by, createdBy: row.created_by_name, createdAt: row.created_at, source: "manual", voidedAt: row.voided_at, voidedBy: row.voided_by, voidReason: row.void_reason, runningNet: 0 };
}
export interface DayBookInput { date: string; kind: string; amount: string; category: string; method: string; description: string; party?: string; reference?: string; requestId: string }
export function addDayBookEntry(input: DayBookInput, actor: SessionUser): DayBookEntry {
  if (!can(actor.permissions, "reports.zreport")) throw forbidden("Day Book access requires reports.zreport permission");
  assertDate(input.date);
  if (input.kind !== "income" && input.kind !== "expense") throw badRequest("Choose income or expense");
  if (!Object.hasOwn(DAY_BOOK_METHODS, input.method)) throw badRequest("Choose a supported payment method");
  if (!(DAY_BOOK_CATEGORIES[input.kind] as readonly string[]).includes(input.category)) throw badRequest("Choose a category for this entry type");
  let amount: number;
  try { amount = dayBookAmount(input.amount); } catch (error) { throw badRequest(error instanceof Error ? error.message : "Enter a valid amount"); }
  const description = input.description.trim(), party = (input.party ?? "").trim(), reference = (input.reference ?? "").trim();
  if (!description || /^[\s\u200B-\u200D\u2060\uFEFF]*$/u.test(description) || description.length > 280 || party.length > 100 || reference.length > 100) throw badRequest("Description is required (up to 280 characters); party and reference allow 100 characters each");
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input.requestId)) throw badRequest("A valid request ID is required; reopen the entry form and retry");
  const entry = tx(() => {
    const previous = get<ManualRow>("SELECT * FROM day_book_entries WHERE request_id=?", input.requestId);
    if (previous) {
      if (previous.business_date !== input.date || previous.kind !== input.kind || previous.amount !== amount || previous.category !== input.category || previous.method !== input.method || previous.description !== description || previous.party !== party || previous.reference !== reference) throw conflict("This request ID was already used for another entry. Reopen the form and try again.");
      return manualView(previous);
    }
    assertWritable(input.date);
    const id = uuid();
    run(`INSERT INTO day_book_entries (id,request_id,business_date,kind,amount,category,method,description,party,reference,created_by,created_by_name,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, input.requestId, input.date, input.kind, amount, input.category, input.method, description, party, reference, actor.id, actor.name, nowStamp());
    audit(actor, "daybook.add", "day_book_entry", id, JSON.stringify({ date: input.date, kind: input.kind, amount, category: input.category, method: input.method, description, party, reference }));
    return manualView(get<ManualRow>("SELECT * FROM day_book_entries WHERE id=?", id)!);
  });
  emitEvent("daybook.updated");
  return entry;
}
export function voidDayBookEntry(id: string, reason: string, actor: SessionUser): DayBookEntry {
  if (!can(actor.permissions, "reports.zreport")) throw forbidden("Day Book access requires reports.zreport permission");
  const note = reason.trim();
  if (note.length < 3 || note.length > 280) throw badRequest("Enter a void reason between 3 and 280 characters");
  const entry = tx(() => {
    const row = get<ManualRow>("SELECT * FROM day_book_entries WHERE id=?", id);
    if (!row) throw notFound("Manual Day Book entry not found. POS receipts are managed through their ticket.");
    if (row.voided_at) return manualView(row);
    assertWritable(row.business_date);
    run("UPDATE day_book_entries SET voided_at=?,voided_by=?,void_reason=? WHERE id=? AND voided_at IS NULL", nowStamp(), actor.name, note, id);
    audit(actor, "daybook.void", "day_book_entry", id, `${row.kind} ${row.amount} paisa: ${note}`);
    return manualView(get<ManualRow>("SELECT * FROM day_book_entries WHERE id=?", id)!);
  });
  emitEvent("daybook.updated");
  return entry;
}
/** Applied receipt amounts: cash change is excluded and tips are counted once. */
export function posDayBookReceipts(date: string): DayBookEntry[] {
  const rows = all<PosRow>(`SELECT p.*,COALESCE(p.business_date,o.business_date,substr(p.created_at,1,10)) AS business_date,
    o.check_number,o.total AS order_total,o.tip AS order_tip,o.status AS order_status,o.guest_name
    FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.id IN
      (SELECT pp.order_id FROM payments pp LEFT JOIN orders oo ON oo.id=pp.order_id WHERE COALESCE(pp.business_date,oo.business_date,substr(pp.created_at,1,10))=?)
    ORDER BY p.created_at,p.id`, date);
  const groups = new Map<string, PosRow[]>();
  for (const row of rows) { const payments = groups.get(row.order_id) ?? []; payments.push(row); groups.set(row.order_id, payments); }
  const entries: DayBookEntry[] = [];
  for (const payments of groups.values()) {
    const order = payments[0];
    let change = order.order_status === "closed" ? Math.max(0, payments.filter((payment) => payment.status === "captured").reduce((sum, payment) => sum + payment.amount, 0) - Math.max(0, order.order_total - order.order_tip)) : 0;
    const changeById = new Map<string, number>();
    for (const payment of [...payments].reverse()) if ((payment.payment_category ?? payment.method) === "cash" && payment.status === "captured") { const back = Math.min(change, payment.amount); changeById.set(payment.id, back); change -= back; }
    for (const payment of payments) {
      if (payment.business_date !== date || payment.status !== "captured" || ["comp", "gift_card"].includes(payment.method) || !["open", "sent", "closed"].includes(payment.order_status)) continue;
      const amount = payment.amount - (changeById.get(payment.id) ?? 0) + payment.tip;
      if (amount <= 0) continue;
      entries.push({ id: `pos:${payment.id}`, voucher: `POS #${payment.check_number ?? payment.order_id.slice(0, 8)}`, businessDate: date, kind: "income", amount,
        category: "POS collections", method: payment.payment_category ?? (payment.method === "cash" ? "cash" : ["bank","card","wallet","esewa","khalti","qr","online","bank_transfer"].includes(payment.method) ? "bank" : payment.method), description: `POS receipt${payment.tip ? " (includes tip)" : ""}`, party: payment.guest_name || "Guest", reference: payment.order_id,
        createdBy: "POS checkout", createdAt: payment.created_at, source: "pos", voidedAt: null, voidedBy: null, voidReason: "", runningNet: 0 });
    }
  }
  return entries;
}
export function dayBookReport(date = businessDateNow()): DayBookReport {
  assertDate(date);
  const entries = [...posDayBookReceipts(date), ...all<ManualRow>("SELECT * FROM day_book_entries WHERE business_date=? ORDER BY created_at,sequence", date).map(manualView)]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  let runningNet = 0;
  for (const entry of entries) { if (!entry.voidedAt) runningNet += entry.kind === "income" ? entry.amount : -entry.amount; entry.runningNet = runningNet; }
  const active = entries.filter((entry) => !entry.voidedAt);
  const sum = (predicate: (entry: DayBookEntry) => boolean) => active.filter(predicate).reduce((total, entry) => total + entry.amount, 0);
  const posIncome = sum((entry) => entry.source === "pos"), otherIncome = sum((entry) => entry.source === "manual" && entry.kind === "income"), expenses = sum((entry) => entry.kind === "expense");
  const cashPos = sum((entry) => entry.source === "pos" && entry.method === "cash"), cashIncome = sum((entry) => entry.source === "manual" && entry.method === "cash" && entry.kind === "income"), cashExpenses = sum((entry) => entry.method === "cash" && entry.kind === "expense");
  const day = get<{ status: string; opening_float: number }>("SELECT status,opening_float FROM business_days WHERE business_date=?", date);
  const frozen = Boolean(get("SELECT id FROM z_reports WHERE business_date=? AND superseded_at IS NULL", date));
  return { date, dayStatus: frozen || day?.status === "closed" ? "closed" : !day ? "not_opened" : "open", entries,
    totals: { posIncome, otherIncome, income: posIncome + otherIncome, expenses, net: posIncome + otherIncome - expenses, cashPos, cashIncome, cashExpenses, openingCash: day?.opening_float ?? null, expectedCash: day ? day.opening_float + cashPos + cashIncome - cashExpenses : null },
    methods: [...new Set(active.map((entry) => entry.method))].map((method) => { const income = sum((entry) => entry.method === method && entry.kind === "income"), expenses = sum((entry) => entry.method === method && entry.kind === "expense"); return { method, label: DAY_BOOK_METHODS[method as DayBookMethod] ?? method, income, expenses, net: income - expenses }; }), now: nowStamp() };
}
export function dayBookCsv(report: DayBookReport): string {
  const rows: unknown[][] = [["Business date", "Voucher", "Type", "Category", "Description", "Party", "Method", "Income (Rs)", "Expense (Rs)", "Running net (Rs)", "Source", "Reference", "Recorded by", "Recorded at", "Status", "Void reason"],
    ...report.entries.map((entry) => [entry.businessDate, entry.voucher, entry.kind, entry.category, entry.description, entry.party, DAY_BOOK_METHODS[entry.method as DayBookMethod] ?? entry.method, entry.kind === "income" ? (entry.amount / 100).toFixed(2) : "", entry.kind === "expense" ? (entry.amount / 100).toFixed(2) : "", (entry.runningNet / 100).toFixed(2), entry.source, entry.reference, entry.createdBy, entry.createdAt, entry.voidedAt ? "Voided (excluded from totals)" : "Posted", entry.voidReason]),
    ["TOTAL (excludes voided entries)", "", "", "", "", "", "", (report.totals.income / 100).toFixed(2), (report.totals.expenses / 100).toFixed(2), (report.totals.net / 100).toFixed(2)]];
  return "\uFEFF" + rows.map((row) => row.map(dayBookCsvCell).join(",")).join("\r\n");
}
