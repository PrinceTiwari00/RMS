import { all, get, run, tx } from "@/db/client";
import { can } from "@/domain/permissions";
import { nowStamp } from "@/domain/time";
import { audit } from "@/server/audit";
import { emitEvent } from "@/server/events";
import { requireOrder } from "@/server/orders";
import { badRequest, conflict, forbidden, notFound } from "@/server/router";
import type { ServiceBoard, ServiceDish, SessionUser } from "@/types";

/** Individual dishes can leave the pass while other courses are still cooking. */
export function serviceBoard(): ServiceBoard {
  const people = new Map(all<{ id: string; name: string }>("SELECT id,name FROM employees").map((person) => [person.id, person.name]));
  const orders = all<{ id: string }>("SELECT o.id FROM orders o WHERE o.status IN ('sent','closed') AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.is_void=0 AND i.kds_status='READY' AND i.sent_at IS NOT NULL AND i.served_at IS NULL) ORDER BY o.sent_at,o.created_at");
  const dishes: ServiceDish[] = [];
  for (const row of orders) {
    const order = requireOrder(row.id);
    for (const line of order.activeItems) {
      if (!line.sentAt || line.kdsStatus !== "READY" || line.servedAt) continue;
      dishes.push({ ...line, checkNumber: order.checkNumber, tableLabel: order.tableLabel, guestName: order.guestName, channel: order.channel, serverId: order.serverId, serverName: order.serverName, collectorName: line.pickedUpBy ? people.get(line.pickedUpBy) ?? "Staff member" : "" });
    }
  }
  return { dishes, now: nowStamp() };
}

/** Conditional updates prevent two servers from collecting the same plates. */
export function handoffDish(lineId: string, action: "collect" | "serve" | "return", actor: SessionUser) {
  if (!can(actor.permissions, "pos.serve")) throw forbidden("missing permission: pos.serve");
  const result = tx(() => {
    const line = get<{ id: string; order_id: string; name_snapshot: string; kds_status: string; is_void: number; sent_at: string | null; picked_up_at: string | null; picked_up_by: string | null; served_at: string | null }>("SELECT id,order_id,name_snapshot,kds_status,is_void,sent_at,picked_up_at,picked_up_by,served_at FROM order_items WHERE id=?", lineId);
    if (!line) throw notFound("Dish not found");
    const order = requireOrder(line.order_id);
    if (!['sent', 'closed'].includes(order.status) || line.is_void || !line.sent_at) throw badRequest("This item has not been confirmed for serving");
    if (line.kds_status !== "READY") throw badRequest("The cook must mark this dish ready before collection");
    const manager = can(actor.permissions, "reports.zreport") || can(actor.permissions, "admin.users");
    const stamp = nowStamp();
    if (action === "collect") {
      if (line.served_at) throw conflict("This dish has already been served");
      if (line.picked_up_at) {
        if (line.picked_up_by === actor.id) return { orderId: order.id, tableId: order.tableId };
        throw conflict("Another server has already collected this dish");
      }
      const changed = run("UPDATE order_items SET picked_up_at=?,picked_up_by=?,bumped_at=COALESCE(bumped_at,?) WHERE id=? AND picked_up_at IS NULL AND served_at IS NULL AND is_void=0", stamp, actor.id, stamp, lineId).changes;
      if (!changed) throw conflict("This dish was just collected; refresh the pickup list");
    } else {
      if (!line.picked_up_at) throw badRequest("Collect the dish from the pass before marking it served");
      if (line.picked_up_by !== actor.id && !manager) throw forbidden("Only the collecting server or a manager can update this handoff");
      if (action === "serve") {
        if (line.served_at) return { orderId: order.id, tableId: order.tableId };
        run("UPDATE order_items SET served_at=?,served_by=? WHERE id=? AND served_at IS NULL", stamp, actor.id, lineId);
      } else {
        if (line.served_at) throw conflict("A served dish cannot be returned to the pickup list");
        run("UPDATE order_items SET picked_up_at=NULL,picked_up_by=NULL,bumped_at=NULL WHERE id=? AND served_at IS NULL", lineId);
      }
    }
    audit(actor, `service.${action}`, "order_item", lineId, `${line.name_snapshot}; ticket #${order.checkNumber}; ${order.tableLabel}`);
    return { orderId: order.id, tableId: order.tableId };
  });
  emitEvent("order.updated", result);
  emitEvent("kds.updated", result);
  return result;
}
