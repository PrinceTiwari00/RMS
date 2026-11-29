import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { all, db, get, migrate, resetConnection, run, scalar, withTenant } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createStaffOrder, addLines, cancelOrder, getActiveOrders, getOrder, sendToKitchen, transferOrder } from "@/server/orders";
import { handoffDish, serviceBoard } from "@/server/service";
import { getMenu } from "@/server/menu";
import { getTables } from "@/server/floor";
import { getStationView, markReady, metrics as kitchenMetrics } from "./kitchen-actions";
import { signInWithPin } from "@/server/staff";
import { closeCheck } from "@/server/checkout";
import { serviceStage } from "@/domain/service";
import { buildMetrics } from "@/server/state";
import type { SessionUser } from "@/types";

process.env.RMS_DB_PATH = ":memory:";
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-handoff-"));
let manager: SessionUser;
let server: SessionUser;
let colleague: SessionUser;
let cashier: SessionUser;
let itemId: string;
beforeAll(() => {
  seedIfEmpty();
  manager = signInWithPin("1357", false).user;
  server = signInWithPin("1111", false).user;
  colleague = signInWithPin("2222", false).user;
  cashier = signInWithPin("4444", false).user;
  itemId = getMenu().find((item) => item.isAvailable && item.course === "drink" && !item.groups.some((group) => group.isRequired))!.id;
});
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });

function ticket(quantity = 1) {
  const order = createStaffOrder({ guests: 1, channel: "takeout", guestName: "Handoff test" }, server);
  return addLines(order.id, [{ menuItemId: itemId, quantity }], server);
}

describe("ticket cancellation", () => {
  it("cancels an empty ticket, releases its table and keeps an audit record", () => {
    const table = getTables().find((entry) => entry.status === "available" && !entry.orderId)!;
    const order = createStaffOrder({ tableId: table.id, guests: 1 }, server);
    expect(() => cancelOrder(order.id, " ", server)).toThrow(/reason/);
    cancelOrder(order.id, "Opened by mistake", server);
    expect(getOrder(order.id)?.status).toBe("voided");
    expect(getActiveOrders().some((entry) => entry.id === order.id)).toBe(false);
    expect(getTables().find((entry) => entry.id === table.id)?.status).toBe("available");
    expect(Number(scalar("SELECT COUNT(*) FROM payments WHERE order_id=?", order.id))).toBe(0);
    expect(get<{ detail: string }>("SELECT detail FROM audit_log WHERE action='pos.cancel' AND entity_id=?", order.id)?.detail).toContain("Opened by mistake");
    const audits = Number(scalar("SELECT COUNT(*) FROM audit_log WHERE action='pos.cancel' AND entity_id=?", order.id));
    cancelOrder(order.id, "Opened by mistake", server);
    expect(Number(scalar("SELECT COUNT(*) FROM audit_log WHERE action='pos.cancel' AND entity_id=?", order.id))).toBe(audits);
    const target = getTables().find((entry) => entry.status === "available")!;
    expect(() => transferOrder(order.id, target.id, manager)).toThrow(/cancelled/);
    expect(() => closeCheck(order.id, { tenders: [{ method: "cash", amount: 100 }] }, manager)).toThrow(/cancelled/);
  });

  it("requires approval after sending, voids the kitchen work and leaves the table to clean", () => {
    const table = getTables().find((entry) => entry.status === "available" && !entry.orderId)!;
    const order = createStaffOrder({ tableId: table.id, guests: 1 }, server);
    addLines(order.id, [{ menuItemId: itemId }], server);
    const sent = sendToKitchen(order.id, server);
    expect(() => cancelOrder(order.id, "Wrong table", server)).toThrow(/manager PIN/);
    expect(getOrder(order.id)?.status).toBe("sent");
    cancelOrder(order.id, "Wrong table", server, "1357");
    expect(getOrder(order.id)?.activeItems).toHaveLength(0);
    expect(Number(scalar("SELECT COUNT(*) FROM voids WHERE order_id=?", order.id))).toBe(1);
    expect(getTables().find((entry) => entry.id === table.id)?.status).toBe("dirty");
    expect(() => markReady(sent.items[0].id, manager)).toThrow(/active kitchen/);
    expect(() => handoffDish(sent.items[0].id, "collect", server)).toThrow(/confirmed for serving/);
  });

  it("rejects cancellation after payment without changing the payment record", () => {
    const order = ticket();
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager);
    expect(() => cancelOrder(order.id, "Opened by mistake", manager)).toThrow(/payment/);
    expect(getOrder(order.id)?.status).toBe("closed");
    expect(Number(scalar("SELECT COUNT(*) FROM payments WHERE order_id=?", order.id))).toBe(1);
  });

  it("rolls back voids and item changes if the cancellation cannot finish", () => {
    const order = ticket();
    sendToKitchen(order.id, manager);
    db().exec("CREATE TEMP TRIGGER reject_cancel BEFORE UPDATE OF status ON orders WHEN NEW.status='voided' BEGIN SELECT RAISE(ABORT,'test cancellation failure'); END");
    try { expect(() => cancelOrder(order.id, "Mistaken order", manager)).toThrow(/test cancellation failure/); }
    finally { db().exec("DROP TRIGGER reject_cancel"); }
    expect(getOrder(order.id)?.status).toBe("sent");
    expect(getOrder(order.id)?.activeItems).toHaveLength(1);
    expect(Number(scalar("SELECT COUNT(*) FROM voids WHERE order_id=?", order.id))).toBe(0);
  });
});

