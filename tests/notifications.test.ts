import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db, resetConnection, scalar, tx, withTenant, migrate } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { notifyStaff, notificationFeed, readNotification, readNotificationsThrough } from "@/server/notifications";
import { freshNotifications, notificationAction } from "@/domain/notifications";
import { getStaff } from "@/server/staff";
import { loadUser } from "@/server/identity";
import { createServiceRequest } from "@/server/engagement";
import { getTables } from "@/server/floor";
import { resolveToken, submitGuestOrder } from "@/server/customer";
import { requestVisit } from "@/server/table-visits";
import { addLine, createStaffOrder, getOrder, sendToKitchen, approveOrder } from "@/server/orders";
import { getMenu } from "@/server/menu";
import { markReady } from "./kitchen-actions";
import { closeCheck } from "@/server/checkout";
import { subscribeTenantEvents } from "@/server/events";
import { shiftDate, today } from "@/domain/time";
import type { SessionUser } from "@/types";

process.env.RMS_DB_PATH = ":memory:";
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-notifications-"));
let manager: SessionUser, server: SessionUser, cook: SessionUser, cashier: SessionUser;
beforeAll(() => {
  seedIfEmpty();
  const user = (role: string) => loadUser(getStaff().find(member => member.role === role)!.id)!;
  manager = user("manager"); server = user("server"); cook = user("cook"); cashier = user("cashier");
});
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });
const count = () => Number(scalar("SELECT COUNT(*) FROM staff_notifications"));
function visit() {
  const table = getTables().find(table => table.status === "available" && !table.orderId)!;
  const token = resolveToken(table.label)!.token;
  return { table, token };
}

describe("durable role-filtered notifications", () => {
  it("records QR visit requests once without seating a party or creating a reservation", () => {
    const { table, token } = visit();
    const before = count();
    const pending = requestVisit(token, { name: "Waiting guest", partySize: 1 }, null, "notification-test");
    requestVisit(token, { name: "Waiting guest", partySize: 1 }, pending.credential, "notification-test");
    expect(count()).toBe(before + 1);
    expect(getTables().find(row => row.id === table.id)!.status).toBe("available");
    expect(notificationFeed(manager).notifications.some(row => row.kind === "reservation")).toBe(false);
    expect(notificationFeed(manager).notifications.some(row => row.kind === "visit_request")).toBe(true);
    expect(notificationFeed(cook).notifications.some(row => row.kind === "reservation" || row.kind === "visit_request")).toBe(false);
  });

  it("does not expose irrelevant alerts or allow another role to mark them read", () => {
    notifyStaff({ kind: "payment", title: "Payment test", message: "A ticket settled", orderId: "test-ticket", key: "payment-filter-test" });
    const payment = notificationFeed(cashier).notifications.find(row => row.title === "Payment test")!;
    expect(payment.href).toBe("/checkout/test-ticket");
    expect(notificationFeed(cook).notifications.some(row => row.id === payment.id)).toBe(false);
    expect(() => readNotification(payment.id, cook)).toThrow(/not found/);
    expect(notificationAction("reservation", [])).toBeNull();
    expect(notificationFeed({ ...cook, permissions: [] }).notifications).toEqual([]);
  });

  it("keeps read status per employee and only marks alerts through the displayed cursor", () => {
    notifyStaff({ kind: "service_request", title: "First request", message: "T1 needs water" });
    const first = notificationFeed(manager);
    const request = first.notifications.find(row => row.title === "First request")!;
    readNotification(request.id, manager);
    readNotification(request.id, manager);
    expect(notificationFeed(manager).notifications.find(row => row.id === request.id)!.read).toBe(true);
    expect(notificationFeed(server).notifications.find(row => row.id === request.id)!.read).toBe(false);
    notifyStaff({ kind: "service_request", title: "Arrived after opening", message: "T2 needs help" });
    readNotificationsThrough(first.latestSequence, manager);
    expect(notificationFeed(manager).unreadCount).toBe(1);
    expect(notificationFeed(manager).notifications.find(row => row.title === "Arrived after opening")!.read).toBe(false);
    expect(() => readNotificationsThrough(-1, manager)).toThrow(/cursor/);
    expect(() => readNotificationsThrough(1.5, manager)).toThrow(/cursor/);
  });

  it("deduplicates business events and rolls the alert back with its operation", () => {
    const before = count();
    notifyStaff({ kind: "service_request", title: "Unique request", message: "T1", key: "unique-event" });
    notifyStaff({ kind: "service_request", title: "Unique request", message: "T1", key: "unique-event" });
    expect(count()).toBe(before + 1);
    expect(() => tx(() => { notifyStaff({ kind: "guest_order", title: "Rolled back", message: "No sale" }); throw new Error("business failure"); })).toThrow(/business failure/);
    expect(count()).toBe(before + 1);
  });

  it("does not replay the initial inbox or seen alerts on reconnect", () => {
    const rows = notificationFeed(manager).notifications;
    const latest = rows[0].sequence;
    expect(freshNotifications(rows, null)).toEqual([]);
    expect(freshNotifications(rows, latest)).toEqual([]);
    notifyStaff({ kind: "service_request", title: "Live request", message: "T3" });
    const arrivals = freshNotifications(notificationFeed(manager).notifications, latest);
    expect(arrivals.map(row => row.title)).toEqual(["Live request"]);
    readNotification(arrivals[0].id, manager);
    expect(freshNotifications(notificationFeed(manager).notifications, latest)).toEqual([]);
  });

  it("isolates restaurant databases and notification wake-up events", () => {
    const other = { tenantId: "notification-other", dbPath: path.join(directory, "other.db") };
    const seen: string[] = [];
    const unsubscribe = subscribeTenantEvents("notification-other", event => seen.push(event.type));
    try {
      notifyStaff({ kind: "service_request", title: "Default tenant", message: "No cross-tenant event" });
      expect(seen).toEqual([]);
      withTenant(other, () => {
        migrate();
        expect(notificationFeed(manager).notifications).toEqual([]);
        notifyStaff({ kind: "service_request", title: "Other tenant event", message: "Scoped wake-up" });
        expect(notificationFeed(manager).notifications.map(row => row.title)).toEqual(["Other tenant event"]);
      });
      expect(seen).toEqual(["notification.created"]);
    } finally { unsubscribe(); }
    expect(notificationFeed(manager).notifications.some(row => row.title === "Other tenant event")).toBe(false);
  });
});

