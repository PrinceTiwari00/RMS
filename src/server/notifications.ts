import { all, get, run, uuid } from "@/db/client";
import { nowStamp } from "@/domain/time";
import { NOTIFICATION_KINDS, notificationAction, type NotificationFeed, type NotificationKind, type StaffNotification } from "@/domain/notifications";
import { emitEvent } from "@/server/events";
import { badRequest, notFound } from "@/server/router";
import type { SessionUser, OrderSnapshot, OrderLine } from "@/types";

/** Call inside the business transaction: rollback removes the alert too. */
export function notifyStaff(input: { kind: NotificationKind; title: string; message: string; key?: string; orderId?: string | null; tableId?: string | null; station?: string | null }) {
  const id = uuid();
  const changed = run(`INSERT INTO staff_notifications (id,event_key,kind,title,message,order_id,table_id,station,created_at,created_ms)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event_key) DO NOTHING`, id, input.key ?? id, input.kind, input.title, input.message, input.orderId ?? null, input.tableId ?? null, input.station ?? null, nowStamp(), Date.now()).changes;
  if (changed) emitEvent("notification.created"); // Staff fetch a permission-filtered feed; guest streams never receive this event.
}

export function notifyKitchenOrder(order: OrderSnapshot, items: OrderLine[], batchKey: string) {
  const direct = items.filter(item => !item.requiresPreparation && !item.isVoid);
  if (direct.length) notifyStaff({ kind: "dish_ready", title: "Direct-serve items ready", message: `${order.tableLabel || order.guestName || "Takeaway"} · Check #${order.checkNumber ?? ""} · ${direct.map(item => `${item.quantity} × ${item.name}`).join(", ")}`, orderId: order.id, tableId: order.tableId, key: `direct:${order.id}:${batchKey}` });
  items = items.filter(item => item.requiresPreparation);
  for (const station of new Set(items.map(item => item.station))) {
    const quantity = items.filter(item => item.station === station && !item.isVoid).reduce((sum, item) => sum + item.quantity, 0);
    if (quantity) notifyStaff({ kind: "kitchen_order", title: "New kitchen ticket", message: `${order.tableLabel || "Takeaway"} · Check #${order.checkNumber ?? ""} · ${quantity} item(s) for ${station}`, orderId: order.id, tableId: order.tableId, station, key: `kitchen:${order.id}:${batchKey}:${station}` });
  }
}

interface NotificationRow {
  id: string; sequence: number; kind: NotificationKind; title: string; message: string;
  order_id: string | null; station: string | null; created_at: string; created_ms: number; is_read: number;
}
function scope(user: SessionUser) {
  const kinds = NOTIFICATION_KINDS.filter(kind => notificationAction(kind, user.permissions));
  return { kinds, sql: `n.created_ms >= ? AND n.kind IN (${kinds.map(() => "?").join(",") || "NULL"})`, cutoff: Date.now() - 7 * 86400000 };
}
export function notificationFeed(user: SessionUser): NotificationFeed {
  const { kinds, sql, cutoff } = scope(user);
  const rows = all<NotificationRow>(`SELECT n.*, CASE WHEN r.notification_id IS NOT NULL THEN 1 ELSE 0 END AS is_read FROM staff_notifications n
    LEFT JOIN staff_notification_reads r ON r.notification_id=n.id AND r.employee_id=? WHERE ${sql} ORDER BY n.sequence DESC LIMIT 50`, user.id, cutoff, ...kinds);
  const notifications: StaffNotification[] = rows.map(row => ({ id: row.id, sequence: row.sequence, kind: row.kind, title: row.title, message: row.message, createdAt: row.created_at, createdMs: row.created_ms, read: Boolean(row.is_read), ...notificationAction(row.kind, user.permissions, row.order_id, row.station)! }));
  const unreadCount = Number(get<{ count: number }>(`SELECT COUNT(*) AS count FROM staff_notifications n WHERE ${sql}
    AND NOT EXISTS (SELECT 1 FROM staff_notification_reads r WHERE r.notification_id=n.id AND r.employee_id=?)`, cutoff, ...kinds, user.id)?.count ?? 0);
  return { notifications, unreadCount, latestSequence: notifications[0]?.sequence ?? 0 };
}

export function readNotification(id: string, user: SessionUser) {
  const row = get<{ kind: NotificationKind }>("SELECT kind FROM staff_notifications WHERE id=?", id);
  if (!row || !notificationAction(row.kind, user.permissions)) throw notFound("Notification not found");
  run("INSERT INTO staff_notification_reads (notification_id,employee_id,read_at) VALUES (?,?,?) ON CONFLICT DO NOTHING", id, user.id, nowStamp());
}
export function readNotificationsThrough(sequence: number, user: SessionUser) {
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw badRequest("Invalid notification cursor");
  const { kinds, sql, cutoff } = scope(user);
  run(`INSERT INTO staff_notification_reads (notification_id,employee_id,read_at)
    SELECT n.id,?,? FROM staff_notifications n WHERE ${sql} AND n.sequence<=? ON CONFLICT DO NOTHING`, user.id, nowStamp(), cutoff, ...kinds, sequence);
}
