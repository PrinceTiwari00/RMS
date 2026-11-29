import { get, run, tx, uuid } from "@/db/client";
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
}
export function assertBusinessDate(date: string) { if (!validDayBookDate(date)) throw badRequest("Choose a valid business date in YYYY-MM-DD format"); }
export function businessDayRow(date: string) { return get<BusinessDayRow>("SELECT * FROM business_days WHERE business_date=?", date); }
export function proposedOpening(date: string) {
  const previous = get<{id:string;payload:string}>("SELECT id,payload FROM z_reports WHERE business_date < ? ORDER BY business_date DESC,generated_at DESC,rowid DESC LIMIT 1", date);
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
