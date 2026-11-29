import { get } from "@/db/client";
import { publicRoute, forbidden, type Handler } from "@/server/router";
import { authorizeVisit } from "@/server/table-visits";
import { getSettings } from "@/server/settings";

/** Every guest data/action route uses the private approved visit, not the QR. */
export function approvedGuestRoute(method: string, pattern: string, handler: Handler) {
  publicRoute(method, pattern, (context) => {
    const suffix = context.params.token ? pattern.split(":token")[1] : "";
    const paymentReplay = suffix === "/pay" && typeof context.body.requestId === "string" && get("SELECT request_id FROM order_requests WHERE scope=? AND request_id=?", `guest-payment:${context.params.token}:${String(context.body.orderId ?? "")}`, context.body.requestId);
    const allowCompleted = Boolean(paymentReplay) || (method === "GET" && ["", "/status"].includes(suffix)) || ["/receipt-email", "/review"].includes(suffix);
    const visit = authorizeVisit(context.params.token, context.guestCredential, allowCompleted);
    if (method !== "GET" && !allowCompleted && !getSettings().qrOrderingEnabled) throw forbidden("QR ordering is paused. Please speak to staff.");
    const suppliedOrder = context.body.orderId || context.query.get("order");
    const order = suppliedOrder
      ? get<{ id: string; session_id: string; table_id: string }>("SELECT id,session_id,table_id FROM orders WHERE id=?", String(suppliedOrder))
      : get<{ id: string; session_id: string; table_id: string }>("SELECT id,session_id,table_id FROM orders WHERE session_id=? AND table_id=? ORDER BY CASE WHEN status IN ('open','sent') THEN 0 ELSE 1 END,created_at DESC LIMIT 1", visit.sessionId, visit.tableId);
    if (suppliedOrder && (!order || order.session_id !== visit.sessionId || order.table_id !== visit.tableId)) throw forbidden("That ticket belongs to a different table visit");
    if (!visit.active && !order) throw forbidden("Your table visit has ended");
    const query = new URLSearchParams(context.query);
    if (order) query.set("order", order.id);
    const body: Record<string, unknown> = { ...context.body, guestId: visit.guestId, guestName: visit.guestName };
    if (order) body.orderId = order.id;
    // Rejoining from the name dialog cannot create or impersonate another guest.
    if (suffix === "/join") body.name = visit.guestName;
    if (suffix.startsWith("/quiz")) {
      const matchId = body.matchId || query.get("matchId");
      if (matchId && !get("SELECT id FROM quiz_matches WHERE id=? AND (session_id=? OR (opponent_table_id=? AND status IN ('waiting','active')))", String(matchId), visit.sessionId, visit.tableId)) throw forbidden("This quiz belongs to a different visit");
      const participantId = body.participantId || query.get("participantId");
      if (participantId && !get("SELECT id FROM quiz_participants WHERE id=? AND guest_id=? AND table_id=?", String(participantId), visit.guestId, visit.tableId)) throw forbidden("This quiz participant belongs to another guest");
    }
    if (suffix === "/loyalty/redeem" && !get("SELECT id FROM table_guests WHERE id=? AND loyalty_account_id=?", visit.guestId, body.accountId)) throw forbidden("This loyalty account is not linked to your guest profile");
    return handler({ ...context, body, query });
  });
}
