import { notifyStaff } from "@/server/notifications";
import { createHash, randomBytes } from "node:crypto";
import { all, currentTenantScope, get, run, tx, uuid } from "@/db/client";
import { can } from "@/domain/permissions";
import { nowStamp } from "@/domain/time";
import { requireToken } from "@/server/customer";
import { ensureActiveSession, getActiveSession } from "@/server/engagement";
import { getSettings } from "@/server/settings";
import { audit } from "@/server/audit";
import { emitEvent } from "@/server/events";
import { badRequest, conflict, forbidden, notFound, tooManyRequests } from "@/server/errors";
import type { GuestVisitAccess, SessionUser, TableVisitRequest } from "@/types";

const PENDING_LIFETIME = 15 * 60 * 1000;
const VISIT_LIFETIME = 12 * 60 * 60 * 1000;
interface RequestRow {
  id: string; table_id: string; session_id: string | null; guest_id: string | null;
  credential_hash: string; kind: "start" | "join"; guest_name: string; party_size: number;
  status: "pending" | "approved" | "declined" | "expired"; note: string;
  created_at: string; expires_at: number;
}
function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
function tableFor(token: string) {
  const resolved = requireToken(token);
  const table = resolved.tableId ? get<{ id: string; label: string; capacity: number; status: string }>("SELECT id,label,capacity,status FROM tables WHERE id=?", resolved.tableId) : null;
  if (!table) throw badRequest("This QR code is not assigned to a table");
  return { resolved, table };
}
export function visitCookieName(token: string): string {
  const { table } = tableFor(token);
  return `rms_visit_${hash(`${currentTenantScope()?.tenantId ?? "default"}:${table.id}`).slice(0, 20)}`;
}
function requestFor(tableId: string, credential?: string | null) {
  if (!credential || !/^[a-f0-9]{64}$/.test(credential)) return null;
  return get<RequestRow>("SELECT * FROM table_visit_requests WHERE table_id=? AND credential_hash=?", tableId, hash(credential)) ?? null;
}
export function visitAccess(token: string, credential?: string | null): GuestVisitAccess {
  const { table } = tableFor(token);
  const row = requestFor(table.id, credential);
  let status: GuestVisitAccess["status"] = row?.status ?? "none";
  if (row && row.expires_at <= Date.now()) status = "expired";
  if (row?.status === "pending" && row.session_id && get<{ status: string }>("SELECT status FROM table_sessions WHERE id=?", row.session_id)?.status !== "active") status = "expired";
  if (row?.status === "approved" && status !== "expired") {
    const session = row.session_id ? get<{ status: string }>("SELECT status FROM table_sessions WHERE id=?", row.session_id) : null;
    if (!session || session.status !== "active" || ["dirty", "available"].includes(table.status)) status = "completed";
  }
  const canRequest = getSettings().qrOrderingEnabled && !["dirty", "billed"].includes(table.status);
  return {
    restaurantName: getSettings().restaurantName, tableLabel: table.label, capacity: table.capacity,
    canRequest, kind: table.status === "available" ? "start" : "join", status,
    guestName: row?.guest_name ?? "", note: row?.note ?? "",
    hasOrder: Boolean(row?.status === "approved" && row.session_id && get("SELECT id FROM orders WHERE session_id=? AND table_id=? LIMIT 1", row.session_id, table.id)),
  };
}

