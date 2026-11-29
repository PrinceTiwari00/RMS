import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WasteSectionData } from "@/types/waste";
import type { InventoryItem } from "@/types";
import { availableWasteItems } from "@/domain/waste";

const state = vi.hoisted(() => ({ response: null as unknown, allowed: true }));
vi.mock("@/lib/store", () => ({ useStore: () => ({ allowed: () => state.allowed }), usePoll: () => ({ data: state.response, error: null, reload: async () => {} }) }));
import { WasteAndCount, WasteForm } from "@/components/WasteAndCount";

function payload(): WasteSectionData {
  return { serverTime: 100, nextCursor: null, items: [
    { id: "water", name: "Mineral water", sku: "WATER", saleMode: "both", packSize: 12, currentStock: 60, availablePieces: 60 },
    { id: "zero", name: "Zero stock item", sku: "ZERO", saleMode: "piece", packSize: 1, currentStock: 0, availablePieces: 0 },
  ], entries: [{ id: "waste", sequence: 1, inventoryItemId: "water", itemName: "Mineral water", sku: "WATER", unit: "pieces", quantity: 24, enteredQuantity: 2, saleUnit: "packet", packSizeSnapshot: 12, reason: "other", notes: "Broken packaging", loggedBy: "Kitchen Manager", loggedById: "manager", createdAt: "2026-11-28 12:00:00", businessDate: "2026-11-28", value: 0 }] };
}

describe("Waste & Count interface", () => {
  it("keeps successful deductions for several items visible until a newer poll arrives", () => {
    const data = payload();
    const changes = {
      water: { entry: data.entries[0], item: { ...data.items[0], availablePieces: 36, currentStock: 36 } as InventoryItem, serverTime: 101 },
      zero: { entry: data.entries[0], item: { ...data.items[1], availablePieces: 0 } as InventoryItem, serverTime: 102 },
    };
    expect(availableWasteItems(data, changes)).toHaveLength(1);
    expect(availableWasteItems(data, changes)[0].availablePieces).toBe(36);
    expect(availableWasteItems({ ...data, serverTime: 103, items: [{ ...data.items[0], availablePieces: 30 }] }, changes)[0].availablePieces).toBe(30);
  });
  it("renders the minimal fields, saved pack units, base pieces and permanent history without edit controls", () => {
    state.response = JSON.parse(JSON.stringify(payload()));
    const html = renderToStaticMarkup(React.createElement(WasteAndCount, { onChanged: () => {} }));
    for (const text of ["Waste &amp; Count", "Waste Log", "Quantity", "Unit", "Damage note (optional)", "Save Waste", "2", "packs", "24", "pieces deducted", "12", "pieces/pack", "Broken packaging", "Kitchen Manager", "WATER"]) expect(html).toContain(text);
    expect(html).not.toContain("Zero stock item");
    expect(html).not.toMatch(/Delete|Edit|Supplier|Purchase|Cost/);
    expect(html).toContain("12:00");
  });

  it("offers no selectable zero-stock items and prevents submission when nothing is available", () => {
    const html = renderToStaticMarkup(React.createElement(WasteForm, { items: [payload().items[1]], onSaved: () => {}, onStale: () => {} }));
    expect(html).toContain("No stock available for waste");
    expect(html).not.toContain("Zero stock item");
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("hides the section from unauthorized staff", () => {
    state.response = payload(); state.allowed = false;
    expect(renderToStaticMarkup(React.createElement(WasteAndCount, { onChanged: () => {} }))).toBe("");
    state.allowed = true;
  });
});
