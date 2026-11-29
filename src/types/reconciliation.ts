import type { DayBookEntry } from "@/types";

export interface CashDenomination { label: string; value: number; kind: "note" | "coin" }
export interface ReconcileCount extends CashDenomination { counted: number | null; subtotal: number }
export interface ReconcileBalance {
  opening: number; orderIncome: number; extraIncome: number; income: number; expenses: number;
  expected: number; actual: number | null; variance: number | null; transactions: DayBookEntry[];
}
/** A closing that a reopen replaced. Its figures stay readable as history. */
export interface SupersededReport {
  id: string; closedAt: string; closedBy: string | null;
  cash: { expected: number; actual: number | null; variance: number | null };
  bank: { expected: number; actual: number | null; variance: number | null } | null;
  supersededAt: string; supersededBy: string | null; reason: string;
}
export interface ReconciliationReport {
  version: 1; legacy: boolean; date: string; status: "not_opened" | "open" | "closed";
  openingConfirmed: boolean; openingSource: string | null;
  cash: ReconcileBalance; bank: ReconcileBalance | null; counts: ReconcileCount[];
  draftRevision: number; notes: string; reviewToken: string;
  openOrders: number; pendingPayments: number; earlierOpenDay: string | null; unclassified: DayBookEntry[];
  closedAt: string | null; closedBy: string | null; closedById: string | null;
  timeZone: string; rolloverHour: number;
  carryover: { date: string; cash: number; bank: number } | null;
  /** Previous closings for this date that a reopen replaced. */
  superseded: SupersededReport[];
  /** Set while the date is open again after a reopen; the next close stamps which report it supersedes. */
  reopenedAt: string | null; reopenedBy: string | null;
}
export interface ReconcileResponse { report: ReconciliationReport; currentDate: string; dates: { date: string; status: string }[]; serverTime: number }
export interface ReconcileDraft { counts?: unknown; bankActual?: unknown; notes?: unknown }
export interface ReconcileCloseInput extends ReconcileDraft {
  revision?: unknown; reviewToken?: unknown; reviewed?: unknown; varianceReviewed?: unknown; bankConfirmed?: unknown; requestId?: unknown;
}
