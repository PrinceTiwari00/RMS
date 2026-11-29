import type { WasteItem, WasteResult, WasteSectionData } from "@/types/waste";

/** Preserve each successful deduction while an older stock poll is still arriving. */
export function availableWasteItems(data: WasteSectionData, changes: Record<string, WasteResult>): WasteItem[] {
  const items = new Map(data.items.map(item => [item.id, item]));
  for (const change of Object.values(changes)) if (data.serverTime <= change.serverTime) items.set(change.item.id, change.item);
  return [...items.values()].filter(item => item.availablePieces > 0);
}
