import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { all, get, resetConnection, run, scalar, withTenant } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { dayBookAmount, dayBookCsvCell, validDayBookDate } from "@/domain/daybook";
import { addDayBookEntry, dayBookCsv, dayBookReport, voidDayBookEntry, type DayBookInput } from "@/server/daybook";
import { buildZReport, closeBusinessDay, ensureBusinessDay, expectedDrawer, reopenBusinessDay } from "@/server/reports";
import { getStaff, signInWithPin } from "@/server/staff";
import { dispatch } from "@/server/router";
import { reconciliationReport, reviewReconciliation } from "@/server/reconciliation";
import { CASH_DENOMINATIONS } from "@/domain/reconciliation";
import type { SessionUser } from "@/types";
import "@/server/routes/daybook";

process.env.RMS_DB_PATH = ":memory:";
const date = "2020-01-15";
let manager: SessionUser, employee: SessionUser;
beforeEach(() => {
  resetConnection(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-26T12:15:00Z"));
  seedIfEmpty(); manager = signInWithPin("1357", false).user;
  const person = getStaff().find((member) => member.role === "server")!;
  employee = { ...manager, id: person.id, name: person.name, permissions: [] };
});
afterAll(() => { vi.useRealTimers(); resetConnection(); });
function input(overrides: Partial<DayBookInput> = {}): DayBookInput {
  return { date, kind: "income", amount: "500.25", category: "Other income", method: "cash", description: "Delivery receipt", party: "Local customer", reference: "RC-10", requestId: randomUUID(), ...overrides };
}
function expense(overrides: Partial<DayBookInput> = {}) { return input({ kind: "expense", category: "Food & supplies", amount: "100.10", description: "Fresh vegetables", ...overrides }); }
function closeReviewedDay(selected: {denomination:string;counted:number}[] = []) {
  ensureBusinessDay(date,manager);
  run("UPDATE business_days SET opening_confirmed=1 WHERE business_date=?",date);
  const report=reconciliationReport(date),body={counts:CASH_DENOMINATIONS.map(row=>({denomination:row.label,counted:selected.find(count=>count.denomination===row.label)?.counted??0})),bankActual:((report.bank?.expected??0)/100).toFixed(2),revision:report.draftRevision};
  const review=reviewReconciliation(date,body,manager);
  return closeBusinessDay(date,{...body,reviewToken:review.reviewToken,reviewed:true,bankConfirmed:true,varianceReviewed:true,requestId:randomUUID()},manager);
}
function order(total: number, tip = 0, status = "closed", businessDate = date) {
  const id = randomUUID();
  run("INSERT INTO orders(id,check_number,status,total,tip,business_date,created_at) VALUES(?,101,?,?,?,?,?)", id, status, total, tip, businessDate, `${businessDate} 12:00:00`);
  return id;
}
function payment(orderId: string, method: string, amount: number, tip = 0, status = "captured", businessDate: string | null = date, stamp = `${date} 12:01:00`) {
  const id = randomUUID();
  run("INSERT INTO payments(id,order_id,method,amount,tip,status,business_date,created_at) VALUES(?,?,?,?,?,?,?,?)", id, orderId, method, amount, tip, status, businessDate, stamp);
  return id;
}
async function api(method: string, url: string, user: SessionUser | null, body: object = {}) {
  const [route, query] = url.split("?");
  const result = await dispatch({ method, segments: route.split("/"), query: new URLSearchParams(query), body: { ...body }, user });
  if (result.kind === "no-match") throw new Error(`Missing route ${url}`);
  return result.response;
}

describe("Day Book accounting", () => {
  it("parses decimal rupees exactly and rejects unsafe or invalid values", () => {
    expect(dayBookAmount(" 500.25 ")).toBe(50025);
    expect(dayBookAmount("0.01")).toBe(1);
    expect(dayBookAmount("123.4")).toBe(12340);
    for (const amount of ["0", "-1", "1.001", "NaN", "1e3", "1,000", "", "90071992547409.92"]) expect(() => dayBookAmount(amount)).toThrow();
    expect(validDayBookDate("2024-02-29")).toBe(true);
    for (const invalid of ["2026-02-29", "2026-02-31", "2026-13-01", "2026-1-1", "garbage"]) expect(validDayBookDate(invalid)).toBe(false);
  });
  it("does not create a business day or fabricate an opening balance when viewed", () => {
    expect(dayBookReport(date)).toMatchObject({ dayStatus: "not_opened", entries: [], totals: { income: 0, expenses: 0, net: 0, openingCash: null, expectedCash: null } });
    expect(get("SELECT id FROM business_days WHERE business_date=?", date)).toBeUndefined();
  });
  it("records exact income, expenses, method totals and actor history", () => {
    const income = addDayBookEntry(input(), manager);
    vi.advanceTimersByTime(1000);
    addDayBookEntry(expense(), manager);
    addDayBookEntry(input({ amount: "200", method: "bank" }), manager);
    addDayBookEntry(expense({ amount: "20", method: "esewa" }), manager);
    const report = dayBookReport(date);
    expect(income).toMatchObject({ source: "manual", createdBy: manager.name, amount: 50025, businessDate: date });
    expect(income.voucher).toMatch(/^DB-\d{6}$/);
    expect(income.createdAt.startsWith("2026-11-26")).toBe(true);
    expect(report.totals).toMatchObject({ income: 70025, expenses: 12010, net: 58015, cashIncome: 50025, cashExpenses: 10010 });
    expect(report.methods.find((row) => row.method === "cash")).toMatchObject({ income: 50025, expenses: 10010, net: 40015 });
    expect(report.entries.at(-1)?.runningNet).toBe(report.totals.net);
    expect(all("PRAGMA foreign_key_check")).toEqual([]);
  });
  it("makes retries idempotent and rejects reuse of the request key with different content", () => {
    const payload = input();
    const first = addDayBookEntry(payload, manager);
    expect(addDayBookEntry({ ...payload, description: ` ${payload.description} ` }, manager).id).toBe(first.id);
    expect(() => addDayBookEntry({ ...payload, amount: "501" }, manager)).toThrow(/request ID/);
    expect(Number(scalar("SELECT COUNT(*) FROM day_book_entries"))).toBe(1);
    expect(Number(scalar("SELECT COUNT(*) FROM audit_log WHERE action='daybook.add'"))).toBe(1);
  });
  it("retains voided records, excludes their totals and audits the reason once", () => {
    const entry = addDayBookEntry(expense(), manager);
    voidDayBookEntry(entry.id, "Wrong amount on receipt", manager);
    voidDayBookEntry(entry.id, "Repeated request", manager);
    const report = dayBookReport(date);
    expect(report.entries).toHaveLength(1);
    expect(report.entries[0]).toMatchObject({ amount: 10010, voidedBy: manager.name, voidReason: "Wrong amount on receipt", runningNet: 0 });
    expect(report.entries[0].voidedAt).toBeTruthy();
    expect(report.totals.expenses).toBe(0);
    expect(Number(scalar("SELECT COUNT(*) FROM audit_log WHERE action='daybook.void'"))).toBe(1);
  });
  it("deducts cash change and counts tips once across mixed tenders", () => {
    const ticket = order(105000, 5000);
    payment(ticket, "cash", 80000, 2000);
    payment(ticket, "card", 40000, 3000);
    const report = dayBookReport(date);
    expect(report.totals).toMatchObject({ posIncome: 105000, cashPos: 62000, income: 105000, expenses: 0 });
    expect(report.entries.find((row) => row.method === "bank")?.amount).toBe(43000);
    expect(dayBookReport(date)).toEqual(report);
    expect(Number(scalar("SELECT COUNT(*) FROM day_book_entries"))).toBe(0);
  });
  it("excludes comps, redeemed gift cards, pending cards and refunded receipts", () => {
    payment(order(10000), "gift_card", 10000);
    payment(order(10000), "comp", 10000);
    payment(order(10000), "card", 10000, 0, "authorized");
    const stored = payment(order(10000), "card", 10000, 0, "stored");
    payment(order(10000), "cash", 10000, 0, "refunded");
    payment(order(10000, 0, "voided"), "cash", 10000);
    payment(order(10000, 0, "sent"), "esewa", 4000);
    expect(dayBookReport(date).totals.posIncome).toBe(4000);
    run("UPDATE payments SET status='captured' WHERE id=?", stored);
    expect(dayBookReport(date).totals.posIncome).toBe(14000);
  });
  it("attributes receipts to their payment business date and supports legacy dates", () => {
    const ticket = order(10000);
    payment(ticket, "cash", 5000);
    payment(ticket, "card", 5000, 0, "captured", "2020-01-16", "2020-01-16 09:00:00");
    payment(order(4000), "wallet", 4000, 0, "captured", null);
    expect(dayBookReport(date).totals.posIncome).toBe(9000);
    expect(dayBookReport("2020-01-16").totals.posIncome).toBe(5000);
  });
  it("updates expected drawer cash without adding noncash money or counting the float twice", () => {
    ensureBusinessDay(date, manager);
    run("UPDATE business_days SET opening_float=100000 WHERE business_date=?", date);
    payment(order(20000), "cash", 25000);
    addDayBookEntry(input({ amount: "300" }), manager);
    addDayBookEntry(expense({ amount: "100" }), manager);
    addDayBookEntry(input({ amount: "900", method: "bank" }), manager);
    const report = buildZReport(date);
    expect(report.cash).toMatchObject({ openingFloat: 100000, posCollections: 20000, dayBookIncome: 30000, dayBookExpenses: 10000, expectedCash: 140000 });
    expect(dayBookReport(date).totals.expectedCash).toBe(140000);
    const closed = closeReviewedDay([{ denomination: "Rs 1,000", counted: 1 }, { denomination: "Rs 100", counted: 4 }]);
    expect(closed.cash).toMatchObject({ countedCash: 140000, expectedCash: 140000, variance: 0 });
    expect(buildZReport(date).cash).toEqual(closed.cash);
  });
  it("preserves closed dates and reports while allowing a harmless successful entry retry", () => {
    const payload = input({ amount: "100" });
    const entry = addDayBookEntry(payload, manager);
    closeReviewedDay();
    expect(dayBookReport(date).dayStatus).toBe("closed");
    expect(() => addDayBookEntry(input(), manager)).toThrow(/closed/);
    expect(() => voidDayBookEntry(entry.id, "Correction", manager)).toThrow(/closed/);
    expect(addDayBookEntry(payload, manager).id).toBe(entry.id);
    const frozen=get<{payload:string}>("SELECT payload FROM z_reports WHERE business_date=?",date)!.payload;
    expect(()=>reopenBusinessDay(date, manager)).toThrow(/permanent/);
    expect(()=>voidDayBookEntry(entry.id, "Correction after closing", manager)).toThrow(/closed/);
    expect(get<{payload:string}>("SELECT payload FROM z_reports WHERE business_date=?",date)!.payload).toBe(frozen);
    expect(dayBookReport(date).totals.income).toBe(10000);
  });
  it("shows negative expected cash for review without producing negative note counts", () => {
    ensureBusinessDay(date, manager);
    run("UPDATE business_days SET opening_float=0 WHERE business_date=?", date);
    addDayBookEntry(expense({ amount: "100" }), manager);
    expect(dayBookReport(date).totals.expectedCash).toBe(-10000);
    expect(expectedDrawer(date).every((entry) => entry.expectedCount === 0)).toBe(true);
  });
  it("rejects malformed amounts, future dates, unsupported fields and unauthorized writes", () => {
    for (const overrides of [
      { date: "2026-11-27" }, { date: "2026-02-31" }, { kind: "refund" }, { method: "constructor" },
      { category: "Rent" }, { amount: "0" }, { amount: "1.001" }, { description: " " },
      { description: "a".repeat(281) }, { party: "a".repeat(101) }, { reference: "a".repeat(101) }, { requestId: "repeat-me" },
    ]) expect(() => addDayBookEntry(input(overrides), manager)).toThrow();
    expect(() => addDayBookEntry(input(), employee)).toThrow(/permission/);
    const entry = addDayBookEntry(input(), manager);
    expect(() => voidDayBookEntry(entry.id, "Correction", employee)).toThrow(/permission/);
    expect(() => voidDayBookEntry(entry.id, "x", manager)).toThrow(/reason/);
    expect(() => voidDayBookEntry("pos:abc", "Correction", manager)).toThrow(/Manual/);
  });
  it("protects all routes and returns validated requests and CSV exports", async () => {
    expect((await api("GET", `reports/daybook?date=${date}`, null)).status).toBe(401);
    expect((await api("GET", `reports/daybook?date=${date}`, employee)).status).toBe(403);
    expect((await api("POST", "reports/daybook/entries", employee, input())).status).toBe(403);
    expect((await api("POST", "reports/daybook/entries/nope/void", employee, { reason: "Correction" })).status).toBe(403);
    expect((await api("GET", `reports/daybook/export?date=${date}`, employee)).status).toBe(403);
    expect((await api("POST", "reports/daybook/entries", manager, input({ amount: "bad" }))).status).toBe(400);
    const created = await api("POST", "reports/daybook/entries", manager, input());
    expect(created.status).toBe(201);
    const { entry } = await created.json();
    expect((await api("POST", `reports/daybook/entries/${entry.id}/void`, manager, { reason: "Wrong receipt" })).status).toBe(200);
    const exported = await api("GET", `reports/daybook/export?date=${date}`, manager);
    expect(exported.headers.get("content-type")).toContain("text/csv");
    expect(exported.headers.get("content-disposition")).toContain(`day-book-${date}.csv`);
    expect((await exported.text())).toContain("Voided (excluded from totals)");
    expect((await api("GET", "reports/daybook?date=2026-02-31", manager)).status).toBe(400);
  });
  it("exports quoted, formula-safe history and totals excluding voided entries", () => {
    addDayBookEntry(input({ description: '=HYPERLINK("bad")', party: "Customer, Inc." }), manager);
    const removed = addDayBookEntry(expense(), manager);
    voidDayBookEntry(removed.id, "Duplicate receipt", manager);
    const csv = dayBookCsv(dayBookReport(date));
    expect(csv).toContain('"\'=HYPERLINK(""bad"")"');
    expect(csv).toContain('"Customer, Inc."');
    expect(csv).toContain('"500.25","0.00","500.25"');
    expect(csv).toContain("Duplicate receipt");
    expect(dayBookCsvCell(" \t+SUM(A1)")).toBe('"\' \t+SUM(A1)"');
  });
  it("keeps vouchers, totals, permissions and idempotency scoped to each restaurant", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-daybook-"));
    try {
      const payload = input();
      const first = addDayBookEntry(payload, manager);
      withTenant({ tenantId: "another-restaurant", dbPath: path.join(directory, "restaurant.db") }, () => {
        seedIfEmpty();
        const otherManager = signInWithPin("1357", false).user;
        expect(dayBookReport(date).entries).toEqual([]);
        expect(() => voidDayBookEntry(first.id, "Wrong receipt", otherManager)).toThrow(/not found/);
        addDayBookEntry({ ...payload, amount: "900" }, otherManager);
        expect(dayBookReport(date).totals.income).toBe(90000);
      });
      expect(dayBookReport(date).totals.income).toBe(50025);
    } finally { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); }
  });
});
