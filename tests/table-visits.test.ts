import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { all, get, resetConnection, run, scalar } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { signInWithPin } from "@/server/staff";
import { getTables, cleanTable, releaseTable } from "@/server/floor";
import { resolveToken } from "@/server/customer";
import { authorizeVisit, decideVisitRequest, pendingVisitRequests, requestVisit, visitAccess } from "@/server/table-visits";
import { approveOrder, requireOrder } from "@/server/orders";
import { closeCheck } from "@/server/checkout";
import { markReady } from "./kitchen-actions";
import { getMenu } from "@/server/menu";
import { dispatch } from "@/server/router";
import { guestMutationAllowed } from "@/server/guest-origin";
import type { SessionUser } from "@/types";
import "@/server/routes/customer";
import "@/server/routes/table-visits";

process.env.RMS_DB_PATH = ":memory:";
let manager: SessionUser;
let token: string;
let tableId: string;
beforeEach(() => {
  resetConnection(); seedIfEmpty();
  manager = signInWithPin("1357", false).user;
  const table = getTables().find((entry) => entry.status === "available" && !entry.orderId)!;
  tableId = table.id;
  token = resolveToken(table.label.toLowerCase())!.token;
});
afterAll(() => resetConnection());

async function api(method: string, path: string, credential?: string, body: Record<string, unknown> = {}, user: SessionUser | null = null) {
  const result = await dispatch({ method, segments: path.split("/"), query: new URLSearchParams(), body, user, guestCredential: credential });
  if (result.kind === "no-match") throw new Error(`Missing route: ${path}`);
  return { response: result.response, data: await result.response.json() };
}
function approved(name = "First guest") {
  const request = requestVisit(token, { name, partySize: 2 }, null, "127.0.0.1");
  const row = pendingVisitRequests().find((entry) => entry.guestName === name)!;
  decideVisitRequest(row.id, true, manager);
  return { ...request, visit: authorizeVisit(token, request.credential), requestId: row.id };
}
async function paidVisit(credential: string) {
  const item = getMenu().find((entry) => entry.isAvailable && entry.course === "drink" && !entry.groups.some((group) => group.isRequired))!;
  const submitted = await api("POST", `guest/${token}/order`, credential, { lines: [{ menuItemId: item.id }] });
  expect(submitted.response.status).toBe(200);
  const order = approveOrder(submitted.data.order.id, manager);
  for (const line of order.activeItems) markReady(line.id, manager);
  const latest = requireOrder(order.id);
  closeCheck(order.id, { tenders: [{ method: "cash", amount: latest.total }] }, manager);
  return order;
}

