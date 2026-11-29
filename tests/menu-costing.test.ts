import { beforeAll, describe, expect, it } from "vitest";
import { get, migrate, run } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { dispatch } from "@/server/router";
import { loadUser } from "@/server/identity";
import { createMenuItem, getMenuItem, refreshItemCost } from "@/server/menu";
import { createInventoryItem, updateInventoryItem } from "@/server/inventory";
import { setStockLink } from "@/server/sellable-stock";
import "@/server/routes";
import type { SessionUser } from "@/types";

let manager: SessionUser;
beforeAll(() => {
  seedIfEmpty();
  migrate();
  manager = loadUser(get<{ id: string }>("SELECT e.id FROM employees e JOIN roles r ON r.id = e.role_id WHERE r.name = 'manager'")!.id)!;
});

async function postItem(body: Record<string, unknown>) {
  const result = await dispatch({ method: "POST", segments: ["menu", "items"], query: new URLSearchParams(), body, user: manager });
  if (result.kind === "no-match") throw new Error("Missing menu creation route");
  return { status: result.response.status, payload: await result.response.json() };
}

/**
 * Margin is a display-only derivation of price and cost. A dish costs nothing
 * until Inventory supplies a per-piece cost, so 100% here means "no cost set",
 * not "free to make".
 */
describe("menu item costing", () => {
  it("reports an unlinked dish as zero-cost instead of inventing a margin", () => {
    const item = createMenuItem({ name: "Costing unlinked dish", price: 32000 });
    expect(item.cost).toBe(0);
    expect(item.costBasis).toBe("unset");
    expect(item.marginKnown).toBe(false);
    // Not 100%: an unset cost is unknown, not free food.
    expect(item.marginPercent).toBe(0);
    expect(item.foodCostPercent).toBe(0);
  });

  it("takes the margin from the linked sellable cost, not the menu price", () => {
    const stock = createInventoryItem({ name: "Costing water bottle", sku: "COST-WATER" }, manager);
    updateInventoryItem(stock.id, { unitCost: 2500 }, manager);
    const dish = createMenuItem({ name: "Costing linked bottle", price: 6000, course: "drink" });
    setStockLink(stock.id, dish.id, "piece", manager);

    const linked = getMenuItem(dish.id)!;
    expect(linked.costBasis).toBe("linked");
    expect(linked.marginKnown).toBe(true);
    expect(linked.cost).toBe(2500);
    expect(linked.marginPercent).toBe(58.33);
    expect(linked.foodCostPercent).toBe(41.67);

    // A later purchase price flows through to the dish cost and its margin.
    updateInventoryItem(stock.id, { unitCost: 3000 }, manager);
    expect(refreshItemCost(dish.id)).toBe(3000);
    expect(getMenuItem(dish.id)!.marginPercent).toBe(50);
  });

  it("stores the rupee price sent by the menu screen as paisa, once", async () => {
    // The menu editor sends whole/decimal rupees; the API owns the ×100.
    const { status, payload } = await postItem({ name: "Costing route dish", price: 320, course: "entree" });
    expect(status).toBe(201);
    expect(payload.price).toBe(32000);
    expect(payload.cost).toBe(0);
    expect(payload.marginKnown).toBe(false);
    expect(payload.marginPercent).toBe(0);

    // Prices do not drift when the item is edited and re-saved unchanged.
    const updated = await dispatch({
      method: "PATCH",
      segments: ["menu", "items", payload.id],
      query: new URLSearchParams(),
      body: { price: 320 },
      user: manager,
    });
    if (updated.kind === "no-match") throw new Error("Missing menu update route");
    expect(updated.response.status).toBe(200);
    expect((await updated.response.json()).price).toBe(32000);
  });

  it("keeps the stored cost of an archived recipe dish instead of recalcuating it", () => {
    const stock = createInventoryItem({ name: "Costing archived stock", sku: "COST-ARCHIVED" }, manager);
    const dish = createMenuItem({ name: "Costing archived dish", price: 10000 });
    run("UPDATE menu_items SET cost = 900 WHERE id = ?", dish.id);
    run("INSERT INTO recipes (menu_item_id, inventory_item_id, quantity_required) VALUES (?, ?, 10)", dish.id, stock.id);
    updateInventoryItem(stock.id, { unitCost: 2500 }, manager);
    expect(refreshItemCost(dish.id)).toBe(900);
    expect(getMenuItem(dish.id)!.cost).toBe(900);
  });
});
