import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { all, db, get, resetConnection, scalar } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { approveOrder, getOrder, createStaffOrder } from "@/server/orders";
import { closeCheck } from "@/server/checkout";
import { guestCallWaiter, guestJoinSession, guestView, guestVisitState, payGuestOrder, resolveToken, submitGuestOrder } from "@/server/customer";
import { getActiveSession } from "@/server/engagement";
import { cleanTable, getTables } from "@/server/floor";
import { getMenu } from "@/server/menu";
import { markReady } from "./kitchen-actions";
import { signInWithPin } from "@/server/staff";
import { subscribeTenantEvents } from "@/server/events";
import type { SessionUser } from "@/types";

process.env.RMS_DB_PATH = ":memory:";
let manager: SessionUser;
let itemId: string;
beforeAll(() => {
  seedIfEmpty();
  manager = signInWithPin("1357", false).user;
  itemId = getMenu().find((item) => item.isAvailable && item.course === "drink" && !item.groups.some((group) => group.isRequired))!.id;
});
afterAll(() => resetConnection());

function visit() {
  const table = getTables().find((entry) => entry.status === "available" && !entry.orderId)!;
  const token = resolveToken(table.label.toLowerCase())!.token;
  const guest = guestJoinSession(token, { name: "Guest for settlement test" });
  const submitted = submitGuestOrder(token, [{ menuItemId: itemId }], { guestId: guest.guest.id, guestName: guest.guest.name });
  const order = approveOrder(submitted.order.id, manager);
  for (const line of order.activeItems) markReady(line.id, manager);
  return { table, token, guest, order: getOrder(order.id)! };
}

describe("closing the table page after counter payment", () => {
  it("closes the guest session and waiter requests and broadcasts the payment", async () => {
    const { table, token, guest, order } = visit();
    guestCallWaiter(token, { guestId: guest.guest.id, requestType: "water" });
    const events: string[] = [];
    const unsubscribe = subscribeTenantEvents("default", (event) => { if (event.orderId === order.id) events.push(event.type); });
    try { closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager); }
    finally { unsubscribe(); }
    expect(events).toContain("payment.updated");
    expect(events).toContain("order.updated");
    expect(getActiveSession(table.id)).toBeNull();
    expect(get<{ status: string }>("SELECT status FROM table_sessions WHERE id=?", guest.session.id)?.status).toBe("closed");
    expect(Number(scalar("SELECT COUNT(*) FROM service_requests WHERE table_id=? AND status!='resolved'", table.id))).toBe(0);
    const view = await guestView(token);
    expect(view.order?.status).toBe("closed");
    expect(view.orderingAllowed).toBe(false);
    expect(view.closedReason).toBe("paid");
    expect(view.remainingDue).toBe(0);
    expect(view.session).toBeNull();
    await guestView(token);
    expect(getActiveSession(table.id)).toBeNull();
    expect(() => submitGuestOrder(token, [{ menuItemId: itemId }], { orderId: order.id, guestId: guest.guest.id })).toThrow(/paid/);
    expect(() => guestJoinSession(token, { name: "Accidental rejoin" })).toThrow(/paid/);
    expect(() => guestCallWaiter(token, { requestType: "water" })).toThrow(/paid/);
  });

  it("keeps the old page bound to its paid bill while a new party uses the table", async () => {
    const { table, token, guest, order } = visit();
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager);
    cleanTable(table.id, manager);
    const fresh = await guestView(token);
    expect(fresh.orderingAllowed).toBe(true);
    expect(fresh.order).toBeNull();
    expect(fresh.session?.id).not.toBe(guest.session.id);
    expect(() => submitGuestOrder(token, [{ menuItemId: itemId }], { guestId: guest.guest.id })).toThrow(/previous table visit/);
    const nextGuest = guestJoinSession(token, { name: "Next party" });
    const next = submitGuestOrder(token, [{ menuItemId: itemId }], { guestId: nextGuest.guest.id });
    const oldPage = guestVisitState(token, order.id);
    expect(oldPage.orderingAllowed).toBe(false);
    expect(oldPage.order?.id).toBe(order.id);
    expect(oldPage.session).toBeNull();
    expect(guestVisitState(token).order?.id).toBe(next.order.id);
    expect(() => submitGuestOrder(token, [{ menuItemId: itemId }], { orderId: order.id })).toThrow(/paid/);
    const oldView = await guestView(token, "", order.id);
    expect(oldView.activeRequests).toHaveLength(0);
    const different = getTables().find((entry) => entry.id !== table.id && entry.status === "available")!;
    expect(() => guestVisitState(resolveToken(different.label.toLowerCase())!.token, order.id)).toThrow(/does not belong/);
  });

  it("does not close a visit for a partial payment but closes a full QR payment", () => {
    const ticket = visit();
    const half = Math.floor(ticket.order.total / 2);
    const partial = payGuestOrder(ticket.token, ticket.order.id, { method: "wallet", amount: half, guestId: ticket.guest.guest.id });
    expect(partial.paidInFull).toBe(false);
    expect(guestVisitState(ticket.token, ticket.order.id).orderingAllowed).toBe(true);
    expect(getActiveSession(ticket.table.id)?.id).toBe(ticket.guest.session.id);
    const full = visit();
    const result = payGuestOrder(full.token, full.order.id, { method: "wallet", guestId: full.guest.guest.id });
    expect(result.paidInFull).toBe(true);
    expect(getActiveSession(full.table.id)).toBeNull();
    expect(guestVisitState(full.token, full.order.id).orderingAllowed).toBe(false);
  });

  it("does not end the table session until all of its checks are settled", () => {
    const { table, token, guest, order } = visit();
    // Separate checks may exist on a shared table (the staff create endpoint
    // prevents accidental duplicates, while the underlying service supports it).
    const { id: otherId } = createStaffOrder({ guests: 1, channel: "takeout" }, manager);
    db().prepare("UPDATE orders SET table_id=? WHERE id=?").run(table.id, otherId);
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager);
    expect(getActiveSession(table.id)?.id).toBe(guest.session.id);
    expect(guestVisitState(token).order?.id).toBe(otherId);
  });

  it("keeps the session open and emits no paid event when checkout rolls back", () => {
    const { table, guest, order } = visit();
    const events: string[] = [];
    const unsubscribe = subscribeTenantEvents("default", (event) => { if (event.orderId === order.id) events.push(event.type); });
    db().exec("CREATE TEMP TRIGGER fail_settlement BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT,'failed payment'); END");
    try { expect(() => closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager)).toThrow(/failed payment/); }
    finally { db().exec("DROP TRIGGER fail_settlement"); unsubscribe(); }
    expect(events).not.toContain("payment.updated");
    expect(getActiveSession(table.id)?.id).toBe(guest.session.id);
    expect(getOrder(order.id)?.status).toBe("sent");
    expect(all("PRAGMA foreign_key_check")).toHaveLength(0);
  });
});
