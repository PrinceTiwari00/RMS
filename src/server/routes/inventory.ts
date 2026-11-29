/**
 * Inventory, waste and stock reconciliation routes.
 *
 * Stock reads are open to any signed-in employee — the POS shows an 86 badge
 * from the same data. Writes are split by concern: `admin.inventory` for the
 * item master and `admin.waste` for the waste log and counts.
 */
import { route, created, badRequest } from "@/server/router";
import {
  applyCount,
  createCount,
  createInventoryItem,
  receiveStock,
  getCounts,
  getInventoryItem,
  getInventoryItems,
  getLedger,
  getWaste,
  inventoryCategories,
  inventoryMetrics,
  logWaste,
  lowStockAlerts,
  openingStockOn,
  suggestedCountSheet,
  updateInventoryItem,
  WASTE_REASONS,
  wasteSummary,
  wasteSection,
} from "@/server/inventory";
import { tx } from "@/db/client";
import { stockLinks, setStockLink, removeStockLink } from "@/server/sellable-stock";
import { has, num, oneOf, optBool, optStr, paisa, q, qBool, qInt, required, str } from "@/server/coerce";
import { shiftDate, today } from "@/domain/time";

const HEALTH_STATES = ["all", "out", "low", "watch", "ok"] as const;

route("GET", "inventory", null, ({ query }) => ({
  items: getInventoryItems({
    health: oneOf(q(query, "health", "all"), HEALTH_STATES, "all"),
    category: q(query, "category", "all"),
    search: q(query, "search"),
  }),
  metrics: inventoryMetrics(),
  categories: inventoryCategories(),
  reasons: WASTE_REASONS,
}));

route("GET", "inventory/alerts", "admin.inventory", () => ({ items: lowStockAlerts() }));

route("GET", "inventory/ledger", "admin.inventory", ({ query }) => ({
  entries: getLedger(q(query, "itemId") || undefined, qInt(query, "limit", 200)),
}));

route("GET", "inventory/items/:id", "admin.inventory", ({ params }) => {
  const item = getInventoryItem(params.id);
  if (!item) throw badRequest("Inventory item not found");
  return { item, ledger: getLedger(item.id, 40), usedIn: stockLinks(item.id).map(link => ({ ...link, quantityRequired: link.unitsPerSale, unit: "pieces" })) };
});

route("POST", "inventory/items", "admin.inventory", ({ body, user }) =>
  created(
    createInventoryItem(
      {
        name: body.name,
        sku: body.sku,
      },
      user,
    ),
  ),
);

route("PATCH", "inventory/items/:id", "admin.inventory", ({ params, body, user }) => ({
  item: updateInventoryItem(
    params.id,
    {
      sku: optStr(body, "sku"),
      name: optStr(body, "name"),
      category: optStr(body, "category"),
      unit: optStr(body, "unit"),
      unitCost: has(body, "unitCost") ? paisa(body, "unitCost") : undefined,
      storageLocation: optStr(body, "storageLocation"),
      avgDailyUsage: has(body, "avgDailyUsage") ? num(body, "avgDailyUsage") : undefined,
      maxDailyUsage: has(body, "maxDailyUsage") ? num(body, "maxDailyUsage") : undefined,
      leadTimeDays: has(body, "leadTimeDays") ? num(body, "leadTimeDays") : undefined,
      maxLeadTimeDays: has(body, "maxLeadTimeDays") ? num(body, "maxLeadTimeDays") : undefined,
      parLevel: has(body, "parLevel") ? num(body, "parLevel") : undefined,
      packSize: has(body, "packSize") ? num(body, "packSize") : undefined,
      lowStockThreshold: has(body, "lowStockThreshold") ? num(body, "lowStockThreshold") : undefined,
      isActive: optBool(body, "isActive"),
    },
    user,
  ),
}));

route("POST", "inventory/items/:id/menu-links", "admin.inventory", ({ params, body, user }) => {
  setStockLink(params.id, required(body, "menuItemId", "Menu item"), str(body, "saleUnit", "piece"), user);
  return { links: stockLinks(params.id) };
});
route("DELETE", "inventory/items/:id/menu-links/:menuItemId", "admin.inventory", ({ params, user }) => {
  removeStockLink(params.id, params.menuItemId, user);
  return { links: stockLinks(params.id) };
});
route("POST", "inventory/items/:id/receive", "admin.inventory", ({ params, body, user }) => {
  return receiveStock(params.id, { saleMode: body.saleMode, packets: body.packets, pieces: body.pieces, packSize: body.packSize }, user);
});

// ----------------------------------------------------------------------- waste
function wasteInput(body: Record<string, unknown>) {
  return {
    inventoryItemId: required(body, "inventoryItemId", "An inventory item"),
    quantity: num(body, "quantity", 0),
    unit: str(body, "unit", "piece"),
    packSize: has(body, "packSize") ? num(body, "packSize") : undefined,
    reason: str(body, "reason", "other"),
    notes: optStr(body, "notes"),
    requestId: optStr(body, "requestId"),
  };
}

route("GET", "inventory/waste", "admin.waste", ({ query }) => {
  const createdAt = q(query, "beforeAt");
  const sequence = num({ sequence: query.get("beforeSequence") }, "sequence", 0);
  if (createdAt && (!Number.isSafeInteger(sequence) || sequence < 1)) throw badRequest("Invalid waste history cursor");
  return wasteSection(createdAt ? { createdAt, sequence } : undefined);
});

route("POST", "inventory/waste", "admin.waste", ({ body, user }) => created(tx(() => {
  const entry = logWaste(wasteInput(body), user);
  return { entry, item: getInventoryItem(entry.inventoryItemId)!, serverTime: Date.now() };
})));

route("GET", "waste", "admin.waste", ({ query }) => {
  const to = q(query, "to", today());
  const from = q(query, "from", shiftDate(to, -13));
  return {
    from,
    to,
    entries: getWaste({
      from,
      to,
      reason: q(query, "reason", "all"),
      itemId: q(query, "itemId") || undefined,
      limit: qInt(query, "limit", 500),
    }),
    summary: wasteSummary(from, to),
    reasons: WASTE_REASONS,
  };
});

route("POST", "waste", "admin.waste", ({ body, user }) =>
  created(
    logWaste(wasteInput(body), user),
  ),
);

// ------------------------------------------------------------- reconciliation
route("GET", "counts", "admin.waste", ({ query }) => ({
  counts: getCounts({
    date: q(query, "date") || undefined,
    applied: q(query, "applied") === "" ? undefined : qBool(query, "applied"),
    limit: qInt(query, "limit", 300),
  }),
  sheet: suggestedCountSheet(qInt(query, "sheet", 12)),
}));

route("POST", "counts", "admin.waste", ({ body, user }) =>
  created(
    createCount(
      { inventoryItemId: required(body, "inventoryItemId", "An inventory item"), counted: num(body, "counted", 0) },
      user,
    ),
  ),
);

/** Post a counted variance to stock — the audited half of reconciliation. */
route("POST", "counts/:id/apply", "admin.waste", ({ params, user }) => ({ count: applyCount(params.id, user) }));

/** Theoretical opening stock for a date, for the reconciliation report. */
route("GET", "reconciliation", "admin.waste", ({ query }) => {
  const date = q(query, "date", today());
  return {
    date,
    opening: openingStockOn(date),
    counts: getCounts({ date }),
    waste: getWaste({ from: date, to: date }),
    ledger: getLedger(undefined, 200),
  };
});
