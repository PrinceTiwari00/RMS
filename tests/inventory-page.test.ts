import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { migrate, resetConnection } from "@/db/client";
import { createInventoryItem, getInventoryItems, inventoryCategories, inventoryMetrics, receiveStock, updateInventoryItem } from "@/server/inventory";
import type { InventoryItem } from "@/types";

const state = vi.hoisted(() => ({ response: null as unknown, path: "", error: null as string | null }));
vi.mock("@/lib/store", () => ({
  useStore: () => ({ allowed: () => true }),
  usePoll: (path: string) => { state.path = path; return { data: state.response, error: state.error, reload: async () => {} }; },
}));
import InventoryPage from "@/app/(staff)/admin/inventory/page";

process.env.RMS_DB_PATH = ":memory:";
beforeAll(() => migrate());
afterAll(() => resetConnection());
function response() {
  // Exercise the real wire format: JSON cannot represent Infinity.
  const payload = JSON.parse(JSON.stringify({ items: getInventoryItems(), metrics: inventoryMetrics(), categories: inventoryCategories(), reasons: [] }));
  state.response = payload;
  return payload as { items: InventoryItem[] };
}

describe("inventory page with minimal stock records", () => {
  it("sends valid filter parameters and displays API failures instead of an endless loading message", () => {
    state.response = null;
    state.error = "Connection failed";
    const html = renderToStaticMarkup(React.createElement(InventoryPage));
    expect(new URL(state.path, "http://local/").searchParams.get("health")).toBe("all");
    expect(state.path).not.toContain("??");
    expect(html).toContain('role="alert"');expect(html).toContain("Connection failed");expect(html).toContain("Retry");
    expect(html).not.toContain("Loading inventory");
    state.error = null;
  });
  it("renders a new zero-stock item with no usage history after JSON serialization", () => {
    createInventoryItem({ name: "Water Bottle", sku: "PAGE-WATER" }, null);
    const data = response();
    expect(data.items[0].daysOfCover).toBeNull();
    const html = renderToStaticMarkup(React.createElement(InventoryPage));
    expect(html).toContain("Water Bottle");
    expect(html).toContain("Add Item");
    expect(html).not.toContain("NaN");
  });

  it("renders stocked items without usage history alongside normal finite cover", () => {
    const stocked = createInventoryItem({ name: "Stocked no history", sku: "PAGE-STOCKED" }, null);
    receiveStock(stocked.id, { saleMode: "both", pieces: 25, packSize: 12 }, null);
    const tracked = createInventoryItem({ name: "Tracked usage", sku: "PAGE-TRACKED" }, null);
    receiveStock(tracked.id, { saleMode: "piece", pieces: 25 }, null);
    updateInventoryItem(tracked.id, { avgDailyUsage: 10 }, null);
    const data = response();
    expect(data.items.find(item => item.id === stocked.id)?.daysOfCover).toBeNull();
    expect(data.items.find(item => item.id === tracked.id)?.daysOfCover).toBe(2.5);
    const html = renderToStaticMarkup(React.createElement(InventoryPage));
    expect(html).toContain("Stocked no history");
    expect(html).toContain("2.5d");
  });
});
