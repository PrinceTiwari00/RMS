import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mergeKitchenDisplay } from "@/domain/kitchen-display";
import type { KitchenDisplay, KitchenPreparation } from "@/types/kitchen-display";

const state = vi.hoisted(() => ({ response: null as unknown, canUpdate: true, canView: true, role: "cook", permissions: ["kds.view", "kds.ready"], liveCallback: null as unknown, poll: null as unknown }));
vi.mock("@/lib/store", () => ({
  useStore: () => ({ user: { id: state.role, role: state.role }, loading: false, signOut: async () => {}, allowed: (permission: string) => state.permissions.includes(permission) && (permission === "kds.ready" ? state.canUpdate : state.canView) }),
  usePoll: (path: string, options: unknown) => { state.poll = { path, options }; return { data: state.response, error: null, reload: async () => {} }; },
  useLiveEvents: (callback: unknown) => { state.liveCallback = callback; return true; },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
import KitchenPage from "@/app/kitchen/page";

function card(id: string, status: KitchenPreparation["status"]): KitchenPreparation {
  return { id, orderId: `order-${id}`, orderNumber: Number(id), destination: "Table 1", note: "Nut allergy", batchNumber: 1, status, revision: status === "received" ? 0 : status === "cooking" ? 1 : 2,
    receivedAt: "2026-11-28 12:05:00", startedAt: status === "received" ? null : "2026-11-28 12:06:00", readyAt: status === "ready" ? "2026-11-28 12:10:00" : null,
    items: [{ id: `item-${id}`, name: "Vegetable momo", quantity: 2, variations: ["Style: Steamed"], note: "No chilli" }] };
}
function payload(): KitchenDisplay { return { active: [card("1", "received"), card("2", "cooking")], ready: [card("3", "ready")], serverTime: 100 }; }

describe("minimal kitchen screen", () => {
  it("preserves the cook's two preparation actions, adds corner Logout, and keeps navigation absent", () => {
    state.response = JSON.parse(JSON.stringify(payload()));
    const html = renderToStaticMarkup(React.createElement(KitchenPage));
    for (const text of ["Order Received", "Cooking", "Ready to Serve", "Vegetable momo", "Style: Steamed", "No chilli", "Nut allergy", "12:05", "Table 1", "START COOKING", "ORDER READY", "Live orders"]) expect(html).toContain(text);
    expect((html.match(/<button/g) ?? [])).toHaveLength(3);
    expect(html).toContain("Logout");
    expect(html).toContain("min-h-16");
    expect(html).not.toMatch(/<input|<select|<nav|<table|<a /);
    expect(html).toContain('aria-label="Active preparation"');
    expect(html).toContain('aria-label="Ready to Serve"');
    expect(state.poll).toEqual({ path: "kitchen/board", options: { interval: 2000, enabled: true } });
    expect(typeof state.liveCallback).toBe("function");
  });

  it("shows only actual authorized existing links in the manager sidebar without granting capabilities", () => {
    state.role = "manager";
    state.permissions = ["kds.view", "kds.ready", "admin.inventory"];
    state.response = payload();
    const html = renderToStaticMarkup(React.createElement(KitchenPage));
    expect(html).toContain('aria-label="Manager kitchen navigation"');
    expect(html).toContain('href="/kitchen"');
    expect(html).toContain('href="/admin/inventory"');
    for (const path of ["/admin/users", "/admin/settings", "/admin/zreport", "/pos"]) expect(html).not.toContain(`href="${path}"`);
    expect(html).toContain("START COOKING");expect(html).toContain("ORDER READY");expect(html).toContain("Logout");
    state.role = "cook";state.permissions = ["kds.view", "kds.ready"];
  });

  it("renders every overflow order with an explicit oldest-first scrolling strategy", () => {
    state.response = { active: Array.from({ length: 40 }, (_, index) => card(String(index + 1), "received")), ready: [], serverTime: 100 };
    const html = renderToStaticMarkup(React.createElement(KitchenPage));
    expect((html.match(/<article/g) ?? [])).toHaveLength(40);
    expect(html).toContain("Oldest first");
    expect(html).toContain("Scroll to see all orders");
    expect(html).toContain("overflow-y-auto");
  });

  it("disables actions for view-only staff and blocks the screen without view permission", () => {
    state.response = payload(); state.canUpdate = false;
    const html = renderToStaticMarkup(React.createElement(KitchenPage));
    expect(html).toContain("View only");
    expect((html.match(/disabled=""/g) ?? [])).toHaveLength(2);
    state.canView = false;
    expect(renderToStaticMarkup(React.createElement(KitchenPage))).toContain("Kitchen access is required");
    state.canView = true; state.canUpdate = true;
  });

  it("keeps successful changes visible when an older polling response arrives", () => {
    const data = payload(), ready = { ...card("1", "ready"), revision: 2 };
    const patches = { "1": { preparation: ready, serverTime: 101 } };
    const result = mergeKitchenDisplay(data, patches);
    expect(result.active.some(row => row.id === "1")).toBe(false);
    expect(result.ready.find(row => row.id === "1")).toEqual(ready);
    const newer = { ...data, active: [{ ...card("1", "received"), revision: 3 }], ready: [], serverTime: 102 };
    expect(mergeKitchenDisplay(newer, patches).active[0].revision).toBe(3);
    expect(mergeKitchenDisplay({ active: [], ready: [], serverTime: 102 }, patches).ready).toHaveLength(0);
  });
});
