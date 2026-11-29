import type { ReconcileCount, ReconcileDraft } from "@/types/reconciliation";

export const CASH_DENOMINATIONS = [
  { label: "Rs 1,000", value: 100000, kind: "note" }, { label: "Rs 500", value: 50000, kind: "note" },
  { label: "Rs 100", value: 10000, kind: "note" }, { label: "Rs 50", value: 5000, kind: "note" },
  { label: "Rs 20", value: 2000, kind: "note" }, { label: "Rs 10", value: 1000, kind: "note" },
  { label: "Rs 5", value: 500, kind: "note" }, { label: "Rs 2 coin", value: 200, kind: "coin" },
  { label: "Rs 1 coin", value: 100, kind: "coin" },
] as const;

export function safeMoney(value: number): number {
  if (!Number.isSafeInteger(value)) throw new Error("Financial total is outside the supported range");
  return value;
}
/** Convert stored paisa back to decimal input text without floating-point division. */
export function moneyRupees(value: number): string {
  const integer=BigInt(safeMoney(value)),absolute=integer<0n?-integer:integer;
  return `${integer<0n?"-":""}${absolute/100n}.${String(absolute%100n).padStart(2,"0")}`;
}
export function reconcileAmount(value: unknown, label: string, signed = false): number {
  if (typeof value !== "string" && typeof value !== "number") throw new Error(`${label} is required`);
  const text = String(value).trim();
  if (!(signed ? /^-?\d{1,14}(?:\.\d{1,2})?$/ : /^\d{1,14}(?:\.\d{1,2})?$/).test(text)) throw new Error(`${label} must be an amount in rupees with up to two decimal places`);
  const negative = text.startsWith("-"), [whole, fraction = ""] = text.replace(/^-/, "").split(".");
  return safeMoney(Number((BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"))) * (negative ? -1n : 1n)));
}
/**
 * Fill in any denomination the client did not send.
 *
 * The screen starts every row at zero, so a row it never mentions is a zero
 * count, not a missing one. Accepting that here keeps the API and the form in
 * agreement and stops "you left Rs 500 blank" errors for a drawer with no
 * Rs 500 notes. Unknown labels are still rejected below.
 */
export function withDefaultDenominations(counts: readonly { denomination?: unknown; counted?: unknown }[]): { denomination: unknown; counted: unknown }[] {
  const rows = [...counts] as { denomination: unknown; counted: unknown }[];
  for (const denomination of CASH_DENOMINATIONS) {
    if (!rows.some((row) => row && typeof row === "object" && row.denomination === denomination.label)) {
      rows.push({ denomination: denomination.label, counted: 0 });
    }
  }
  return rows;
}

export function readReconcileDraft(input: ReconcileDraft, complete = false) {
  if (!Array.isArray(input.counts)) throw new Error("Enter the cash denomination counts");
  const provided = new Map<string, number | null>();
  for (const entry of withDefaultDenominations(input.counts)) {
    if (!entry || typeof entry !== "object") throw new Error("Invalid denomination count");
    const row = entry as Record<string, unknown>, label = String(row.denomination ?? "");
    if (!CASH_DENOMINATIONS.some(value => value.label === label) || provided.has(label)) throw new Error("Unknown or duplicate cash denomination");
    let counted: number | null = null;
    if (row.counted !== null && row.counted !== "" && row.counted !== undefined) {
      if (typeof row.counted !== "number" && typeof row.counted !== "string") throw new Error("Denomination counts must be zero or positive whole numbers");
      counted = Number(row.counted);
      if (!String(row.counted).trim() || !Number.isSafeInteger(counted) || counted < 0) throw new Error("Denomination counts must be zero or positive whole numbers");
    }
    provided.set(label, counted);
  }
  const counts: ReconcileCount[] = CASH_DENOMINATIONS.map(row => {
    const counted = provided.get(row.label) ?? 0;
    return { ...row, counted, subtotal: safeMoney((counted ?? 0) * row.value) };
  });
  const physicalCash = safeMoney(counts.reduce((sum, row) => safeMoney(sum + row.subtotal), 0));
  const bankActual = input.bankActual === "" || input.bankActual === null || input.bankActual === undefined ? null : reconcileAmount(input.bankActual, "Actual Bank / Online balance", true);
  if (complete && bankActual === null) throw new Error("Enter the actual closing Bank / Online balance");
  if (input.notes !== undefined && typeof input.notes !== "string") throw new Error("Closing note must be text");
  const notes = String(input.notes ?? "").trim();
  if (notes.length > 280) throw new Error("Closing note must be 280 characters or fewer");
  return { counts, physicalCash, bankActual, notes, complete: counts.every(row => row.counted !== null) && bankActual !== null };
}

export function balanceLabel(variance: number | null, method: "cash" | "bank") {
  return variance === null ? "Not confirmed" : variance === 0 ? "Matched" : method === "cash" ? variance < 0 ? "Cash Short" : "Cash Excess" : variance < 0 ? "Bank Short" : "Bank Excess";
}