describe("notifications follow restaurant operations", () => {
  it("records one waiter alert for the actual request", () => {
    const { table } = visit();
    const before = count();
    const help = createServiceRequest({ tableId: table.id, requestType: "water" });
    expect(count()).toBe(before + 1);
    expect(notificationFeed(server).notifications.some(row => row.title === "Water requested" && row.message.includes(table.label))).toBe(true);
    expect(help.status).toBe("open");
  });

  it("notifies front of house at guest submission and the kitchen after approval", () => {
    const { table, token } = visit();
    const item = getMenu().find(row => row.requiresPreparation && row.isAvailable && !row.groups.some(group => group.isRequired))!;
    const before = count();
    const submitted = submitGuestOrder(token, [{ menuItemId: item.id, quantity: 2 }]);
    expect(count()).toBe(before + 1);
    const guestAlert = notificationFeed(manager).notifications.find(row => row.kind === "guest_order" && row.href.includes(submitted.order.id))!;
    expect(guestAlert.message).toContain(table.label);
    expect(notificationFeed(cook).notifications.some(row => row.id === guestAlert.id)).toBe(false);
    approveOrder(submitted.order.id, manager);
    expect(notificationFeed(cook).notifications.some(row => row.kind === "kitchen_order" && row.message.includes(String(submitted.order.checkNumber)))).toBe(true);
    const beforeReady = count();
    markReady(submitted.order.items[0].id, manager);
    markReady(submitted.order.items[0].id, manager);
    expect(count()).toBe(beforeReady + 1);
    expect(notificationFeed(server).notifications.some(row => row.kind === "dish_ready" && row.message.includes(item.name))).toBe(true);
    const ready = getOrder(submitted.order.id)!;
    closeCheck(ready.id, { tenders: [{ method: "cash", amount: ready.total }] }, manager);
    expect(notificationFeed(cashier).notifications.some(row => row.kind === "payment" && row.href.includes(ready.id))).toBe(true);
  });

  it("does not leave a popup for a failed guest order", () => {
    const { token } = visit();
    const item = getMenu().find(row => row.isAvailable && !row.groups.some(group => group.isRequired))!;
    const before = count();
    expect(() => submitGuestOrder(token, [{ menuItemId: item.id }, { menuItemId: "missing" }])).toThrow();
    expect(count()).toBe(before);
  });

  it("rolls back kitchen state if its durable alert cannot be saved", () => {
    const item = getMenu().find(row => row.isAvailable && row.course === "drink" && !row.groups.some(group => group.isRequired))!;
    const order = addLine(createStaffOrder({ guests: 1, channel: "takeout" }, manager).id, { menuItemId: item.id }, manager);
    db().exec("CREATE TEMP TRIGGER fail_notification BEFORE INSERT ON staff_notifications BEGIN SELECT RAISE(ABORT,'notification failed'); END");
    try { expect(() => sendToKitchen(order.id, manager)).toThrow(/notification failed/); }
    finally { db().exec("DROP TRIGGER fail_notification"); }
    expect(getOrder(order.id)!.status).toBe("open");
    expect(getOrder(order.id)!.items[0].sentAt).toBeNull();
  });
});
