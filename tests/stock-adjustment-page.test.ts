import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adjustmentItems, adjustmentPreview } from "@/domain/stock-adjustment";
import type { AdjustmentSection, StockAdjustment } from "@/types/stock-adjustment";
import type { InventoryItem } from "@/types";

const state = vi.hoisted(() => ({ response: null as unknown, allowed: true }));
vi.mock("@/lib/store", () => ({ useStore: () => ({ allowed: () => state.allowed }), usePoll: () => ({ data: state.response, error: null, reload: async () => {} }) }));
import { StockAdjustmentForm, StockAdjustmentPanel } from "@/components/StockAdjustmentPanel";

function payload(): AdjustmentSection {
  return { serverTime: 100, nextCursor: null, items: [{ id: "water", name: "Mineral water", sku: "WATER", saleMode: "both", packSize: 12, currentStock: 100, availablePieces: 100, reservedPieces: 0, isActive: true }, { id: "zero", name: "Zero stock correction", sku: "ZERO", saleMode: "piece", packSize: 1, currentStock: 0, availablePieces: 0, reservedPieces: 0, isActive: true }],
    entries: [{ id: "adjustment", sequence: 1, inventoryItemId: "water", itemName: "Mineral water", sku: "WATER", previousQuantity: 100, newQuantity: 85, difference: -15, unit: "pieces", enteredQuantity: 85, saleUnit: "piece", packSizeSnapshot: 1, previousStock: 100, newStock: 85, reservedPieces: 0, reason: "Physical stock count correction", actorId: "admin-id", actorName: "Administrator", createdAt: "2026-11-28 12:00:00", auditId: "audit-id" }] };
}

describe("manual adjustment interface", () => {
  it("renders the requested fields and complete expandable history with no destructive controls", () => {
    state.response = JSON.parse(JSON.stringify(payload()));
    const html = renderToStaticMarkup(React.createElement(StockAdjustmentPanel, { onChanged: () => {} }));
    for (const text of ["Manual Stock Adjustment", "Stock Adjustment History", "New quantity", "Reason (required)", "Save Adjustment", "Physical stock count correction", "WATER", "100", "85", "-15", "Administrator", "admin-id", "12:00"]) expect(html).toContain(text);
    expect(html).toContain("<details");
    expect(html).toContain("<summary");
    expect(html).toContain("<textarea");
    expect(html).toContain("Zero stock correction");
    expect(html).not.toMatch(/Delete|Remove|Edit audit/);
  });

  it("shows current quantity and both unit choices for a selected item", () => {
    const html = renderToStaticMarkup(React.createElement(StockAdjustmentForm, { items: payload().items, initialItemId: "water", onSaved: () => {}, onStale: () => {} }));
    expect(html).toContain("Current available: 100 pieces");
    expect(html).toContain('value="piece"');
    expect(html).toContain('value="packet"');
    expect(html).toContain('required=""');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("shows fixed packs for packed-only stock and preserves conversion in previews", () => {
    const item = { ...payload().items[0], saleMode: "packed" as const };
    const html = renderToStaticMarkup(React.createElement(StockAdjustmentForm, { items: [item], initialItemId: "water", onSaved: () => {}, onStale: () => {} }));
    expect(html).toContain("1 pack = 12 pieces");
    expect((html.match(/<select/g) ?? [])).toHaveLength(1);
    expect(adjustmentPreview(item, 7, "packet")).toMatchObject({ newQuantity: 84, difference: -16 });
  });

  it("hides the panel for unauthorized users and retains confirmed stock against older polls", () => {
    state.allowed = false;
    expect(renderToStaticMarkup(React.createElement(StockAdjustmentPanel, { onChanged: () => {} }))).toBe("");
    state.allowed = true;
    const data = payload(), changes = { water: { adjustment: data.entries[0] as StockAdjustment, item: { ...data.items[0], currentStock: 85, availablePieces: 85 } as InventoryItem, serverTime: 101 } };
    expect(adjustmentItems(data, changes).find(item => item.id === "water")?.availablePieces).toBe(85);
    expect(adjustmentItems({ ...data, serverTime: 102 }, changes).find(item => item.id === "water")?.availablePieces).toBe(100);
  });
});
