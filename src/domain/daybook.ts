export const DAY_BOOK_METHODS = { cash: "Cash drawer", bank: "Bank transfer", card: "Card", esewa: "eSewa", khalti: "Khalti", wallet: "Other wallet", other: "Other" } as const;
export const DAY_BOOK_CATEGORIES = {
  income: ["Other income", "Catering", "Delivery fees", "Owner funding", "Customer deposit", "Other receipts"],
  expense: ["Food & supplies", "Rent", "Utilities", "Wages", "Transport", "Repairs & maintenance", "Marketing", "Staff welfare", "Other expenses"],
} as const;
export type DayBookKind = "income" | "expense";
export type DayBookMethod = keyof typeof DAY_BOOK_METHODS;

/** Decimal text is converted exactly once; all stored amounts are whole paisa. */
export function dayBookAmount(value: string): number {
  const text = value.trim();
  if (!/^\d{1,14}(?:\.\d{1,2})?$/.test(text)) throw new Error("Enter a positive amount in rupees, with up to two decimal places");
  const [whole, fractional = ""] = text.split(".");
  const amount = Number(BigInt(whole) * 100n + BigInt(fractional.padEnd(2, "0")));
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Amount must be positive and within the supported range");
  return amount;
}
export function validDayBookDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}
export function dayBookCsvCell(value: unknown): string {
  const text = String(value ?? "");
  return `"${(/^[\s]*[=+@-]/.test(text) ? "'" : "") + text.replaceAll('"', '""')}"`;
}
