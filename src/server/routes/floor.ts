/**
 * Floor plan routes — the live room view and the interactive layout builder.
 *
 * Reads are open to any signed-in employee. Visit/service and cleanup use the
 * existing `host.seat` capability; room geometry needs `admin.floorplan`, because a
 * careless drag can hide a table from the floor for the rest of the night.
 */
import { route, created, badRequest } from "@/server/router";
import {
  cleanTable,
  createSection,
  createTable,
  deleteSection,
  deleteTable,
  floorStats,
  getSections,
  getTable,
  getTables,
  releaseTable,
  saveLayout,
  updateSection,
  updateTableLayout,
} from "@/server/floor";
import { has, int, num, nullableStr, optStr, q, str } from "@/server/coerce";
import { ALLOWED_TRANSITIONS, TABLE_STATUSES } from "@/domain/tables";
import { acknowledgeServiceRequest, getActiveServiceRequests, getServiceRequest, resolveServiceRequest } from "@/server/engagement";
import { fulfillWaterRequest } from "@/server/water-service";
import { getActiveOrders } from "@/server/orders";

route("GET", "floor", null, ({ query }) => {
  const section = q(query, "section");
  const tables = getTables();
  const pendingQrOrders = getActiveOrders().filter((order) => order.approvalStatus === "pending_staff");
  return {
    sections: getSections(),
    tables: section ? tables.filter((table) => table.sectionId === section || table.sectionName === section) : tables,
    stats: floorStats(),
    transitions: ALLOWED_TRANSITIONS,
    statuses: TABLE_STATUSES,
    serviceRequests: getActiveServiceRequests(),
    pendingQrOrders,
  };
});

route("POST", "floor/requests/:id/acknowledge", "host.seat", ({ params, user }) => ({
  request: acknowledgeServiceRequest(params.id, user),
}));

route("POST", "floor/requests/:id/resolve", "host.seat", ({ params, user }) => {
  const request = getServiceRequest(params.id);
  if (request?.requestType === "water" && request.status !== "resolved") throw badRequest("Use Serve water to record what was delivered and whether it is chargeable");
  return { request: resolveServiceRequest(params.id, user) };
});

route("POST", "floor/requests/:id/fulfill-water", "pos.serve", ({ params, body, user }) => ({
  request: fulfillWaterRequest(params.id, { kind: str(body, "kind"), quantity: num(body, "quantity", 1), menuItemId: optStr(body, "menuItemId") }, user),
}));

route("GET", "floor/tables/:id", null, ({ params }) => {
  const table = getTable(params.id);
  if (!table) throw badRequest("Table not found");
  return { table };
});

route("POST", "floor/tables/:id/clean", "host.seat", ({ params, user }) => ({ table: cleanTable(params.id, user) }));

route("POST", "floor/tables/:id/release", "host.seat", ({ params, user }) => ({ table: releaseTable(params.id, user) }));

// ---------------------------------------------------------------- layout editor
route("POST", "floor/sections", "admin.floorplan", ({ body, user }) =>
  created(createSection({ name: str(body, "name"), color: optStr(body, "color") }, user)),
);

route("PATCH", "floor/sections/:id", "admin.floorplan", ({ params, body, user }) => ({
  section: updateSection(params.id, { name: optStr(body, "name"), color: optStr(body, "color") }, user),
}));

route("DELETE", "floor/sections/:id", "admin.floorplan", ({ params, user }) => {
  deleteSection(params.id, user);
  return { ok: true };
});

route("POST", "floor/tables", "admin.floorplan", ({ body }) =>
  created(
    createTable({
      label: str(body, "label"),
      sectionId: nullableStr(body, "sectionId"),
      capacity: num(body, "capacity", 4),
      shape: optStr(body, "shape"),
      x: num(body, "x", 0),
      y: num(body, "y", 0),
      w: num(body, "w", 11),
      h: num(body, "h", 15),
      rotation: num(body, "rotation", 0),
    }),
  ),
);

route("PATCH", "floor/tables/:id", "admin.floorplan", ({ params, body }) => ({
  table: updateTableLayout(params.id, {
    label: optStr(body, "label"),
    sectionId: has(body, "sectionId") ? nullableStr(body, "sectionId") : undefined,
    capacity: has(body, "capacity") ? num(body, "capacity") : undefined,
    shape: optStr(body, "shape"),
    x: has(body, "x") ? num(body, "x") : undefined,
    y: has(body, "y") ? num(body, "y") : undefined,
    w: has(body, "w") ? num(body, "w") : undefined,
    h: has(body, "h") ? num(body, "h") : undefined,
    rotation: has(body, "rotation") ? num(body, "rotation") : undefined,
  }),
}));

route("DELETE", "floor/tables/:id", "admin.floorplan", ({ params }) => {
  deleteTable(params.id);
  return { ok: true };
});

/** Bulk save from the drag-and-drop canvas: positions, sizes, rotations, groups. */
route("PUT", "floor/layout", "admin.floorplan", ({ body }) => {
  if (!Array.isArray(body.tables)) throw badRequest("Send the layout as { tables: [...] }");
  const tables = (body.tables as Record<string, unknown>[]).map((entry) => ({
    id: String(entry.id ?? ""),
    label: entry.label === undefined ? undefined : String(entry.label),
    shape: entry.shape === undefined ? undefined : String(entry.shape),
    capacity: entry.capacity === undefined ? undefined : Number(entry.capacity),
    sectionId: entry.sectionId === undefined || entry.sectionId === "" ? null : (entry.sectionId as string | null),
    x: Number(entry.x ?? 0),
    y: Number(entry.y ?? 0),
    w: Number(entry.w ?? 90),
    h: Number(entry.h ?? 90),
    rotation: Number(entry.rotation ?? 0),
  }));
  saveLayout(tables);
  return { sections: getSections(), tables: getTables(), stats: floorStats() };
});
