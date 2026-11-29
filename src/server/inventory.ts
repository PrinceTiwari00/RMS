/** Sellable piece stock, ledger, waste and reconciliation. Historical ingredient rows are retained for compatibility. */
import { all, get, run, tx, uuid } from "@/db/client";
import { badRequest, conflict, forbidden, notFound } from "@/server/router";
import { audit } from "@/server/audit";
import { deductSellableStock, reservedPieces, whole } from "@/server/sellable-stock";
import {
  daysOfCover,
  effectiveThreshold,
  isLowStock,
  orderQtyPacks,
  reorderPoint,
  round2,
  safetyStock,
  stockHealth,
  stockValue,
} from "@/domain/inventory";
import { businessDateNow, nowStamp, shiftDate, today } from "@/domain/time";
import { formatQuantity } from "@/domain/money";
import { allowsStockSale, stockReceipt, type StockSaleMode } from "@/domain/stock-receipt";
import { can } from "@/domain/permissions";
import { nextSku } from "@/domain/sku";
import { orderRequest } from "@/server/order-requests";
import type { WasteCursor, WasteSectionData } from "@/types/waste";
import type { CountRecord, InventoryItem, SessionUser, WasteEntry } from "@/types";

interface StockRow {
  sale_mode: StockSaleMode;
  created_at: string;
  tracking_mode: string;
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  current_stock: number;
  unit_cost: number;
  storage_location: string;
  avg_daily_usage: number;
  max_daily_usage: number;
  lead_time_days: number;
  max_lead_time_days: number;
  par_level: number;
  pack_size: number;
  low_stock_threshold: number;
  is_active: number;
}

const STOCK_SELECT = "SELECT i.* FROM inventory_items i";

function mapStock(row: StockRow): InventoryItem {
  const basis = {
    current_stock: row.current_stock,
    avg_daily_usage: row.avg_daily_usage,
    max_daily_usage: row.max_daily_usage,
    lead_time_days: row.lead_time_days,
    max_lead_time_days: row.max_lead_time_days,
    par_level: row.par_level,
    pack_size: row.pack_size,
    low_stock_threshold: row.low_stock_threshold,
    unit_cost: row.unit_cost,
  };
  const cover = daysOfCover(basis);
  return {
    saleMode: row.sale_mode,
    trackingMode: row.tracking_mode,
    reservedPieces: reservedPieces(row.id),
    availablePieces: Math.max(0, row.current_stock - reservedPieces(row.id)),
    fullPackets: Math.floor(row.current_stock / row.pack_size),
    loosePieces: row.current_stock % row.pack_size,
    id: row.id,
    createdAt: row.created_at,
    sku: row.sku,
    name: row.name,
    category: row.category,
    unit: row.unit,
    currentStock: round2(row.current_stock),
    unitCost: row.unit_cost,
    storageLocation: row.storage_location,
    avgDailyUsage: row.avg_daily_usage,
    maxDailyUsage: row.max_daily_usage,
    leadTimeDays: row.lead_time_days,
    maxLeadTimeDays: row.max_lead_time_days,
    parLevel: row.par_level,
    packSize: row.pack_size,
    lowStockThreshold: row.low_stock_threshold,
    isActive: Boolean(row.is_active),
    safetyStock: safetyStock(basis),
    reorderPoint: reorderPoint(basis),
    // No usage history means unknown cover; Infinity is not representable in JSON.
    daysOfCover: Number.isFinite(cover) ? cover : null,
    orderPacks: orderQtyPacks(basis),
    health: stockHealth(basis),
    stockValue: stockValue(basis),
  };
}

export function getInventoryItems(filter: { health?: string; category?: string; search?: string } = {}): InventoryItem[] {
  const items = all<StockRow>(`${STOCK_SELECT} WHERE i.is_active = 1 AND i.tracking_mode = 'sellable' ORDER BY i.category, i.name`).map(mapStock);
  return items.filter((item) => {
    if (filter.health && filter.health !== "all" && item.health !== filter.health) return false;
    if (filter.category && filter.category !== "all" && item.category !== filter.category) return false;
    if (filter.search) {
      const needle = filter.search.toLowerCase();
      if (!`${item.name} ${item.sku} ${item.category} ${item.storageLocation}`.toLowerCase().includes(needle)) return false;
    }
    return true;
  });
}