describe("cook to server handoff", () => {
  it("supports kitchen-batch readiness, prevents double collection and records delivery", () => {
    const order = ticket(2);
    addLines(order.id, [{ menuItemId: itemId }], manager);
    const sent = sendToKitchen(order.id, server);
    const line = sent.items[0];
    expect(() => handoffDish(line.id, "collect", server)).toThrow(/cook must mark/);
    markReady(line.id, manager);
    expect(serviceBoard().dishes.filter((dish) => dish.orderId === order.id)).toHaveLength(2);
    expect(getOrder(order.id)?.allReady).toBe(true);
    expect(() => handoffDish(line.id, "collect", cashier)).toThrow(/pos.serve/);
    expect(() => handoffDish(line.id, "serve", server)).toThrow(/Collect/);
    handoffDish(line.id, "collect", server);
    handoffDish(line.id, "collect", server);
    expect(() => handoffDish(line.id, "collect", colleague)).toThrow(/Another server/);
    expect(() => handoffDish(line.id, "serve", colleague)).toThrow(/collecting server/);
    expect(getStationView(line.station).tickets.flatMap((entry) => entry.lines).some((entry) => entry.id === line.id)).toBe(false);
    handoffDish(line.id, "serve", server);
    expect(serviceBoard().dishes.some((dish) => dish.id === line.id)).toBe(false);
    const served = getOrder(order.id)!.items.find((entry) => entry.id === line.id)!;
    expect(served.pickedUpBy).toBe(server.id);
    expect(served.servedBy).toBe(server.id);
    expect(served.servedAt).toBeTruthy();
    expect(getOrder(order.id)?.status).toBe("sent");
    expect(Number(scalar("SELECT COUNT(*) FROM audit_log WHERE action='service.collect' AND entity_id=?", line.id))).toBe(1);
  });

  it("allows a mistaken collection to be returned but protects already served dishes", () => {
    const order = ticket();
    sendToKitchen(order.id, manager);
    const line = order.items[0];
    markReady(line.id, manager);
    handoffDish(line.id, "collect", server);
    expect(() => handoffDish(line.id, "return", colleague)).toThrow(/collecting server/);
    handoffDish(line.id, "return", server);
    expect(getOrder(order.id)?.items[0].pickedUpAt).toBeNull();
    markReady(line.id, manager);
    handoffDish(line.id, "collect", colleague);
    handoffDish(line.id, "serve", manager);
    expect(serviceStage(getOrder(order.id)!)).toBe("served");
    expect(() => handoffDish(line.id, "return", manager)).toThrow(/served dish/);
    expect(kitchenMetrics().readyToBump).toBeGreaterThanOrEqual(0);
  });

  it("keeps paid but unserved ready dishes visible until delivery", () => {
    const order = ticket();
    sendToKitchen(order.id, manager);
    markReady(order.items[0].id, manager);
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager);
    expect(serviceBoard().dishes.some((dish) => dish.id === order.items[0].id)).toBe(true);
    handoffDish(order.items[0].id, "collect", server);
    handoffDish(order.items[0].id, "serve", server);
    expect(getOrder(order.id)?.status).toBe("closed");
    expect(buildMetrics().readyForPickup).toBeGreaterThanOrEqual(0);
  });

  it("cannot cancel or collect another restaurant's records", () => {
    const order = ticket();
    const scope = { tenantId: "other", dbPath: path.join(directory, "other.db") };
    withTenant(scope, () => {
      migrate();
      expect(() => cancelOrder(order.id, "Wrong ticket", manager)).toThrow(/not found/);
      expect(() => handoffDish(order.items[0].id, "collect", server)).toThrow(/not found/);
    });
    expect(getOrder(order.id)?.status).toBe("open");
  });

  it("migrates pickup access once and preserves subsequent permission revocations", () => {
    run("DELETE FROM settings WHERE key='migration.food_pickup_permission'");
    run("DELETE FROM role_permissions WHERE permission='pos.serve'");
    migrate();
    const serverRole = get<{ id: string }>("SELECT id FROM roles WHERE name='server'")!.id;
    expect(get("SELECT role_id FROM role_permissions WHERE role_id=? AND permission='pos.serve'", serverRole)).toBeTruthy();
    const cashierRole = get<{ id: string }>("SELECT id FROM roles WHERE name='cashier'")!.id;
    expect(get("SELECT role_id FROM role_permissions WHERE role_id=? AND permission='pos.serve'", cashierRole)).toBeUndefined();
    run("DELETE FROM role_permissions WHERE role_id=? AND permission='pos.serve'", serverRole);
    migrate();
    expect(get("SELECT role_id FROM role_permissions WHERE role_id=? AND permission='pos.serve'", serverRole)).toBeUndefined();
    expect(all("PRAGMA foreign_key_check")).toHaveLength(0);
  });
});
