import type { KitchenDisplay, KitchenPreparation } from "@/types/kitchen-display";

export interface KitchenPatch { preparation: KitchenPreparation; serverTime: number }

/** A GET already in flight must not undo a successful button response. */
export function mergeKitchenDisplay(data: KitchenDisplay | null, patches: Record<string, KitchenPatch>): KitchenDisplay {
  const cards = new Map([...(data?.active ?? []), ...(data?.ready ?? [])].map(card => [card.id, card]));
  for (const { preparation, serverTime } of Object.values(patches)) {
    const current = cards.get(preparation.id);
    if (current ? current.revision < preparation.revision : !data || data.serverTime <= serverTime) cards.set(preparation.id, preparation);
  }
  const ordered = [...cards.values()].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.batchNumber - b.batchNumber || a.id.localeCompare(b.id));
  return { active: ordered.filter(card => card.status !== "ready"), ready: ordered.filter(card => card.status === "ready"), serverTime: data?.serverTime ?? 0 };
}
