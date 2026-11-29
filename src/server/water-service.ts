import { get, run, tx } from "@/db/client";
import { can } from "@/domain/permissions";
import { nowStamp } from "@/domain/time";
import { audit } from "@/server/audit";
import { getServiceRequest } from "@/server/engagement";
import { emitEvent } from "@/server/events";
import { addLine, createStaffOrder, requireOrder } from "@/server/orders";
import { deductSellableStock } from "@/server/sellable-stock";
import { badRequest, conflict, forbidden, notFound } from "@/server/router";
import type { SessionUser } from "@/types";

/** Delivery is explicit: a service request never silently becomes a charge. */
export function fulfillWaterRequest(id: string, input: { kind: string; quantity: number; menuItemId?: string }, actor: SessionUser) {
  if (!can(actor.permissions, "pos.serve")) throw forbidden("missing permission: pos.serve");
  if (!["complimentary", "menu_item"].includes(input.kind)) throw badRequest("Choose complimentary water or a priced menu item");
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 100) throw badRequest("Enter a whole quantity from 1 to 100");
  const result = tx(() => {
    const request = getServiceRequest(id);
    if (!request) throw notFound("Service request not found");
    if (request.requestType !== "water") throw badRequest("This action is for water requests only");
    if (request.fulfilledAt) {
      const item = request.orderItemId ? get<{ menu_item_id: string }>("SELECT menu_item_id FROM order_items WHERE id=?", request.orderItemId) : null;
      if (request.fulfillmentKind !== input.kind || request.fulfilledQuantity !== input.quantity || (input.kind === "menu_item" && item?.menu_item_id !== input.menuItemId)) throw conflict("This request has already been fulfilled with a different selection");
      return request;
    }
    if (request.status === "resolved") throw conflict("This request is already closed; no charge was added");
    const table = get<{ status: string; guests: number }>("SELECT status,guests FROM tables WHERE id=?", request.tableId);
    if (!table || table.status === "dirty") throw conflict("This table visit has ended");
    if (request.sessionId && !get("SELECT id FROM table_sessions WHERE id=? AND table_id=? AND status='active'", request.sessionId, request.tableId)) throw conflict("This guest session has ended");
    let orderItemId: string | null = null;
    if (input.kind === "menu_item") {
      if (!can(actor.permissions, "pos.open")) throw forbidden("Adding a charge requires pos.open permission");
      const item = get<{ course: string; is_available: number }>("SELECT course,is_available FROM menu_items WHERE id=?", input.menuItemId ?? "");
      if (!item || item.course !== "drink" || !item.is_available) throw badRequest("Select an available drink from the menu");
      const active = get<{ id: string; session_id: string | null }>("SELECT id,session_id FROM orders WHERE table_id=? AND status IN ('open','sent') ORDER BY created_at DESC LIMIT 1", request.tableId);
      if (active?.session_id && request.sessionId && active.session_id !== request.sessionId) throw conflict("The active ticket belongs to a different table visit");
      const order = active ? requireOrder(active.id) : createStaffOrder({ tableId: request.tableId, guests: Math.max(1, table.guests), channel: "dine_in", serverId: request.assignedWaiterId ?? actor.id, guestName: request.guestName, sessionId: request.sessionId }, actor);
      const before = new Set(order.items.map((line) => line.id));
      const updated = addLine(order.id, { menuItemId: input.menuItemId!, quantity: input.quantity, note: "Water delivered by staff" }, actor);
      orderItemId = updated.items.find((line) => !before.has(line.id))!.id;
      deductSellableStock(order.id, actor, [orderItemId]);
      const stamp = nowStamp();
      run("UPDATE order_items SET kds_status='READY',sent_at=COALESCE(sent_at,?),ready_at=?,bumped_at=?,picked_up_at=?,picked_up_by=?,served_at=?,served_by=? WHERE id=?", stamp, stamp, stamp, stamp, actor.id, stamp, actor.id, orderItemId);
    }
    const stamp = nowStamp();
    run("UPDATE service_requests SET status='resolved',resolved_at=?,resolved_by=?,fulfillment_kind=?,fulfilled_at=?,fulfilled_quantity=?,order_item_id=? WHERE id=?", stamp, actor.id, input.kind, stamp, input.quantity, orderItemId, id);
    audit(actor, "service.water.fulfill", "service_request", id, `${request.tableLabel}; ${input.quantity} water portion(s); ${input.kind === "menu_item" ? "added to ticket and served" : "complimentary, no charge"}`);
    return getServiceRequest(id)!;
  });
  emitEvent("service_request.updated", { tableId: result.tableId, sessionId: result.sessionId });
  emitEvent("order.updated", { tableId: result.tableId, sessionId: result.sessionId });
  emitEvent("floor.updated", { tableId: result.tableId });
  return result;
}
