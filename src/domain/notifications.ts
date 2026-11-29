import { can, type Permission } from "@/domain/permissions";

export const NOTIFICATION_KINDS = ["reservation", "visit_request", "guest_order", "kitchen_order", "dish_ready", "service_request", "payment"] as const;
export type NotificationKind = typeof NOTIFICATION_KINDS[number];

export interface StaffNotification {
  id: string;
  sequence: number;
  kind: NotificationKind;
  title: string;
  message: string;
  createdAt: string;
  createdMs: number;
  read: boolean;
  href: string;
  actionLabel: string;
}
export interface NotificationFeed {
  notifications: StaffNotification[];
  unreadCount: number;
  latestSequence: number;
}

/** The API and links use the employee's effective permissions, including plan limits. */
export function notificationAction(kind: NotificationKind, permissions: Permission[], orderId?: string | null, station?: string | null): { href: string; actionLabel: string } | null {
  const has = (permission: Permission) => can(permissions, permission);
  switch (kind) {
    case "reservation": return null; // Archived booking alerts have no active destination.
    case "visit_request": return has("host.seat") ? { href: "/floor", actionLabel: "Review request" } : null;
    case "guest_order": return has("pos.send") && has("pos.open") ? { href: `/pos?order=${encodeURIComponent(orderId ?? "")}`, actionLabel: "View ticket" } : null;
    case "kitchen_order": return has("kds.view") ? { href: "/kitchen", actionLabel: "Open kitchen" } : null;
    case "dish_ready": return has("pos.serve") ? { href: "/service", actionLabel: "Collect food" } : null;
    case "service_request": return has("host.seat") ? { href: "/floor", actionLabel: "View request" } : has("pos.serve") ? { href: "/overview", actionLabel: "View request" } : null;
    case "payment": return has("pos.checkout") ? { href: `/checkout/${encodeURIComponent(orderId ?? "")}`, actionLabel: "View receipt" } : has("reports.zreport") ? { href: "/overview", actionLabel: "View service" } : null;
  }
}

/** A sequence cursor prevents old alerts replaying after navigation or reconnect. */
export function freshNotifications(items: StaffNotification[], after: number | null): StaffNotification[] {
  return after === null ? [] : items.filter(item => item.sequence > after && !item.read).sort((a, b) => a.sequence - b.sequence);
}
