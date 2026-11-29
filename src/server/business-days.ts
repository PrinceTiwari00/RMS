import { all, get, run, tx, uuid } from "@/db/client";
import { validDayBookDate } from "@/domain/daybook";
import { nowStamp } from "@/domain/time";
import { getSettings } from "@/server/settings";
import { audit } from "@/server/audit";
import { badRequest } from "@/server/errors";
import type { SessionUser, ZReport } from "@/types";

export interface BusinessDayRow {
  id: string; business_date: string; opened_at: string; closed_at: string | null; opening_float: number; opening_bank: number;
  opening_confirmed: number; opening_source_report_id: string | null;
  expected_cash: number; counted_cash: number | null; variance: number | null; expected_bank: number | null; actual_bank: number | null; bank_variance: number | null;
  status: string; notes: string; closed_by: string | null; closed_by_id: string | null; reconcile_draft: string | null; reconcile_revision: number;
  carried_from_report_id: string | null; reopened_at: string | null; reopened_by: string | null;
}
export function assertBusinessDate(date: string) { if (!validDayBookDate(date)) throw badRequest("Choose a valid business date in YYYY-MM-DD format"); }
export function businessDayRow(date: string) { return get<BusinessDayRow>("SELECT * FROM business_days WHERE business_date=?", date); }
/**
 * The Z reports that a reopen kept. A business date has at most one active
 * (`superseded_at IS NULL`) report; earlier ones stay readable as history and
 * record why their figures were replaced.
 */
export function supersededReports(date: string) {
  return all<{ id: string; payload: string; superseded_at: string; superseded_by: string | null; superseded_reason: string }>(
    "SELECT id,payload,superseded_at,superseded_by,superseded_reason FROM z_reports WHERE business_date=? AND superseded_at IS NOT NULL ORDER BY superseded_at,rowid",
    date,
  );
}
export function proposedOpening(date: string) {
  const previous = get<{id:string;payload:string}>("SELECT id,payload FROM z_reports WHERE business_date < ? AND superseded_at IS NULL ORDER BY business_date DESC,generated_at DESC,rowid DESC LIMIT 1", date);
  if (previous) {
    const report = JSON.parse(previous.payload) as ZReport;
    if (report.reconciliation?.cash.actual !== null && report.reconciliation?.bank?.actual !== null && report.reconciliation?.bank?.actual !== undefined) {
      return { cash: report.reconciliation!.cash.actual!, bank: report.reconciliation!.bank!.actual!, source: previous.id, confirmed: true };
    }
    if (report.cash?.countedCash !== null && report.cash?.countedCash !== undefined) return { cash: report.cash.countedCash, bank: 0, source: previous.id, confirmed: false };
  }
  return { cash: getSettings().cashFloat, bank: 0, source: null, confirmed: false };
}
export function ensureDay(date: string, actor: SessionUser | null = null): BusinessDayRow {
  assertBusinessDate(date);
  return tx(() => {
    const existing = businessDayRow(date); if (existing) return existing;
    const opening = proposedOpening(date), id = uuid();
    run("INSERT INTO business_days (id,business_date,opened_at,opening_float,opening_bank,opening_source_report_id,opening_confirmed,status) VALUES (?,?,?,?,?,?,?,'open')", id,date,nowStamp(),opening.cash,opening.bank,opening.source,opening.confirmed?1:0);
    audit(actor,"day.open","business_day",id,JSON.stringify({date,openingCash:opening.cash,openingBank:opening.bank,source:opening.source}));
    return businessDayRow(date)!;
  });
}