export function getInventoryItem(id: string): InventoryItem | null {
  const row = get<StockRow>(`${STOCK_SELECT} WHERE i.id = ?`, id);
  return row ? mapStock(row) : null;
}

export function inventoryCategories(): string[] {
  return all<{ category: string }>("SELECT DISTINCT category FROM inventory_items WHERE tracking_mode = 'sellable' AND is_active = 1 ORDER BY category").map((row) => row.category);
}

export function inventoryMetrics() {
  const items = getInventoryItems();
  const totalValue = items.reduce((sum, item) => sum + item.stockValue, 0);
  return {
    items: items.length,
    totalValue,
    lowStock: items.filter((item) => item.health === "low" || item.health === "watch").length,
    outOfStock: items.filter((item) => item.health === "out").length,
    needsOrder: items.filter((item) => item.orderPacks > 0).length,
    categories: [...new Set(items.map((item) => item.category))].length,
    lowList: items.filter((item) => item.health !== "ok").slice(0, 8),
  };
}

// ------------------------------------------------------------------- item master
export interface InventoryInput {
  sku?: string;
  name?: string;
  category?: string;
  unit?: string;
  currentStock?: number;
  unitCost?: number;
  storageLocation?: string;
  avgDailyUsage?: number;
  maxDailyUsage?: number;
  leadTimeDays?: number;
  maxLeadTimeDays?: number;
  parLevel?: number;
  packSize?: number;
  lowStockThreshold?: number;
  isActive?: boolean;
}

/** Every stored code, normalized the same way the uniqueness triggers compare. */
function takenSkus(): string[] {
  return all<{ sku: string }>("SELECT sku FROM inventory_items").map((row) => row.sku);
}

export function createInventoryItem(input: { name?: unknown; sku?: unknown }, actor: SessionUser | null): InventoryItem {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const typed = typeof input.sku === "string" ? input.sku.trim().toUpperCase() : "";
  if (!name) throw badRequest("Item Name is required");
  const id = uuid();
  return tx(() => {
    // A blank or absent code is normal: the Add Item dialog lets people type one
    // or take the generated suggestion. Only an explicit duplicate is an error.
    const sku = typed || nextSku(name, takenSkus());
    if (typed && get("SELECT id FROM inventory_items WHERE upper(trim(sku))=?", typed)) {
      throw conflict("SKU / Item Code already exists");
    }
    run(
      `INSERT INTO inventory_items (id, name, sku, current_stock, category, unit, storage_location, tracking_mode, created_at)
       VALUES (?, ?, ?, 0, '', 'piece', '', 'sellable', ?)`,
      id, name, sku, nowStamp(),
    );
    audit(actor, "inventory.create", "inventory_item", id, name);
    return getInventoryItem(id)!;
  });
}

/** The code the server would assign to a new item with this name. */
export function suggestInventorySku(name: string): string {
  return nextSku(String(name ?? "").trim(), takenSkus());
}

/** Save sale configuration and an additive receipt as one audited transaction. */
export function receiveStock(itemId: string, input: { saleMode?: unknown; packets?: unknown; pieces?: unknown; packSize?: unknown }, actor: SessionUser | null) {
  return tx(() => {
    const before = getInventoryItem(itemId);
    if (!before || before.trackingMode !== "sellable" || !before.isActive) throw badRequest("Choose an active sellable item");
    const receipt = stockReceipt({
      saleMode: input.saleMode === undefined ? before.saleMode : input.saleMode,
      packets: input.packets, pieces: input.pieces,
      packSize: input.packSize === undefined && input.saleMode === undefined ? before.packSize : input.packSize,
    });
    whole(before.currentStock + receipt.piecesAdded, "Resulting stock");
    const packSize = receipt.packSize ?? before.packSize;
    if (packSize !== before.packSize && get("SELECT menu_item_id FROM menu_stock_links WHERE inventory_item_id=? AND sale_unit='packet'", itemId)) {
      whole(before.unitCost * packSize, "Pack cost");
    }
    run("UPDATE inventory_items SET sale_mode=?,pack_size=? WHERE id=?", receipt.saleMode, packSize, itemId);
    if (packSize !== before.packSize) {
      // Future sales use the new conversion; existing ticket lines keep their frozen conversion.
      run("UPDATE menu_stock_links SET units_per_sale=? WHERE inventory_item_id=? AND sale_unit='packet'", packSize, itemId);
      run("UPDATE menu_items SET cost=? WHERE id IN (SELECT menu_item_id FROM menu_stock_links WHERE inventory_item_id=? AND sale_unit='packet')", before.unitCost * packSize, itemId);
    }
    const transactionId = adjustStock(itemId, receipt.piecesAdded, "restock", actor);
    const item = getInventoryItem(itemId)!;
    audit(actor, "inventory.receive", "inventory_item", itemId, JSON.stringify({
      ...receipt, packSize, transactionId, previousStock: before.currentStock, newStock: item.currentStock,
      previousMode: before.saleMode, previousPackSize: before.packSize,
    }));
    return { item, transactionId, piecesAdded: receipt.piecesAdded, previousStock: before.currentStock, previousAvailable: before.availablePieces };
  });
}

