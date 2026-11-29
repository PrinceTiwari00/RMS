import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { get, run, scalar, resetConnection } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createStaffOrder, addLines, getOrder, sendToKitchen } from "@/server/orders";
import { closeCheck, paymentQr } from "@/server/checkout";
import { getStaff } from "@/server/staff";
import { loadUser } from "@/server/identity";
import { getMenu } from "@/server/menu";
import { getTables } from "@/server/floor";
import { serviceStage, searchTickets } from "@/domain/service";
import { landingFor, permissionsFor } from "@/domain/permissions";
import { businessDateNow } from "@/domain/time";
import type { OrderSnapshot, SessionUser } from "@/types";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-operations-"));
process.env.RMS_DB_PATH = path.join(directory, "restaurant.db");
let manager: SessionUser;

beforeAll(() => {
  seedIfEmpty();
  manager = loadUser(getStaff().find((member) => member.role === "manager")!.id)!;
});
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });

describe("daily restaurant operations", () => {
  it("routes managers to operations and other staff to their permitted work", () => {
    expect(landingFor(permissionsFor("manager"))).toBe("/overview");
    expect(landingFor(permissionsFor("shift_lead"))).toBe("/overview");
    expect(landingFor(permissionsFor("server"))).toBe("/pos");
    expect(landingFor(permissionsFor("cook"))).toBe("/kitchen");
    expect(landingFor(["kds.bump"])).toBe("/login");
    expect(landingFor([])).toBe("/login");
  });

  it("keeps POS tickets and floor occupancy consistent and rejects a second ticket", () => {
    const table = getTables().find((entry) => entry.status === "available" && !entry.orderId)!;
    const order = createStaffOrder({ tableId: table.id, guests: 1, channel: "dine_in" }, manager);
    const seated = getTables().find((entry) => entry.id === table.id)!;
    expect(seated.status).toBe("seated");
    expect(seated.orderId).toBe(order.id);
    expect(seated.serverId).toBe(manager.id);
    expect(seated.guests).toBe(1);
    expect(() => createStaffOrder({ tableId: table.id, guests: 1 }, manager)).toThrow(/already has an active ticket/);
    expect(Number(scalar("SELECT COUNT(*) FROM orders WHERE table_id = ? AND status = 'open'", table.id))).toBe(1);
  });

  it("rejects oversized parties without changing seating or opening a ticket", () => {
    const table = getTables().find((entry) => entry.status === "available" && !entry.orderId)!;
    const count = Number(scalar("SELECT COUNT(*) FROM orders"));
    expect(() => createStaffOrder({ tableId: table.id, guests: table.capacity + 1 }, manager)).toThrow(/choose a larger table/);
    expect(get<{ status: string }>("SELECT status FROM tables WHERE id = ?", table.id)?.status).toBe("available");
    expect(Number(scalar("SELECT COUNT(*) FROM orders"))).toBe(count);
  });

  it("validates guest counts and keeps delivery orders off the floor", () => {
    expect(() => createStaffOrder({ guests: Number.NaN }, manager)).toThrow(/positive whole number/);
    expect(() => createStaffOrder({ guests: 1.5 }, manager)).toThrow(/positive whole number/);
    const table = getTables()[0];
    expect(() => createStaffOrder({ tableId: table.id, guests: 1, channel: "delivery" }, manager)).toThrow(/Only dine-in/);
    const order = createStaffOrder({ guests: 1, channel: "delivery", guestName: "Phone order" }, manager);
    expect(order.tableId).toBeNull();
    expect(order.channel).toBe("delivery");
  });

  it("does not open new tickets or seat guests on a reconciled business day", () => {
    const date = businessDateNow();
    const table = getTables().find((entry) => entry.status === "available" && !entry.orderId)!;
    run("UPDATE business_days SET status = 'closed' WHERE business_date = ?", date);
    try {
      expect(() => createStaffOrder({ tableId: table.id, guests: 1 }, manager)).toThrow(/business day is closed/);
      expect(getTables().find((entry) => entry.id === table.id)?.status).toBe("available");
    } finally { run("UPDATE business_days SET status = 'open' WHERE business_date = ?", date); }
  });

  it("rolls back every line when one item in a batch is invalid", () => {
    const order = createStaffOrder({ guests: 1, channel: "takeout" }, manager);
    const item = getMenu().find((entry) => entry.isAvailable && !entry.groups.some((group) => group.isRequired))!;
    expect(() => addLines(order.id, [{ menuItemId: item.id }, { menuItemId: "missing-menu-item" }], manager)).toThrow(/Menu item not found/);
    expect(getOrder(order.id)!.items).toHaveLength(0);
    const updated = addLines(order.id, [{ menuItemId: item.id, quantity: 2 }, { menuItemId: item.id }], manager);
    expect(updated.items).toHaveLength(2);
    expect(updated.itemCount).toBe(3);
  });

  it("distinguishes approval, unsent additions, kitchen work and fully ready tickets", () => {
    const order = createStaffOrder({ guests: 1, channel: "takeout" }, manager);
    const item = getMenu().find((entry) => entry.isAvailable && !entry.groups.some((group) => group.isRequired))!;
    const draft = addLines(order.id, [{ menuItemId: item.id }], manager);
    expect(serviceStage(order)).toBe("draft");
    expect(serviceStage(draft)).toBe("draft");
    expect(serviceStage({ ...draft, approvalStatus: "pending_staff" })).toBe("approval");
    const sent: OrderSnapshot = { ...draft, activeItems: draft.activeItems.map((line) => ({ ...line, sentAt: "2026-11-25 12:00:00", kdsStatus: "PENDING" })) };
    expect(serviceStage(sent)).toBe("kitchen");
    const ready: OrderSnapshot = { ...sent, activeItems: sent.activeItems.map((line) => ({ ...line, kdsStatus: "READY" })) };
    expect(serviceStage(ready)).toBe("ready");
    expect(serviceStage({ ...ready, activeItems: [...ready.activeItems, draft.activeItems[0]] })).toBe("draft");
    expect(searchTickets([{ ...ready, guestName: "Sharma", status: "sent" }, { ...ready, status: "closed" }], "sharma")).toHaveLength(1);
  });

  it("rejects invalid tenders and mixed-payment overcharges without writing payments", () => {
    const order = createStaffOrder({ guests: 1, channel: "takeout" }, manager);
    const item = getMenu().find((entry) => entry.isAvailable && !entry.groups.some((group) => group.isRequired))!;
    const check = addLines(order.id, [{ menuItemId: item.id }], manager);
    expect(() => closeCheck(order.id, { tenders: [{ method: "cash", amount: Number.NaN }] }, manager)).toThrow(/whole paisa/);
    expect(() => closeCheck(order.id, { tenders: [{ method: "cash", amount: check.total, tip: -1 }] }, manager)).toThrow(/whole paisa/);
    expect(() => closeCheck(order.id, { tenders: [{ method: "unknown", amount: check.total }] }, manager)).toThrow(/Unknown payment method/);
    expect(() => closeCheck(order.id, { tenders: [{ method: "card", amount: check.total + 100 }, { method: "cash", amount: 100 }] }, manager)).toThrow(/cannot exceed/);
    expect(Number(scalar("SELECT COUNT(*) FROM payments WHERE order_id = ?", order.id))).toBe(0);
    expect(getOrder(order.id)?.status).toBe("open");
    const cardAmount = Math.floor(check.total / 2);
    const result = closeCheck(order.id, { tenders: [{ method: "card", amount: cardAmount }, { method: "cash", amount: check.total - cardAmount + 100 }] }, manager);
    expect(result.changeDue).toBe(100);
    expect(getOrder(order.id)?.status).toBe("closed");
  });

  it("requires an authorized manager and an audited reason for kitchen overrides", () => {
    const order = createStaffOrder({ guests: 1, channel: "takeout" }, manager);
    const item = getMenu().find((entry) => entry.isAvailable && !entry.groups.some((group) => group.isRequired))!;
    addLines(order.id, [{ menuItemId: item.id }], manager);
    const sent = sendToKitchen(order.id, manager);
    const tenders = [{ method: "cash", amount: sent.total }];
    const cashier: SessionUser = { ...manager, permissions: ["pos.checkout"] };
    expect(() => closeCheck(order.id, { tenders, force: true, note: "Guest needs to leave" }, cashier)).toThrow(/Only a shift manager/);
    expect(() => closeCheck(order.id, { tenders, force: true }, manager)).toThrow(/Enter a reason/);
    closeCheck(order.id, { tenders, force: true, note: "Guest needs to leave" }, manager);
    const audit = get<{ detail: string }>("SELECT detail FROM audit_log WHERE entity_id = ? AND action = 'pos.checkout'", order.id);
    expect(audit?.detail).toContain("manager override: Guest needs to leave");
  });

  it("does not advertise demo payment QR collection in production", async () => {
    const previous = process.env.RMS_ENV;
    process.env.RMS_ENV = "production";
    try { await expect(paymentQr("unused")).rejects.toThrow(/not configured/); }
    finally { if (previous === undefined) delete process.env.RMS_ENV; else process.env.RMS_ENV = previous; }
  });
});
