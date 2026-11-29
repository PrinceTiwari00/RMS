/** Drafts reserve pieces. Confirmation posts stock once; settlement has a compatibility fallback. */
import { all, get, run, tx, uuid } from "@/db/client";
import { badRequest, notFound } from "@/server/router";
import { audit } from "@/server/audit";
import { businessDateNow, nowStamp } from "@/domain/time";
import type { SessionUser } from "@/types";
import { allowsStockSale, type StockSaleMode } from "@/domain/stock-receipt";

export function whole(value: number, label: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum) throw badRequest(`${label} must be a whole number of ${minimum} or more`);
  return value;
}

export function reservedPieces(itemId: string, exceptLineId = ""): number {
  return Number(get<{ quantity: number }>(
    `SELECT COALESCE(SUM(oi.quantity * oi.stock_units_per_sale),0) AS quantity
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.stock_item_id = ? AND oi.id <> ? AND oi.is_void = 0
        AND oi.stock_deducted = 0 AND o.status IN ('open','sent')`, itemId, exceptLineId,
  )?.quantity ?? 0);
}

export function stockBalance(itemId: string) {
  const item = get<{ current_stock: number; is_active: number; tracking_mode: string; name: string; sale_mode: StockSaleMode }>("SELECT * FROM inventory_items WHERE id = ?", itemId);
  if (!item) throw notFound("Stock item not found");
  const reserved = reservedPieces(itemId);
  return { ...item, reserved, available: Math.max(0, item.current_stock - reserved) };
}

export function assertStock(itemId: string | null, unitsPerSale: number, quantity: number, exceptLineId = "", saleUnit?: string) {
  if (!itemId) return;
  const item = stockBalance(itemId);
  if (!item.is_active || item.tracking_mode !== "sellable") throw badRequest(`${item.name} is no longer available for sale`);
  if (saleUnit && !allowsStockSale(item.sale_mode, saleUnit)) throw badRequest(`${item.name}: this selling unit is disabled by the sale mode`);
  whole(unitsPerSale, "Pieces per sale", 1);
  whole(quantity, "Sale quantity", 1);
  const available = item.current_stock - reservedPieces(itemId, exceptLineId);
  if (quantity * unitsPerSale > available) throw badRequest(`${item.name}: only ${Math.max(0, available)} pieces available (${Math.floor(Math.max(0, available) / unitsPerSale)} of this sale size)`);
}

export function stockLink(menuItemId: string) {
  return get<{ inventory_item_id: string; units_per_sale: number; sale_unit: string }>("SELECT * FROM menu_stock_links WHERE menu_item_id = ?", menuItemId);
}

export function stockLinks(itemId: string) {
  return all<{ menuItemId: string; itemName: string; price: number; unitsPerSale: number; saleUnit: string }>(
    `SELECT l.menu_item_id AS "menuItemId", mi.name AS "itemName", mi.price,
       l.units_per_sale AS "unitsPerSale", l.sale_unit AS "saleUnit"
       FROM menu_stock_links l JOIN menu_items mi ON mi.id = l.menu_item_id WHERE l.inventory_item_id = ? ORDER BY mi.name`, itemId,
  );
}

export function setStockLink(itemId: string, menuItemId: string, saleUnit: string, actor: SessionUser | null) {
  const item = get<{ pack_size: number; tracking_mode: string; is_active: number; sale_mode: StockSaleMode }>("SELECT * FROM inventory_items WHERE id = ?", itemId);
  if (!item || item.tracking_mode !== "sellable" || !item.is_active) throw badRequest("Choose an active sellable stock item");
  if (!get("SELECT id FROM menu_items WHERE id = ?", menuItemId)) throw notFound("Menu item not found");
  if (!["piece", "packet"].includes(saleUnit)) throw badRequest("Choose piece or packet");
  if (!allowsStockSale(item.sale_mode, saleUnit)) throw badRequest("This selling unit is disabled by the stock item's sale mode");
  const units = saleUnit === "packet" ? whole(item.pack_size, "Pieces per packet", 1) : 1;
  const existing = stockLink(menuItemId);
  if (existing && existing.inventory_item_id !== itemId) throw badRequest("This menu item is linked to another stock item. Remove that link first.");
  run(`INSERT INTO menu_stock_links (menu_item_id, inventory_item_id, units_per_sale, sale_unit) VALUES (?, ?, ?, ?)
    ON CONFLICT(menu_item_id) DO UPDATE SET units_per_sale = excluded.units_per_sale, sale_unit = excluded.sale_unit`, menuItemId, itemId, units, saleUnit);
  run("UPDATE menu_items SET cost = (SELECT unit_cost * CAST(? AS NUMERIC) FROM inventory_items WHERE id = ?) WHERE id = ?", units, itemId, menuItemId);
  audit(actor, "inventory.link", "inventory_item", itemId, `${menuItemId}: ${units} pieces per ${saleUnit}`);
}