function validateSellableInput(input: InventoryInput) {
  if (input.name !== undefined && !input.name.trim()) throw badRequest("Item name is required");
  if (input.unit !== undefined && !["piece", "bottle", "can", "packet", "box"].includes(input.unit)) throw badRequest("Stock must use a countable unit: piece, bottle, can, packet or box");
  for (const key of ["unitCost", "parLevel", "lowStockThreshold", "packSize"] as const) {
    if (input[key] !== undefined) whole(Number(input[key]), key === "packSize" ? "Pieces per packet" : key, key === "packSize" ? 1 : 0);
  }
  for (const key of ["avgDailyUsage", "maxDailyUsage", "leadTimeDays", "maxLeadTimeDays"] as const) {
    if (input[key] !== undefined && (!Number.isFinite(Number(input[key])) || Number(input[key]) < 0)) throw badRequest(`${key} must be zero or more`);
  }
}

export function updateInventoryItem(id: string, input: InventoryInput, actor: SessionUser | null): InventoryItem {
  const existing = get<StockRow>("SELECT * FROM inventory_items WHERE id = ?", id);
  if (!existing) throw notFound("Inventory item not found");
  if (existing.tracking_mode !== "sellable") throw badRequest("Historical ingredient records cannot be converted to pieces. Create a sellable item instead.");
  validateSellableInput(input);
  if (input.packSize !== undefined && input.packSize !== existing.pack_size && get("SELECT menu_item_id FROM menu_stock_links WHERE inventory_item_id = ? AND sale_unit = 'packet'", id)) throw badRequest("Remove packet menu links before changing pieces per packet, then link the new packet size.");
  run(
    `UPDATE inventory_items SET sku = ?, name = ?, category = ?, unit = ?, unit_cost = ?, storage_location = ?,
       avg_daily_usage = ?, max_daily_usage = ?, lead_time_days = ?, max_lead_time_days = ?, par_level = ?,
       pack_size = ?, low_stock_threshold = ?, is_active = ?
     WHERE id = ?`,
    input.sku ?? existing.sku,
    input.name ?? existing.name,
    input.category ?? existing.category,
    input.unit ?? existing.unit,
    input.unitCost !== undefined ? Math.round(Number(input.unitCost)) : existing.unit_cost,
    input.storageLocation ?? existing.storage_location,
    input.avgDailyUsage !== undefined ? Number(input.avgDailyUsage) : existing.avg_daily_usage,
    input.maxDailyUsage !== undefined ? Number(input.maxDailyUsage) : existing.max_daily_usage,
    input.leadTimeDays !== undefined ? Number(input.leadTimeDays) : existing.lead_time_days,
    input.maxLeadTimeDays !== undefined ? Number(input.maxLeadTimeDays) : existing.max_lead_time_days,
    input.parLevel !== undefined ? Number(input.parLevel) : existing.par_level,
    input.packSize !== undefined ? Number(input.packSize) || 1 : existing.pack_size,
    input.lowStockThreshold !== undefined ? Number(input.lowStockThreshold) : existing.low_stock_threshold,
    input.isActive === undefined ? existing.is_active : input.isActive ? 1 : 0,
    id,
  );
  // Linked selling sizes share the per-piece purchase cost.
  run("UPDATE menu_items SET cost = (SELECT units_per_sale * CAST(? AS NUMERIC) FROM menu_stock_links WHERE menu_item_id = menu_items.id) WHERE id IN (SELECT menu_item_id FROM menu_stock_links WHERE inventory_item_id = ?)", input.unitCost ?? existing.unit_cost, id);
  audit(actor, "inventory.update", "inventory_item", id, existing.name);
  return getInventoryItem(id)!;
}

