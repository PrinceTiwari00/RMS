import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { all, db, get, migrate, resetConnection, run, scalar, withTenant } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createStaffOrder, addLines, sendToKitchen, getOrder, cancelOrder, updateLine, approveOrder } from "@/server/orders";
import { kitchenDisplay, changeKitchenPreparation } from "@/server/kitchen-display";

import { handoffDish, serviceBoard } from "@/server/service";
import { closeCheck } from "@/server/checkout";
import { notificationFeed } from "@/server/notifications";
import { subscribeTenantEvents, type RmsEvent } from "@/server/events";
import { getMenu } from "@/server/menu";
import { getStaff } from "@/server/staff";
import { loadUser } from "@/server/identity";
import { dispatch } from "@/server/router";
import "@/server/routes/kitchen-display";
import type { SessionUser } from "@/types";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-kitchen-display-"));
process.env.RMS_DB_PATH = path.join(directory, "rms.db");
let manager: SessionUser, cook: SessionUser, server: SessionUser, cashier: SessionUser;
let menuItemId: string;
beforeAll(() => {
  seedIfEmpty();
  migrate(); // Normalize legacy seed payment categories before taking preservation snapshots.
  const user = (role: string) => loadUser(getStaff().find(member => member.role === role)!.id)!;
  manager = user("manager"); cook = user("cook"); server = user("server"); cashier = user("cashier");
  menuItemId = getMenu().find(item => item.isAvailable && !item.groups.some(group => group.isRequired))!.id;
});
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });

function ticket(confirmed = true, quantity = 2) {
  const order = createStaffOrder({ channel: "takeout", guests: 1, guestName: "Kitchen test" }, manager);
  addLines(order.id, [{ menuItemId, quantity, note: "No chilli" }], manager);
  return confirmed ? sendToKitchen(order.id, manager) : getOrder(order.id)!;
}
const active = (orderId: string) => kitchenDisplay().active.find(card => card.orderId === orderId)!;
const alerts = (orderId: string) => Number(scalar("SELECT COUNT(*) FROM staff_notifications WHERE kind='dish_ready' AND order_id=?", orderId));
const history = (id: string, action: string) => Number(scalar("SELECT COUNT(*) FROM audit_log WHERE entity_id=? AND action=?", id, action));
function financialSnapshot() {
  return ["orders", "inventory_items", "inventory_transactions", "payments"].map(table => ({ table, hash: createHash("sha256").update(JSON.stringify(all(`SELECT * FROM ${table} ORDER BY rowid`))).digest("hex") }));
}
async function request(method: string, url: string, user: SessionUser | null, body = {}) {
  const result = await dispatch({ method, segments: url.split("/"), query: new URLSearchParams(), user, body });
  if (result.kind === "no-match") throw new Error("Route was not registered");
  return result.response;
}

