/**
 * Checkout: tender validation and change due.
 *
 * A check may be settled with several tenders (part cash + part card, or three
 * guests each paying their part). Each tender becomes its own `payments` row so
 * the Z-report can reconcile the drawer by tender type, and tips are recorded
 * per tender for card tip-adjust at shift close.
 */
import { sum } from "./money";

const rupeeFormatter = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export type TenderMethod = "cash" | "bank" | "card" | "gift_card" | "wallet" | "esewa" | "khalti" | "comp";
export type PaymentCategory = "cash" | "bank";
export function paymentCategory(method: string): PaymentCategory | null {
  if (method === "cash") return "cash";
  return ["bank", "card", "wallet", "esewa", "khalti", "qr", "online", "bank_transfer"].includes(method) ? "bank" : null;
}

export const TENDER_METHODS: { id: TenderMethod; label: string; icon: string }[] = [
  { id: "cash", label: "Cash", icon: "💵" },
  { id: "bank", label: "Bank / Online", icon: "🏦" },
];

export interface Tender {
  method: TenderMethod;
  /** paisa applied to the check */
  amount: number;
  /** paisa tip attached to this tender */
  tip?: number;
  label?: string;
  authCode?: string;
  last4?: string;
}

export interface TenderSummary {
  due: number;
  applied: number;
  tips: number;
  remaining: number;
  changeDue: number;
  overTendered: boolean;
  valid: boolean;
}

/** Validate a set of tenders against an amount due. */
export function summarizeTenders(duePaisa: number, tenders: Tender[]): TenderSummary {
  const applied = sum(tenders.map((tender) => Math.max(0, tender.amount)));
  const tips = sum(tenders.map((tender) => Math.max(0, tender.tip ?? 0)));
  const remaining = duePaisa - applied;
  const cashTenders = tenders.filter((tender) => tender.method === "cash");
  // Only cash may over-tender (that is how change works).
  const changeDue = remaining < 0 && cashTenders.length ? -remaining : 0;
  return {
    due: duePaisa,
    applied,
    tips,
    remaining,
    changeDue,
    overTendered: remaining < 0,
    valid: remaining <= 0 && tenders.every((tender) => tender.amount > 0 || tender.method === "comp"),
  };
}

/** Round-up steps in paisa: Rs 10, 50, 100, 500, 1,000, 5,000. */
const ROUND_UP_STEPS = [1_000, 5_000, 10_000, 50_000, 100_000, 500_000];

/**
 * Cash quick-tender buttons: the exact amount plus progressively rounder sums a
 * guest would actually hand over. Only genuine round-ups are offered, and each
 * amount appears once.
 */
export function cashSuggestions(duePaisa: number, limit = 6): { label: string; amount: number }[] {
  if (duePaisa <= 0) return [];
  const suggestions: { label: string; amount: number }[] = [{ label: "Exact", amount: duePaisa }];
  for (const step of ROUND_UP_STEPS) {
    const amount = Math.ceil(duePaisa / step) * step;
    if (amount <= duePaisa) continue;
    if (suggestions.some((entry) => entry.amount === amount)) continue;
    suggestions.push({ label: `Rs ${rupeeFormatter.format(amount / 100)}`, amount });
    if (suggestions.length >= limit) break;
  }
  return suggestions;
}
