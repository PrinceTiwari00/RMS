/**
 * Server-Sent Events (SSE) endpoint for real-time updates across guests, floor staff, and KDS.
 */
import { NextRequest, NextResponse } from "next/server";
import { ensureDatabase } from "@/db/boot";
import { get, withTenant } from "@/db/client";
import { readSession, type CookieJar } from "@/lib/session";
import { resolveRequestTenant } from "@/server/request-tenant";
import { loadUser } from "@/server/identity";
import { tenantScope } from "@/server/tenant";
import { resolveToken } from "@/server/customer";
import { subscribeTenantEvents, type RmsEvent } from "@/server/events";
import { authorizeVisit, visitCookieName } from "@/server/table-visits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    ensureDatabase();
  } catch {
    return NextResponse.json({ error: "Database unavailable" }, { status: 500 });
  }

  const jar: CookieJar = { get: (name) => request.cookies.get(name) };
  const session = readSession(jar);
  const query = request.nextUrl.searchParams;
  const token = query.get("token")?.trim() || "";
  const stationFilter = query.get("station")?.trim() || "";

  const resolution = resolveRequestTenant({
    segments: token ? ["guest", token] : [],
    query,
    jar,
    session,
  });

  if (!resolution.tenant) {
    return NextResponse.json({ error: "Unknown tenant" }, { status: 404 });
  }
  const tenant = resolution.tenant;

  if (tenant.status !== "active") return NextResponse.json({ error: "Restaurant is suspended" }, { status: 403 });

  let guestTableId: string | null = null;
  let guestSessionId: string | null = null;
  let guestCredential: string | null = null;
  if (token) {
    try {
      const resolved = withTenant(tenantScope(tenant), () => resolveToken(token));
      if (!resolved?.isActive) {
        return NextResponse.json({ error: "Unknown table token" }, { status: 404 });
      }
      guestTableId = resolved.tableId;
      const visit = withTenant(tenantScope(tenant), () => {
        guestCredential = jar.get(visitCookieName(token))?.value ?? null;
        return authorizeVisit(token, guestCredential);
      });
      guestSessionId = visit.sessionId;
    } catch {
      return NextResponse.json({ error: "Staff approval is required for live table updates" }, { status: 403 });
    }
  } else {
    const user = session ? withTenant(tenantScope(tenant), () => loadUser(session.uid)) : null;
    if (!user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
  }

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          /* stream already closed */
        }
      };

      send("connected", { ok: true, tenantId: tenant.id, ts: Date.now() });

      const guestStillActive = () => {
        if (!token) return true;
        try { return withTenant(tenantScope(tenant), () => authorizeVisit(token, guestCredential).sessionId === guestSessionId); }
        catch { return false; }
      };
      const endGuestStream = () => {
        send("rms", { type: "session.updated", tableId: guestTableId, sessionId: guestSessionId });
        cleanup();
        try { controller.close(); } catch { /* already closed */ }
      };

      const unsub = subscribeTenantEvents(tenant.id, (evt: RmsEvent) => {
        if (token) {
          if (evt.type === "notification.created") return;
          const isOwnTable = Boolean(guestTableId && evt.tableId === guestTableId);
          if (!isOwnTable) return;
          if (!guestStillActive()) { endGuestStream(); return; }
          if (evt.sessionId && evt.sessionId !== guestSessionId) return;
          if (evt.orderId && !withTenant(tenantScope(tenant), () => get("SELECT id FROM orders WHERE id=? AND session_id=? AND table_id=?", evt.orderId, guestSessionId, guestTableId))) return;
        } else if (stationFilter && stationFilter !== "all" && evt.type === "kds.updated" && evt.station && evt.station !== stationFilter) {
          return;
        }
        send("rms", evt);
      });

      const keepalive = setInterval(() => {
        if (!guestStillActive()) { endGuestStream(); return; }
        try {
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch {
          clearInterval(keepalive);
        }
      }, 15000);

      cleanup = () => {
        clearInterval(keepalive);
        unsub();
      };

      request.signal.addEventListener("abort", cleanup, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