describe("single-screen kitchen preparation", () => {
  it("shows only confirmed lines, with quantities, modifiers, notes and order time", () => {
    const draft = ticket(false);
    expect(active(draft.id)).toBeUndefined();
    const order = sendToKitchen(draft.id, manager);
    run("INSERT INTO order_item_modifiers (id,order_item_id,group_name,name_snapshot,price_at_time) VALUES (?,?,?,?,0)", "kds-test-modifier", order.items[0].id, "Size", "Large");
    run("UPDATE orders SET note='Allergy: nuts' WHERE id=?", order.id);
    const card = active(order.id);
    expect(card).toMatchObject({ orderId: order.id, orderNumber: order.checkNumber, status: "received", destination: "Kitchen test", note: "Allergy: nuts", startedAt: null, readyAt: null });
    expect(card.receivedAt).toBeTruthy();
    expect(card.items[0]).toMatchObject({ name: order.items[0].name, quantity: 2, variations: ["Size: Large"], note: "No chilli" });
    expect(kitchenDisplay().active.map(row => row.receivedAt)).toEqual(kitchenDisplay().active.map(row => row.receivedAt).sort());
  });

  it("requires Start Cooking before Order Ready and persists both timestamps and audit records", () => {
    const order = ticket(), card = active(order.id);
    expect(() => changeKitchenPreparation(card.id, "ready", card.revision, cook)).toThrow(/Start Cooking/);
    const before = financialSnapshot();
    const cooking = changeKitchenPreparation(card.id, "start", card.revision, cook).preparation;
    expect(cooking.status).toBe("cooking");
    expect(cooking.startedAt).toBeTruthy();
    expect(getOrder(order.id)?.items.every(line => line.kdsStatus !== "HOLD")).toBe(true);
    const ready = changeKitchenPreparation(card.id, "ready", cooking.revision, cook).preparation;
    expect(ready).toMatchObject({ status: "ready", startedAt: cooking.startedAt });
    expect(ready.readyAt).toBeTruthy();
    expect(getOrder(order.id)?.items[0]).toMatchObject({ kdsStatus: "READY", readyAt: ready.readyAt });
    expect(active(order.id)).toBeUndefined();
    expect(kitchenDisplay().ready.some(row => row.id === ready.id)).toBe(true);
    expect(history(card.id, "kitchen.start")).toBe(1);
    expect(history(card.id, "kitchen.ready")).toBe(1);
    expect(financialSnapshot()).toEqual(before);
  });

  it("makes duplicate clicks from two screens idempotent and notifies the server exactly once", async () => {
    const order = ticket(), card = active(order.id);
    const starts = await Promise.all([1, 2].map(() => request("POST", `kitchen/preparations/${card.id}/start`, cook, { revision: card.revision })));
    expect(starts.map(result => result.status)).toEqual([200, 200]);
    expect(history(card.id, "kitchen.start")).toBe(1);
    const cooking = active(order.id);
    const events: RmsEvent[] = [];
    const unsubscribe = subscribeTenantEvents("default", event => events.push(event));
    try {
      const responses = await Promise.all([1, 2].map(() => request("POST", `kitchen/preparations/${card.id}/ready`, cook, { revision: cooking.revision })));
      expect(responses.map(result => result.status)).toEqual([200, 200]);
    } finally { unsubscribe(); }
    expect(alerts(order.id)).toBe(1);
    expect(history(card.id, "kitchen.ready")).toBe(1);
    expect(events.filter(event => event.type === "notification.created")).toHaveLength(1);
    expect(events.filter(event => event.type === "kds.updated" && event.orderId === order.id)).toHaveLength(1);
    expect(events.filter(event => event.type === "order.updated" && event.orderId === order.id)).toHaveLength(1);
    const notice = notificationFeed(server).notifications.find(row => row.title.includes(`#${order.checkNumber}`))!;
    expect(notice).toMatchObject({ kind: "dish_ready", href: "/service", actionLabel: "Collect food" });
    expect(serviceBoard().dishes.some(dish => dish.orderId === order.id)).toBe(true);
  });

  it("rejects stale and conflicting transitions when an order changes on another screen", () => {
    const order = ticket(), card = active(order.id);
    const cooking = changeKitchenPreparation(card.id, "start", card.revision, cook).preparation;
    expect(() => changeKitchenPreparation(card.id, "ready", card.revision, cook)).toThrow(/another screen/);
    updateLine(order.id, order.items[0].id, { quantity: 3, note: "Changed note" }, manager);
    expect(() => changeKitchenPreparation(card.id, "ready", cooking.revision, cook)).toThrow(/another screen/);
    const updated = active(order.id);
    expect(updated.items[0]).toMatchObject({ quantity: 3, note: "Changed note" });
    changeKitchenPreparation(card.id, "ready", updated.revision, cook);
    expect(() => changeKitchenPreparation(card.id, "start", card.revision, cook)).toThrow(/another screen/);
    expect(alerts(order.id)).toBe(1);
  });

  it("keeps confirmed cooking work visible during QR approval and creates a separate round for later items", () => {
    const order = ticket(), card = active(order.id);
    const cooking = changeKitchenPreparation(card.id, "start", card.revision, cook).preparation;
    const pending = addLines(order.id, [{ menuItemId, holdForApproval: true }], manager);
    expect(pending.approvalStatus).toBe("pending_staff");
    expect(active(order.id).items).toHaveLength(1);
    expect(active(order.id).status).toBe("cooking");
    approveOrder(order.id, manager);
    const rounds = kitchenDisplay().active.filter(row => row.orderId === order.id);
    expect(rounds).toHaveLength(2);
    expect(rounds.find(row => row.id !== card.id)).toMatchObject({ status: "received", batchNumber: 2 });
    changeKitchenPreparation(card.id, "ready", cooking.revision, cook);
    expect(active(order.id)).toMatchObject({ status: "received", batchNumber: 2 });
    expect(getOrder(order.id)?.items.filter(line => line.kdsStatus === "READY")).toHaveLength(1);
  });

  it("adds new confirmed items to a waiting card and invalidates its older revision", () => {
    const order = ticket(), card = active(order.id);
    addLines(order.id, [{ menuItemId, quantity: 1 }], manager);
    expect(() => changeKitchenPreparation(card.id, "start", card.revision, cook)).toThrow(/another screen/);
    const updated = active(order.id);
    expect(updated.items).toHaveLength(2);
    expect(updated.revision).toBeGreaterThan(card.revision);
    changeKitchenPreparation(updated.id, "start", updated.revision, cook);
  });

  it("preserves ready history after server delivery or cancellation, and supports paid but unserved orders", () => {
    const order = ticket(), card = active(order.id);
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }], force: true, note: "Customer paid before collection" }, manager);
    expect(active(order.id).id).toBe(card.id);
    const cooking = changeKitchenPreparation(card.id, "start", card.revision, cook).preparation;
    changeKitchenPreparation(card.id, "ready", cooking.revision, cook);
    handoffDish(order.items[0].id, "collect", server);
    handoffDish(order.items[0].id, "serve", server);
    expect(kitchenDisplay().ready.some(row => row.id === card.id)).toBe(false);
    expect(get("SELECT ready_at FROM kitchen_preparations WHERE id=?", card.id)).toBeTruthy();
    expect(history(card.id, "kitchen.ready")).toBe(1);
    expect(getOrder(order.id)?.status).toBe("closed");
    expect(() => changeKitchenPreparation(card.id, "ready", cooking.revision, cook)).toThrow(/cancelled or collected/);
    const cancelled = ticket(), cancelledCard = active(cancelled.id);
    cancelOrder(cancelled.id, "Mistaken ticket", manager);
    expect(active(cancelled.id)).toBeUndefined();
    expect(get("SELECT id FROM kitchen_preparations WHERE id=?", cancelledCard.id)).toBeTruthy();
  });

  it("rolls back all status and notification writes if recording the transition fails", () => {
    const order = ticket(), card = active(order.id);
    const cooking = changeKitchenPreparation(card.id, "start", card.revision, cook).preparation;
    db().exec("CREATE TEMP TRIGGER reject_kitchen_audit BEFORE INSERT ON audit_log WHEN NEW.action='kitchen.ready' BEGIN SELECT RAISE(ABORT,'test kitchen failure'); END");
    try { expect(() => changeKitchenPreparation(card.id, "ready", cooking.revision, cook)).toThrow(/test kitchen failure/); }
    finally { db().exec("DROP TRIGGER reject_kitchen_audit"); }
    expect(active(order.id).status).toBe("cooking");
    expect(getOrder(order.id)?.items[0].kdsStatus).not.toBe("READY");
    expect(alerts(order.id)).toBe(0);
    expect(history(card.id, "kitchen.ready")).toBe(0);
  });

  it("requires authenticated view and update permissions on the backend", async () => {
    const order = ticket(), card = active(order.id);
    const readonly: SessionUser = { ...cook, permissions: ["kds.view"] };
    expect((await request("GET", "kitchen/board", null)).status).toBe(401);
    expect((await request("GET", "kitchen/board", { ...cashier, permissions: [] })).status).toBe(403);
    expect((await request("GET", "kitchen/board", readonly)).status).toBe(200);
    expect((await request("POST", `kitchen/preparations/${card.id}/start`, readonly, { revision: card.revision })).status).toBe(403);
    expect(() => changeKitchenPreparation(card.id, "start", card.revision, server)).toThrow(/permission/);
    expect((await request("POST", `kitchen/preparations/${card.id}/start`, cook, {})).status).toBe(400);
    expect((await request("POST", `kitchen/preparations/${card.id}/start`, cook, { revision: -1 })).status).toBe(400);
    expect((await request("POST", `kitchen/preparations/${card.id}/start`, cook, { revision: 1.5 })).status).toBe(400);
    expect(active(order.id).status).toBe("received");
  });

  it("isolates kitchen records by restaurant", () => {
    const order = ticket(), card = active(order.id);
    withTenant({ tenantId: "other", dbPath: path.join(directory, "other.db") }, () => {
      migrate();
      expect(kitchenDisplay().active).toHaveLength(0);
      expect(() => changeKitchenPreparation(card.id, "start", card.revision, cook)).toThrow(/not found/);
    });
    expect(active(order.id).id).toBe(card.id);
  });

  it("persists cooking state after reconnect and safely reapplies migration without changing business records", () => {
    const order = ticket(), card = active(order.id);
    const cooking = changeKitchenPreparation(card.id, "start", card.revision, cook).preparation;
    const before = financialSnapshot();
    resetConnection();
    migrate();
    expect(active(order.id)).toEqual(cooking);
    expect(financialSnapshot()).toEqual(before);
    expect(all("PRAGMA foreign_key_check")).toHaveLength(0);
    expect(scalar("PRAGMA integrity_check")).toBe("ok");
  });
});