export function removeStockLink(itemId: string, menuItemId: string, actor: SessionUser | null) {
  run("DELETE FROM menu_stock_links WHERE inventory_item_id = ? AND menu_item_id = ?", itemId, menuItemId);
  audit(actor, "inventory.unlink", "inventory_item", itemId, menuItemId);
}

/** Frozen line conversions make subsequent menu/packet edits harmless. */
export function deductSellableStock(orderId: string, actor: SessionUser | null, lineIds?: string[]) {
  return tx(() => {
    const lines = all<{ id: string; stock_item_id: string; stock_units_per_sale: number; quantity: number }>(
      "SELECT * FROM order_items WHERE order_id = ? AND is_void = 0 AND stock_item_id IS NOT NULL AND stock_deducted = 0", orderId,
    ).filter(line => !lineIds || lineIds.includes(line.id));
    const totals = new Map<string, number>();
    for (const line of lines) totals.set(line.stock_item_id, whole((totals.get(line.stock_item_id) ?? 0) + whole(line.quantity * line.stock_units_per_sale, "Sale pieces", 1), "Order pieces", 1));
    for (const [itemId, units] of totals) {
      const item = stockBalance(itemId);
      const otherReservations = Number(get<{ n: number }>(`SELECT COALESCE(SUM(i.quantity*i.stock_units_per_sale),0) n FROM order_items i JOIN orders o ON o.id=i.order_id
        WHERE i.stock_item_id=? AND i.order_id<>? AND i.is_void=0 AND i.stock_deducted=0 AND o.status IN ('open','sent')`, itemId, orderId)?.n ?? 0);
      if (units > item.current_stock - otherReservations) throw badRequest(`${item.name}: insufficient stock; ${Math.max(0,item.current_stock-otherReservations)} pieces available`);
    }
    const entries: { itemId: string; name: string; delta: number }[] = [];
    for (const line of lines) {
      const item = get<{ name: string; current_stock: number }>("SELECT * FROM inventory_items WHERE id = ?", line.stock_item_id);
      const units = whole(line.quantity * line.stock_units_per_sale, "Sale pieces", 1);
      if (!item || item.current_stock < units) throw badRequest(`${item?.name ?? "Stock item"}: insufficient stock to settle this ticket`);
      if (!run("UPDATE inventory_items SET current_stock = current_stock - ? WHERE id = ? AND current_stock>=?", units, line.stock_item_id, units).changes) throw badRequest("Insufficient stock; refresh the order");
      run(`INSERT INTO inventory_transactions (id, inventory_item_id, delta, reason, reference_id, actor, created_at, business_date)
        VALUES (?, ?, ?, 'sale', ?, ?, ?, ?)`, uuid(), line.stock_item_id, -units, orderId, actor?.name ?? "system", nowStamp(), businessDateNow());
      run("UPDATE order_items SET stock_deducted = 1 WHERE id = ?", line.id);
      entries.push({ itemId: line.stock_item_id, name: item.name, delta: -units });
    }
    return { rows: entries.length, entries };
  });
}

/** Reverse or resize only a previously posted deduction; repeat cancellation cannot restore twice. */
export function resizePostedStock(lineId: string, quantity: number, actor: SessionUser | null) {
  return tx(() => {
    const line = get<{ stock_item_id: string | null; stock_deducted: number; quantity: number; stock_units_per_sale: number; order_id: string }>("SELECT * FROM order_items WHERE id=?", lineId);
    if (!line?.stock_item_id || !line.stock_deducted) return;
    const next = whole(quantity, "Sale quantity");
    const delta = (line.quantity-next)*line.stock_units_per_sale;
    if (!Number.isSafeInteger(delta)) throw badRequest("Stock correction is outside the supported range");
    const item = stockBalance(line.stock_item_id);
    if (delta < 0 && -delta > item.available) throw badRequest(`${item.name}: insufficient stock; ${item.available} pieces available`);
    if (delta) {
      whole(item.current_stock+delta,"Resulting stock");
      run("UPDATE inventory_items SET current_stock=current_stock+? WHERE id=?",delta,line.stock_item_id);
      run("INSERT INTO inventory_transactions (id,inventory_item_id,delta,reason,reference_id,actor,created_at,business_date) VALUES (?,?,?,'order_correction',?,?,?,?)",uuid(),line.stock_item_id,delta,line.order_id,actor?.name??"system",nowStamp(),businessDateNow());
    }
    if (!next) run("UPDATE order_items SET stock_deducted=0 WHERE id=?",lineId);
  });
}
