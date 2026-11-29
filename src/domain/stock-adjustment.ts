import { allowsStockSale } from "@/domain/stock-receipt";
import type { AdjustmentItem, AdjustmentResult, AdjustmentSection } from "@/types/stock-adjustment";

export function adjustmentNumber(value: unknown, label: string): number {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) throw new Error(`${label} is required`);
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity < 0) throw new Error(`${label} must be a whole number of zero or more`);
  return quantity;
}

export function adjustmentReason(value: unknown): string {
  if (typeof value !== "string") throw new Error("A written reason is required");
  const reason = value.trim();
  if (!reason || /^[\s\u200B-\u200D\u2060\uFEFF]*$/u.test(reason)) throw new Error("A written reason is required");
  if (reason.length > 1000) throw new Error("Reason must be 1,000 characters or fewer");
  return reason;
}

export function adjustmentPreview(item: AdjustmentItem, quantity: unknown, unit: unknown) {
  if (typeof unit !== "string" || !allowsStockSale(item.saleMode, unit)) throw new Error(`${item.name}: choose ${item.saleMode === "packed" ? "complete packs" : item.saleMode === "piece" ? "pieces" : "pieces or packs"} for this item's sale mode`);
  const enteredQuantity = adjustmentNumber(quantity, "New quantity");
  const packSize = unit === "packet" ? adjustmentNumber(item.packSize, "Pieces per pack") : 1;
  if (!packSize) throw new Error("Pieces per pack must be greater than zero");
  const newQuantity = adjustmentNumber(enteredQuantity * packSize, "Equivalent new pieces");
  const newStock = adjustmentNumber(newQuantity + item.reservedPieces, "Resulting stock");
  if (item.currentStock < item.reservedPieces) throw new Error("Existing reservations exceed stock. Review the open orders before adjusting stock");
  return { enteredQuantity, saleUnit: unit as "piece" | "packet", packSize, newQuantity, newStock, difference: newQuantity - item.availablePieces };
}

/** An older poll must not undo a confirmed correction in the visible form. */
export function adjustmentItems(data: AdjustmentSection, changes: Record<string, AdjustmentResult>): AdjustmentItem[] {
  const items = new Map(data.items.map(item => [item.id, item]));
  for (const change of Object.values(changes)) if (data.serverTime <= change.serverTime) items.set(change.item.id, change.item);
  return [...items.values()];
}