describe("permanent table QR and approved visits", () => {
  it("accepts browser-facing origins through standalone/proxy normalization and rejects cross-site forms", () => {
    const internal = new URL("http://localhost:3107/api/guest/token/visit");
    const headers = new Headers({ host: "127.0.0.1:3107", origin: "http://127.0.0.1:3107", "content-type": "application/json" });
    expect(guestMutationAllowed(headers, internal)).toBe(true);
    headers.set("origin", "https://unrelated.example");
    expect(guestMutationAllowed(headers, internal)).toBe(false);
    headers.set("host", "restaurant.example"); headers.set("origin", "https://restaurant.example"); headers.set("x-forwarded-proto", "https");
    expect(guestMutationAllowed(headers, internal)).toBe(true);
    headers.set("content-type", "text/plain");
    expect(guestMutationAllowed(headers, internal)).toBe(false);
    headers.set("content-type", "application/x-www-form-urlencoded");
    expect(guestMutationAllowed(headers, internal)).toBe(false);
    headers.set("content-type", "application/json; charset=utf-8");
    expect(guestMutationAllowed(headers, internal)).toBe(true);
    headers.set("origin", "null");
    expect(guestMutationAllowed(headers, internal)).toBe(false);
  });
  it("keeps a scan read-only and hides current orders until approval", async () => {
    const before = Number(scalar("SELECT COUNT(*) FROM table_sessions"));
    expect(visitAccess(token).status).toBe("none");
    expect(Number(scalar("SELECT COUNT(*) FROM table_sessions"))).toBe(before);
    expect(getTables().find((table) => table.id === tableId)?.status).toBe("available");
    for (const path of ["", "/status", "/due", "/quiz"]) expect((await api("GET", `guest/${token}${path}`)).response.status).toBe(403);
    for (const path of ["join", "order", "help", "pay", "receipt-email", "review", "loyalty", "loyalty/redeem", "quiz/join", "quiz/answer", "quiz/next"]) expect((await api("POST", `guest/${token}/${path}`)).response.status).toBe(403);
  });

  it("issues an HttpOnly cookie and never exposes or stores the raw credential in JSON or the database", async () => {
    const result = await api("POST", `guest/${token}/visit`, undefined, { name: "Aman", partySize: 2 });
    expect(result.response.status).toBe(201);
    const cookie = result.response.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly"); expect(cookie.toLowerCase()).toContain("samesite=strict");
    const secret = cookie.split(";")[0].split("=")[1];
    expect(secret).toHaveLength(64);
    expect(JSON.stringify(result.data)).not.toContain(secret);
    expect(get<{ credential_hash: string }>("SELECT credential_hash FROM table_visit_requests")!.credential_hash).not.toBe(secret);
  });

  it("requires approval, seats once, and binds guest identity on every action", async () => {
    const request = requestVisit(token, { name: "Aman", partySize: 2 }, null, "127.0.0.1");
    const duplicate = requestVisit(token, { name: "Changed", partySize: 4 }, request.credential, "127.0.0.1");
    expect(duplicate.credential).toBe(request.credential);
    expect(pendingVisitRequests()).toHaveLength(1);
    expect(() => authorizeVisit(token, request.credential)).toThrow(/approval/);
    expect((await api("POST", `guest/${token}/order`, request.credential)).response.status).toBe(403);
    const id = pendingVisitRequests()[0].id;
    decideVisitRequest(id, true, manager);
    const access = authorizeVisit(token, request.credential);
    expect(access.active).toBe(true);
    expect(getTables().find((table) => table.id === tableId)).toMatchObject({ status: "seated", guests: 2 });
    expect(() => decideVisitRequest(id, true, manager)).toThrow(/already handled/);
    const response = await api("POST", `guest/${token}/join`, request.credential, { guestId: "forged", name: "Impersonated guest" });
    expect(response.response.status).toBe(200);
    expect(response.data.guest.id).toBe(access.guestId);
    expect(response.data.guest.name).toBe("Aman");
  });

  it("separately approves each joining browser without increasing the seated party size", async () => {
    const first = approved();
    const join = requestVisit(token, { name: "Second guest", partySize: 20 }, null, "127.0.0.2");
    expect(join.access.kind).toBe("join");
    expect(() => authorizeVisit(token, join.credential)).toThrow(/approval/);
    decideVisitRequest(pendingVisitRequests()[0].id, true, manager);
    const other = authorizeVisit(token, join.credential);
    expect(other.sessionId).toBe(first.visit.sessionId);
    expect(other.guestId).not.toBe(first.visit.guestId);
    expect(getTables().find((table) => table.id === tableId)?.guests).toBe(2);
  });

  it("accepts only one new party when two start requests compete", () => {
    const first = requestVisit(token, { name: "A", partySize: 2 }, null, "1");
    const second = requestVisit(token, { name: "B", partySize: 2 }, null, "2");
    const rows = pendingVisitRequests();
    decideVisitRequest(rows.find((row) => row.guestName === "A")!.id, true, manager);
    expect(visitAccess(token, first.credential).status).toBe("approved");
    expect(visitAccess(token, second.credential).status).toBe("declined");
    expect(() => decideVisitRequest(rows.find((row) => row.guestName === "B")!.id, true, manager)).toThrow(/already handled/);
  });

  it("preserves a staff-approved single-person party when another phone joins and places an order", async () => {
    const first = requestVisit(token, { name: "Solo diner", partySize: 1 }, null, "1");
    decideVisitRequest(pendingVisitRequests()[0].id, true, manager);
    const otherPhone = requestVisit(token, { name: "Second phone", partySize: 1 }, null, "2");
    decideVisitRequest(pendingVisitRequests()[0].id, true, manager);
    const item = getMenu().find((entry) => entry.isAvailable && !entry.groups.some((group) => group.isRequired))!;
    const result = await api("POST", `guest/${token}/order`, otherPhone.credential, { lines: [{ menuItemId: item.id }] });
    expect(result.response.status).toBe(200);
    expect(result.data.order.guests).toBe(1);
    expect(getTables().find((table) => table.id === tableId)?.guests).toBe(1);
    expect(authorizeVisit(token, first.credential).sessionId).toBe(result.data.order.sessionId);
  });

  it("enforces staff permission, capacity, rejection and request expiry", async () => {
    expect(() => requestVisit(token, { name: "Too many", partySize: 999 }, null, "1")).toThrow(/party size/);
    expect(() => requestVisit(token, { name: "", partySize: 1 }, null, "1")).toThrow(/name/);
    const request = requestVisit(token, { name: "Guest", partySize: 1 }, null, "1");
    const id = pendingVisitRequests()[0].id;
    expect((await api("POST", `visit-requests/${id}/approve`)).response.status).toBe(401);
    expect(() => decideVisitRequest(id, true, { ...manager, permissions: [] })).toThrow(/permission/);
    decideVisitRequest(id, false, manager, "Please wait at the host stand.");
    expect(visitAccess(token, request.credential)).toMatchObject({ status: "declined", note: "Please wait at the host stand." });
    const next = requestVisit(token, { name: "Guest", partySize: 1 }, request.credential, "1");
    const nextId = pendingVisitRequests()[0].id;
    run("UPDATE table_visit_requests SET expires_at=? WHERE id=?", Date.now() - 1, nextId);
    expect(visitAccess(token, next.credential).status).toBe("expired");
    expect(() => decideVisitRequest(nextId, true, manager)).toThrow(/expired/);
  });

  it("ends access after payment, waits for cleaning, and reuses the same QR for the next party", async () => {
    const first = approved();
    const oldOrder = await paidVisit(first.credential);
    expect(visitAccess(token, first.credential).status).toBe("completed");
    expect(() => authorizeVisit(token, first.credential)).toThrow(/ended/);
    expect(() => requestVisit(token, { name: "Next party", partySize: 2 }, null, "next")).toThrow(/not ready/);
    for (const action of ["order", "help", "pay", "join", "quiz/join"]) expect((await api("POST", `guest/${token}/${action}`, first.credential)).response.status).toBe(403);
    cleanTable(tableId, manager);
    expect(resolveToken(token)?.token).toBe(token);
    const next = approved("Next party");
    expect(next.visit.sessionId).not.toBe(first.visit.sessionId);
    const oldView = await api("GET", `guest/${token}/status`, first.credential);
    expect(oldView.data.order.id).toBe(oldOrder.id);
    expect(oldView.data.orderingAllowed).toBe(false);
    const newView = await api("GET", `guest/${token}/status`, next.credential);
    expect(newView.data.order).toBeNull();
    expect((await api("POST", `guest/${token}/review`, next.credential, { orderId: oldOrder.id, rating: 5 })).response.status).toBe(403);
    expect(all("PRAGMA foreign_key_check")).toHaveLength(0);
  });

  it("rejects expired credentials and approvals for an earlier visit", () => {
    const first = approved();
    const join = requestVisit(token, { name: "Late join", partySize: 1 }, null, "2");
    const joinId = pendingVisitRequests()[0].id;
    releaseTable(tableId, manager);
    expect(() => authorizeVisit(token, first.credential)).toThrow(/ended/);
    expect(() => decideVisitRequest(joinId, true, manager)).toThrow(/already handled/);
    expect(visitAccess(token, join.credential).status).toBe("expired");
    const next = approved("Another guest");
    run("UPDATE table_visit_requests SET expires_at=? WHERE id=?", Date.now() - 1, next.requestId);
    expect(() => authorizeVisit(token, next.credential)).toThrow(/approval/);
    expect(() => authorizeVisit(token, "0".repeat(64))).toThrow(/approval/);
  });
});
