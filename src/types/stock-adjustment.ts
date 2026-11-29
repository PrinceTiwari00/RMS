import type { InventoryItem } from "@/types";

export type AdjustmentItem = Pick<InventoryItem, "id" | "name" | "sku" | "saleMode" | "packSize" | "currentStock" | "availablePieces" | "reservedPieces" | "isActive">;
export interface StockAdjustment {
  id: string;
  sequence: number;
  inventoryItemId: string;
  itemName: string;
  sku: string;
  previousQuantity: number;
  newQuantity: number;
  difference: number;
  unit: "pieces";
  enteredQuantity: number;
  saleUnit: "piece" | "packet";
  packSizeSnapshot: number;
  previousStock: number;
  newStock: number;
  reservedPieces: number;
  reason: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  auditId: string;
}
export interface AdjustmentCursor { createdAt: string; sequence: number }
export interface AdjustmentSection { items: AdjustmentItem[]; entries: StockAdjustment[]; nextCursor: AdjustmentCursor | null; serverTime: number }
export interface AdjustmentResult { adjustment: StockAdjustment; item: InventoryItem; serverTime: number }
export interface AdjustmentInput { quantity?: unknown; unit?: unknown; reason?: unknown; expectedStock?: unknown; expectedAvailable?: unknown; packSize?: unknown; requestId?: unknown }