/** A scan is read-only. A request reserves nothing until a staff member approves. */
export function requestVisit(token: string, input: { name: string; partySize: number }, credential: string | null, ip: string) {
  return tx(() => {
    const { resolved, table } = tableFor(token);
    const access = visitAccess(token, credential);
    if (!access.canRequest) throw badRequest("This table is not ready for a new visit. Please ask staff.");
    const old = requestFor(table.id, credential);
    if (access.status === "pending" || access.status === "approved") return { credential: credential!, access };
    const name = String(input.name ?? "").trim();
    if (!name || name.length > 40) throw badRequest("Enter your name (up to 40 characters)");
    const size = access.kind === "join" ? 1 : Number(input.partySize);
    if (!Number.isInteger(size) || size < 1 || size > table.capacity) throw badRequest(`Enter a party size between 1 and ${table.capacity}`);
    const sourceHash = hash(ip);
    const recentCutoff = new Date(Date.now() - 15 * 60_000).toISOString().replace("T", " ").slice(0, 19);
    const recent = get<{ count: number }>("SELECT COUNT(*) AS count FROM table_visit_requests WHERE table_id=? AND source_hash=? AND created_at>=?", table.id, sourceHash, recentCutoff)?.count ?? 0;
    if (recent >= 8) throw tooManyRequests("Too many visit requests. Please ask a staff member for help.");
    const session = access.kind === "join" ? ensureActiveSession(table.id, resolved.token) : null;
    if (old?.status === "pending") run("UPDATE table_visit_requests SET status='expired' WHERE id=?", old.id);
    const secret = randomBytes(32).toString("hex");
    run(`INSERT INTO table_visit_requests (id,table_id,session_id,credential_hash,source_hash,kind,guest_name,party_size,expires_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, uuid(), table.id, session?.id ?? null, hash(secret), sourceHash, access.kind, name, size, Date.now() + PENDING_LIFETIME);
    notifyStaff({ kind: "visit_request", title: access.kind === "join" ? "Guest wants to join a table" : "New table visit request", message: `${table.label} · ${name} · ${size} guest(s) awaiting staff approval`, tableId: table.id });
    emitEvent("floor.updated", { tableId: table.id });
    return { credential: secret, access: visitAccess(token, secret) };
  });
}

export function pendingVisitRequests(): TableVisitRequest[] {
  run("UPDATE table_visit_requests SET status='expired',note='Request expired. Please request again.' WHERE status='pending' AND expires_at<=?", Date.now());
  run("UPDATE table_visit_requests SET status='expired',note='That visit has ended. Please request again.' WHERE status='pending' AND session_id IN (SELECT id FROM table_sessions WHERE status!='active')");
  return all<{ id: string; table_id: string; label: string; kind: "start" | "join"; guest_name: string; party_size: number; created_at: string }>(
    `SELECT r.*,t.label FROM table_visit_requests r JOIN tables t ON t.id=r.table_id WHERE r.status='pending' ORDER BY r.created_at,r.id`,
  ).map((row) => ({ id: row.id, tableId: row.table_id, tableLabel: row.label, kind: row.kind, guestName: row.guest_name, partySize: row.party_size, createdAt: row.created_at }));
}

export function decideVisitRequest(id: string, approve: boolean, actor: SessionUser, note = "") {
  if (!can(actor.permissions, "host.seat")) throw forbidden("missing permission: host.seat");
  const tableId = tx(() => {
    const row = get<RequestRow>("SELECT * FROM table_visit_requests WHERE id=?", id);
    if (!row) throw notFound("Visit request not found");
    if (row.status !== "pending" || row.expires_at <= Date.now()) throw conflict("This request was already handled or has expired. Refresh the queue.");
    const table = get<{ status: string; capacity: number }>("SELECT status,capacity FROM tables WHERE id=?", row.table_id)!;
    const stamp = nowStamp();
    if (!approve) {
      run("UPDATE table_visit_requests SET status='declined',note=?,decided_at=?,decided_by=? WHERE id=?", note.trim().slice(0, 200) || "Please speak to a staff member.", stamp, actor.id, id);
    } else {
      if (!getSettings().qrOrderingEnabled) throw badRequest("QR ordering is paused");
      if (["dirty", "billed"].includes(table.status)) throw conflict("Clean/reset this table before approving a new visit");
      if (row.kind === "start") {
        if (table.status !== "available") throw conflict("This table is already occupied. Decline this request and ask the guest to request to join.");
        if (row.party_size > table.capacity) throw badRequest("This party exceeds the table capacity");
        if (get("SELECT id FROM orders WHERE table_id=? AND status IN ('open','sent')", row.table_id)) throw conflict("Settle the existing ticket before starting another visit");
        // Retire empty sessions created by the older scan-to-open workflow.
        run("UPDATE table_sessions SET status='closed',closed_at=? WHERE table_id=? AND status='active'", stamp, row.table_id);
        run("UPDATE tables SET status='seated',guests=?,server_id=?,seated_at=? WHERE id=?", row.party_size, actor.id, stamp, row.table_id);
      } else if (!row.session_id || getActiveSession(row.table_id)?.id !== row.session_id || table.status === "available") {
        throw conflict("That visit has ended. Ask the guest to scan again.");
      }
      const session = ensureActiveSession(row.table_id, null);
      const guestId = uuid();
      const initials = row.guest_name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
      run("INSERT INTO table_guests (id,session_id,name,initials,color) VALUES (?,?,?,?,?)", guestId, session.id, row.guest_name, initials, "#0f6f66");
      run("UPDATE orders SET session_id=? WHERE table_id=? AND status IN ('open','sent') AND session_id IS NULL", session.id, row.table_id);
      run("UPDATE table_visit_requests SET status='approved',session_id=?,guest_id=?,decided_at=?,decided_by=?,expires_at=? WHERE id=?", session.id, guestId, stamp, actor.id, Date.now() + VISIT_LIFETIME, id);
      if (row.kind === "start") run("UPDATE table_visit_requests SET status='declined',note='Another party was seated. Ask staff before joining.',decided_at=?,decided_by=? WHERE table_id=? AND kind='start' AND status='pending' AND id!=?", stamp, actor.id, row.table_id, id);
    }
    audit(actor, approve ? "visit.approve" : "visit.decline", "table_visit_request", id, `${row.kind}: ${row.guest_name}; party ${row.party_size}`);
    return row.table_id;
  });
  emitEvent("floor.updated", { tableId });
  emitEvent("session.updated", { tableId });
  return { ok: true };
}

/** Called on every protected request, never trusting guest IDs from the body. */
export function authorizeVisit(token: string, credential?: string | null, allowCompleted = false) {
  const { table } = tableFor(token);
  const row = requestFor(table.id, credential);
  if (!row || row.status !== "approved" || row.expires_at <= Date.now() || !row.session_id || !row.guest_id) throw forbidden("Staff approval is required. Scan the table QR and request to start or join a visit.");
  const session = get<{ status: string; closed_at: string | null }>("SELECT status,closed_at FROM table_sessions WHERE id=? AND table_id=?", row.session_id, table.id);
  const active = session?.status === "active" && getActiveSession(table.id)?.id === row.session_id && !["dirty", "available"].includes(table.status);
  if (!active && !allowCompleted) throw forbidden("Your table visit has ended. Scan again and ask staff to approve a new visit.");
  if (!session) throw forbidden("Your table visit has ended");
  return { requestId: row.id, tableId: table.id, sessionId: row.session_id, guestId: row.guest_id, guestName: row.guest_name, active };
}
