import type { OrderSnapshot } from "@/types";

export type ServiceStage = "approval" | "draft" | "kitchen" | "ready" | "collected" | "served";

export const SERVICE_STAGES: Record<ServiceStage, string> = {
  approval: "Needs approval",
  draft: "Not sent",
  kitchen: "In kitchen",
  ready: "Ready for pickup",
  collected: "Being served",
  served: "Served",
};

/** A ready kitchen course must not hide unsent additions or an empty ticket. */
export function serviceStage(order: OrderSnapshot): ServiceStage {
  if (order.approvalStatus === "pending_staff") return "approval";
  if (!order.activeItems.length || order.activeItems.some((line) => !line.sentAt)) return "draft";
  if (order.activeItems.every((line) => line.servedAt)) return "served";
  if (order.activeItems.every((line) => line.servedAt || line.pickedUpAt)) return "collected";
  if (order.activeItems.every((line) => line.kdsStatus === "READY")) return "ready";
  return "kitchen";
}

export function isActiveOrder(order: OrderSnapshot): boolean {
  return order.status === "open" || order.status === "sent";
}

export function searchTickets(orders: OrderSnapshot[], search: string): OrderSnapshot[] {
  const query = search.trim().toLowerCase();
  return orders.filter((order) => isActiveOrder(order) && (!query ||
    [order.checkNumber, order.tableLabel, order.guestName, order.serverName, order.channel.replaceAll("_", " ")]
      .join(" ").toLowerCase().includes(query)));
}
