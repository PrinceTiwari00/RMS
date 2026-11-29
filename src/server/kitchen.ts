/** Shared kitchen counters used by bootstrap and management reports. */
import { all, get } from "@/db/client";
import { getStations } from "@/server/settings";
import { getOrder } from "@/server/orders";
import { DEFAULT_STATIONS } from "@/domain/kds";
import { elapsedMinutes } from "@/domain/time";
import type { KdsMetrics, OrderSnapshot } from "@/types";

function liveSentOrders(): OrderSnapshot[] {
  return all<{ id: string }>("SELECT id FROM orders o WHERE status = 'sent' AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.requires_preparation=1 AND i.is_void=0 AND i.sent_at IS NOT NULL AND i.served_at IS NULL) ORDER BY sent_at, created_at")
    .map((row) => getOrder(row.id))
    .filter((order): order is OrderSnapshot => order !== null);
}

function isBumped(orderId: string): boolean {
  const counts = get<{ total: number; pending: number }>("SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN bumped_at IS NULL THEN 1 ELSE 0 END),0) AS pending FROM order_items WHERE order_id=? AND is_void=0 AND sent_at IS NOT NULL AND served_at IS NULL", orderId);
  return Boolean(counts?.total && !counts.pending);
}

export function metrics(): KdsMetrics {
  const orders = liveSentOrders();
  const stations = getStations().length ? getStations() : DEFAULT_STATIONS.map((station) => ({ ...station }));
  const byStation = stations.map((station) => {
    let pending = 0;
    let hold = 0;
    let ready = 0;
    let oldestMinutes = 0;
    for (const order of orders) {
      for (const line of order.activeItems) {
        if (!line.requiresPreparation || !line.sentAt || line.bumpedAt || line.pickedUpAt || line.servedAt) continue;
        if (line.station !== station.id) continue;
        if (line.kdsStatus === "HOLD") hold += 1;
        else if (line.kdsStatus === "READY") ready += 1;
        else {
          pending += 1;
          oldestMinutes = Math.max(oldestMinutes, line.minutesElapsed);
        }
      }
    }
    return { station, pending, hold, ready, oldestMinutes };
  });

  const ticketMinutes = orders.map((order) => (order.sentAt ? elapsedMinutes(order.sentAt) : 0));
  return {
    byStation,
    activeTickets: orders.filter((order) => order.activeItems.some((line) => line.requiresPreparation && line.sentAt && !line.bumpedAt && !line.servedAt)).length,
    lateTickets: orders.filter((order) => order.activeItems.some((line) => line.requiresPreparation && !line.servedAt && !line.bumpedAt && line.urgency === "late")).length,
    readyToBump: orders.filter((order) => order.canBump && !isBumped(order.id)).length,
    averageTicketMinutes: ticketMinutes.length ? Math.round(ticketMinutes.reduce((a, b) => a + b, 0) / ticketMinutes.length) : 0,
  };
}