/** Any manual stock movement: restock, waste, correction, transfer. */
export function adjustStock(
  itemId: string,
  delta: number,
  reason: string,
  actor: SessionUser | null,
  referenceId: string | null = null,
): string {
  const item = getInventoryItem(itemId);
  if (!item) throw notFound("Inventory item not found");
  const value = round2(Number(delta));
  if (!Number.isFinite(value) || value === 0) throw badRequest("Adjustment quantity must be a non-zero number");
  if (item.trackingMode !== "sellable") throw badRequest("Only sellable piece stock can be adjusted");
  if (!Number.isSafeInteger(Number(delta))) throw badRequest("Movement must be a whole number of pieces");
  whole(item.currentStock + value, "Resulting pieces");
  if (item.currentStock + value < item.reservedPieces) throw badRequest(`Cannot remove pieces reserved by open tickets (${item.reservedPieces} reserved)`);
  const txId = uuid();
  tx(() => {
    run("UPDATE inventory_items SET current_stock = current_stock + ? WHERE id = ?", value, itemId);
    run(
      `INSERT INTO inventory_transactions (id, inventory_item_id, delta, reason, reference_id, actor, created_at, business_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      txId,
      itemId,
      value,
      reason,
      referenceId,
      actor?.name ?? "system",
      nowStamp(),
      businessDateNow(),
    );
  });
  audit(actor, "inventory.adjust", "inventory_item", itemId, `${reason}: ${value > 0 ? "+" : ""}${value} ${item.unit}`);
  return txId;
}

export function getLedger(itemId?: string, limit = 200) {
  const rows = itemId
    ? all<{ id: string; delta: number; reason: string; reference_id: string | null; actor: string; created_at: string; name: string; unit: string }>(
        `SELECT it.*, ii.name, ii.unit FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.inventory_item_id
          WHERE it.inventory_item_id = ? ORDER BY it.created_at DESC LIMIT ?`,
        itemId,
        limit,
      )
    : all<{ id: string; delta: number; reason: string; reference_id: string | null; actor: string; created_at: string; name: string; unit: string }>(
        `SELECT it.*, ii.name, ii.unit FROM inventory_transactions it JOIN inventory_items ii ON ii.id = it.inventory_item_id
          ORDER BY it.created_at DESC LIMIT ?`,
        limit,
      );
  return rows.map((row) => ({
    id: row.id,
    itemName: row.name,
    unit: row.unit,
    delta: row.delta,
    reason: row.reason,
    referenceId: row.reference_id,
    actor: row.actor,
    createdAt: row.created_at,
  }));
}

/** Settle sellable pieces only. Cooking recipes never change inventory. */
export function deductForOrder(orderId: string, actor: SessionUser | null) {
  return deductSellableStock(orderId, actor);
}

// ------------------------------------------------------------------------ waste
export const WASTE_REASONS = ["spoiled", "dropped", "expired", "overcook", "theft", "other"] as const;

export function logWaste(
  input: { inventoryItemId: string; quantity: number; reason?: string; notes?: string; unit?: string; packSize?: number; requestId?: string },
  actor: SessionUser | null,
): WasteEntry {
  if (!actor || !can(actor.permissions, "admin.waste")) throw forbidden("Waste recording permission is required");
  const details = { inventoryItemId: input.inventoryItemId, quantity: input.quantity, unit: input.unit ?? "piece", packSize: input.packSize,
    reason: input.reason ?? "other", notes: String(input.notes ?? "").trim() };
  if (input.requestId !== undefined && !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId)) throw badRequest("Invalid waste request ID");
  if (details.notes.length > 280) throw badRequest("Damage note must be 280 characters or fewer");
  return orderRequest(`inventory-waste:${actor.id}`, input.requestId, details, () => {
    // Acquire the write transaction before reading stock, reservations and sale configuration.
    const item = getInventoryItem(details.inventoryItemId);
    if (!item) throw notFound("Inventory item not found");
    if (item.trackingMode !== "sellable" || !item.isActive) throw badRequest("Choose an active sellable stock item");
    const enteredQuantity = whole(Number(details.quantity), "Waste quantity", 1);
    if (!allowsStockSale(item.saleMode, details.unit)) throw badRequest(`${item.name}: choose ${item.saleMode === "packed" ? "complete packs" : item.saleMode === "piece" ? "pieces" : "pieces or packs"} for this item's sale mode`);
    const packSize = details.unit === "packet" ? whole(item.packSize, "Pieces per pack", 1) : 1;
    if (details.unit === "packet" && details.packSize !== undefined && details.packSize !== packSize) throw conflict("Pack size changed. Review the current stock and try again");
    const quantity = whole(enteredQuantity * packSize, "Equivalent waste pieces", 1);
    if (!(WASTE_REASONS as readonly string[]).includes(details.reason)) throw badRequest("Unknown waste reason");
    if (item.availablePieces <= 0 || quantity > item.availablePieces) {
      throw badRequest(`${item.name}: only ${item.availablePieces} pieces available${item.reservedPieces ? ` (${item.reservedPieces} reserved by open tickets)` : ""}. Waste cannot exceed available stock`);
    }
    const id = uuid(), stamp = nowStamp(), businessDate = businessDateNow();
    if (!run("UPDATE inventory_items SET current_stock=current_stock-? WHERE id=? AND current_stock>=?", quantity, item.id, quantity + item.reservedPieces).changes) {
      throw conflict("Stock changed. Review the available quantity and try again");
    }
    run(
      `INSERT INTO waste_log (id,inventory_item_id,quantity,reason,notes,logged_by,created_at,business_date,
        item_name_snapshot,sku_snapshot,unit_snapshot,entered_quantity,sale_unit,pack_size_snapshot,logged_by_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, item.id, quantity, details.reason, details.notes, actor.name, stamp, businessDate,
      item.name, item.sku, "pieces", enteredQuantity, details.unit, packSize, actor.id,
    );
    run(
      `INSERT INTO inventory_transactions (id, inventory_item_id, delta, reason, reference_id, actor, created_at, business_date)
       VALUES (?, ?, ?, 'waste', ?, ?, ?, ?)`,
      uuid(),
      item.id,
      -quantity,
      id,
      actor.name,
      stamp,
      businessDate,
    );
    audit(actor, "inventory.waste", "inventory_item", item.id, JSON.stringify({ wasteId: id, enteredQuantity, unit: details.unit, packSize, pieces: quantity, previousStock: item.currentStock, newStock: item.currentStock - quantity, note: details.notes }));
    return getWasteEntry(id)!;
  });
}

function mapWaste(row: {
  id: string;
  sequence: number;
  inventory_item_id: string;
  name: string;
  sku: string;
  unit: string;
  unit_cost: number;
  quantity: number;
  item_name_snapshot: string | null;
  sku_snapshot: string | null;
  unit_snapshot: string | null;
  entered_quantity: number | null;
  sale_unit: "piece" | "packet" | null;
  pack_size_snapshot: number | null;
  logged_by_id: string | null;
  reason: string;
  notes: string;
  logged_by: string;
  created_at: string;
  business_date: string | null;
}): WasteEntry {
  return {
    id: row.id,
    sequence: row.sequence,
    inventoryItemId: row.inventory_item_id,
    itemName: row.item_name_snapshot ?? row.name,
    sku: row.sku_snapshot ?? row.sku,
    unit: row.unit_snapshot ?? row.unit,
    quantity: row.quantity,
    enteredQuantity: row.entered_quantity ?? row.quantity,
    saleUnit: row.sale_unit,
    packSizeSnapshot: row.pack_size_snapshot,
    reason: row.reason,
    notes: row.notes,
    loggedBy: row.logged_by,
    loggedById: row.logged_by_id,
    createdAt: row.created_at,
    businessDate: row.business_date,
    value: Math.round(row.quantity * row.unit_cost),
  };
}

const WASTE_SELECT = `
  SELECT w.*,w.rowid AS sequence,ii.name,ii.sku,ii.unit,ii.unit_cost FROM waste_log w JOIN inventory_items ii ON ii.id = w.inventory_item_id`;

export function getWasteEntry(id: string): WasteEntry | null {
  const row = get<Parameters<typeof mapWaste>[0]>(`${WASTE_SELECT} WHERE w.id = ?`, id);
  return row ? mapWaste(row) : null;
}

export function getWaste(filter: { from?: string; to?: string; reason?: string; itemId?: string; limit?: number; sellableOnly?: boolean; before?: WasteCursor } = {}): WasteEntry[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.sellableOnly) clauses.push("ii.tracking_mode='sellable'");
  if (filter.before) {
    clauses.push("(w.created_at < ? OR (w.created_at = ? AND w.rowid < ?))");
    params.push(filter.before.createdAt, filter.before.createdAt, filter.before.sequence);
  }
  if (filter.from) {
    clauses.push("COALESCE(w.business_date, substr(w.created_at, 1, 10)) >= ?");
    params.push(filter.from);
  }
  if (filter.to) {
    clauses.push("COALESCE(w.business_date, substr(w.created_at, 1, 10)) <= ?");
    params.push(filter.to);
  }
  if (filter.reason && filter.reason !== "all") {
    clauses.push("w.reason = ?");
    params.push(filter.reason);
  }
  if (filter.itemId) {
    clauses.push("w.inventory_item_id = ?");
    params.push(filter.itemId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return all<Parameters<typeof mapWaste>[0]>(
    `${WASTE_SELECT} ${where} ORDER BY w.created_at DESC,w.rowid DESC LIMIT ?`,
    ...params,
    filter.limit ?? 500,
  ).map(mapWaste);
}

export function wasteSection(before?: WasteCursor): WasteSectionData {
  return tx(() => {
    const rows = getWaste({ sellableOnly: true, before, limit: 51 });
    const entries = rows.slice(0, 50), last = entries.at(-1);
    return {
      items: getInventoryItems().filter(item => item.availablePieces > 0).map(({ id, name, sku, saleMode, packSize, availablePieces, currentStock }) => ({ id, name, sku, saleMode, packSize, availablePieces, currentStock })),
      entries,
      nextCursor: rows.length > 50 && last ? { createdAt: last.createdAt, sequence: last.sequence } : null,
      serverTime: Date.now(),
    };
  });
}

export function wasteSummary(from: string, to: string) {
  const entries = getWaste({ from, to });
  const byReason = new Map<string, { quantity: number; value: number; count: number }>();
  for (const entry of entries) {
    const bucket = byReason.get(entry.reason) ?? { quantity: 0, value: 0, count: 0 };
    bucket.quantity += entry.quantity;
    bucket.value += entry.value;
    bucket.count += 1;
    byReason.set(entry.reason, bucket);
  }
  return {
    entries: entries.length,
    totalValue: entries.reduce((sum, entry) => sum + entry.value, 0),
    byReason: [...byReason.entries()].map(([reason, bucket]) => ({ reason, ...bucket })).sort((a, b) => b.value - a.value),
    topItems: topBy(entries.map((entry) => ({ key: entry.itemName, value: entry.value })), 6),
  };
}

function topBy(rows: { key: string; value: number }[], limit: number) {
  const grouped = new Map<string, number>();
  for (const row of rows) grouped.set(row.key, (grouped.get(row.key) ?? 0) + row.value);
  return [...grouped.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value).slice(0, limit);
}

// ----------------------------------------------------------------- reconciliation
export function getCounts(filter: { date?: string; applied?: boolean; limit?: number } = {}): CountRecord[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.date) {
    clauses.push("c.business_date = ?");
    params.push(filter.date);
  }
  if (filter.applied !== undefined) {
    clauses.push("c.applied = ?");
    params.push(filter.applied ? 1 : 0);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return all<{
    id: string;
    inventory_item_id: string;
    name: string;
    unit: string;
    unit_cost: number;
    expected: number;
    counted: number;
    variance: number;
    counted_by: string;
    applied: number;
    created_at: string;
    business_date: string | null;
  }>(
    `SELECT c.*, ii.name, ii.unit, ii.unit_cost FROM inventory_counts c JOIN inventory_items ii ON ii.id = c.inventory_item_id
      ${where} ORDER BY c.created_at DESC LIMIT ?`,
    ...params,
    filter.limit ?? 300,
  ).map((row) => ({
    id: row.id,
    inventoryItemId: row.inventory_item_id,
    itemName: row.name,
    unit: row.unit,
    expected: row.expected,
    counted: row.counted,
    variance: round2(row.variance),
    countedBy: row.counted_by,
    applied: Boolean(row.applied),
    createdAt: row.created_at,
    businessDate: row.business_date,
    varianceValue: Math.round(row.variance * row.unit_cost),
  }));
}

/** Record a physical count against the system figure (does not move stock yet). */
export function createCount(input: { inventoryItemId: string; counted: number }, actor: SessionUser | null): CountRecord {
  const item = getInventoryItem(input.inventoryItemId);
  if (!item) throw notFound("Inventory item not found");
  const counted = whole(Number(input.counted), "Counted pieces");
  if (item.trackingMode !== "sellable") throw badRequest("Only sellable stock can be counted");
  if (!Number.isFinite(counted) || counted < 0) throw badRequest("Counted quantity must be zero or more");
  const id = uuid();
  run(
    `INSERT INTO inventory_counts (id, inventory_item_id, expected, counted, variance, counted_by, applied, created_at, business_date)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    id,
    item.id,
    item.currentStock,
    counted,
    round2(counted - item.currentStock),
    actor?.name ?? "system",
    nowStamp(),
    businessDateNow(),
  );
  return getCounts({ limit: 1 }).find((row) => row.id === id) ?? getCounts({ limit: 50 }).find((row) => row.id === id)!;
}

/** Post a counted variance to stock and the ledger. */
export function applyCount(countId: string, actor: SessionUser | null): CountRecord {
  const row = get<{ id: string; inventory_item_id: string; variance: number; applied: number; counted: number; expected: number }>(
    "SELECT * FROM inventory_counts WHERE id = ?",
    countId,
  );
  if (!row) throw notFound("Count not found");
  if (row.applied) throw badRequest("That count has already been posted");
  tx(() => {
    const current = getInventoryItem(row.inventory_item_id)!;
    if (current.currentStock !== row.expected) throw badRequest("Stock changed since this count. Record a fresh count before posting.");
    if (row.variance) adjustStock(row.inventory_item_id, row.variance, "count", actor, countId);
    run("UPDATE inventory_counts SET applied = 1 WHERE id = ?", countId);
  });
  audit(actor, "inventory.reconcile", "inventory_item", row.inventory_item_id, `variance ${row.variance} posted`);
  return getCounts({ limit: 100 }).find((entry) => entry.id === countId)!;
}

/** Suggested count sheet: high-value and high-variance items first. */
export function suggestedCountSheet(limit = 12): { id: string; name: string; unit: string; currentStock: number; value: number; reason: string }[] {
  const items = getInventoryItems();
  return items
    .map((item) => ({
      id: item.id,
      name: item.name,
      unit: item.unit,
      currentStock: item.currentStock,
      value: item.stockValue,
      reason: item.health === "out" ? "Out of stock" : item.health === "low" ? "Below reorder point" : "High value",
      score: (item.health === "out" ? 1000 : 0) + item.stockValue,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Stock on hand at the start of a business date, for reconciliation reports. */
export function openingStockOn(date: string): { itemId: string; name: string; opening: number; movements: number }[] {
  const since = shiftDate(date, 0);
  return all<{ id: string; name: string; current_stock: number; movement: number | null }>(
    `SELECT ii.id, ii.name, ii.current_stock,
            (SELECT COALESCE(SUM(it.delta), 0) FROM inventory_transactions it
              WHERE it.inventory_item_id = ii.id AND substr(it.created_at, 1, 10) >= ?) AS movement
       FROM inventory_items ii WHERE ii.is_active = 1 AND ii.tracking_mode = 'sellable' ORDER BY ii.name`,
    since,
  ).map((row) => ({
    itemId: row.id,
    name: row.name,
    opening: round2(row.current_stock - Number(row.movement ?? 0)),
    movements: round2(Number(row.movement ?? 0)),
  }));
}

export function lowStockAlerts(): InventoryItem[] {
  return getInventoryItems().filter((item) => item.health === "out" || item.health === "low");
}

export { effectiveThreshold, isLowStock, stockValue, formatQuantity, today };
