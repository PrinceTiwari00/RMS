import type { InventoryItem, WasteEntry } from "@/types";

export type WasteItem = Pick<InventoryItem, "id" | "name" | "sku" | "saleMode" | "packSize" | "availablePieces" | "currentStock">;
export interface WasteCursor { createdAt: string; sequence: number }
export interface WasteSectionData { items: WasteItem[]; entries: WasteEntry[]; nextCursor: WasteCursor | null; serverTime: number }
export interface WasteResult { entry: WasteEntry; item: InventoryItem; serverTime: number }
