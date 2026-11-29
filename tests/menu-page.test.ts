import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { migrate, resetConnection } from "@/db/client";
import { getCategories, getMenu, getMenuByCategory } from "@/server/menu";
import { createMenuItem } from "@/server/menu";
import type { MenuItem } from "@/types";

const state = vi.hoisted(() => ({ response: null as unknown, error: null as string | null }));
vi.mock("@/lib/store", () => ({
  useStore: () => ({ allowed: () => true }),
  usePoll: () => ({ data: state.response, error: state.error, reload: async () => {} }),
}));
import MenuPage from "@/app/(staff)/admin/menu/page";

process.env.RMS_DB_PATH = ":memory:";
beforeAll(() => {
  migrate();
  // An unlinked dish: the menu screen has no cost to show for it.
  createMenuItem({ name: "Page unlinked dish", price: 32000 });
});
afterAll(() => resetConnection());

/** The exact wire shape the page polls, after JSON serialization. */
function response() {
  const payload = JSON.parse(JSON.stringify({ categories: getCategories(), items: getMenu({ includeUnavailable: true }), grouped: getMenuByCategory() }));
  state.response = payload;
  return payload as { items: MenuItem[] };
}

describe("menu screen costing labels", () => {
  it("never shows a 100% margin for a dish whose cost is unknown", () => {
    const data = response();
    const unlinked = data.items.find((item) => !item.stockItemId)!;
    expect(unlinked.marginKnown).toBe(false);
    expect(unlinked.marginPercent).toBe(0);

    const html = renderToStaticMarkup(React.createElement(MenuPage));
    expect(html).toContain("cost not set");
    expect(html).toContain("no cost");
    // The old copy printed "margin 100%" for these rows.
    expect(html).not.toContain("margin 100%");
    expect(html).not.toContain("NaN");
  });
});
