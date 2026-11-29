import { all, get, run, tx, uuid } from "@/db/client";
import { can } from "@/domain/permissions";
import { businessDateNow, nowStamp } from "@/domain/time";
import { adjustmentNumber, adjustmentPreview, adjustmentReason } from "@/domain/stock-adjustment";
import { audit } from "@/server/audit";
import { getInventoryItem } from "@/server/inventory";
import { orderRequest } from "@/server/order-requests";
import { badRequest, conflict, forbidden, notFound } from "@/server/router";
import type { SessionUser } from "@/types";
import type { AdjustmentCursor, AdjustmentInput, AdjustmentResult, AdjustmentSection, StockAdjustment } from "@/types/stock-adjustment";

function requireAdmin(actor: SessionUser | null) {
  if (!actor || !can(actor.permissions, "admin.inventory")) throw forbidden("Inventory administrator permission is required");
  return actor;
}
const SELECT = `SELECT id,rowid AS sequence,inventory_item_id AS "inventoryItemId",item_name AS "itemName",sku,
  previous_quantity AS "previousQuantity",new_quantity AS "newQuantity",difference,unit,entered_quantity AS "enteredQuantity",
  sale_unit AS "saleUnit",pack_size_snapshot AS "packSizeSnapshot",previous_stock AS "previousStock",new_stock AS "newStock",
  reserved_pieces AS "reservedPieces",reason,actor_id AS "actorId",actor_name AS "actorName",created_at AS "createdAt",audit_id AS "auditId" FROM inventory_adjustments`;

export function stockAdjustmentSection(actor: SessionUser | null, before?: AdjustmentCursor): AdjustmentSection {
  requireAdmin(actor);
  return tx(() => {
    const rows = before
      ? all<StockAdjustment>(`${SELECT} WHERE created_at < ? OR (created_at = ? AND rowid < ?) ORDER BY created_at DESC,rowid DESC LIMIT 51`, before.createdAt, before.createdAt, before.sequence)
      : all<StockAdjustment>(`${SELECT} ORDER BY created_at DESC,rowid DESC LIMIT 51`);
    const entries = rows.slice(0, 50), last = entries.at(-1);
    return {
      items: all<{ id: string }>("SELECT id FROM inventory_items WHERE tracking_mode='sellable' ORDER BY name,sku,id").map(row => {
        const { id, name, sku, saleMode, packSize, currentStock, availablePieces, reservedPieces, isActive } = getInventoryItem(row.id)!;
        return { id, name, sku, saleMode, packSize, currentStock, availablePieces, reservedPieces, isActive };
      }),
      entries, nextCursor: rows.length > 50 && last ? { createdAt: last.createdAt, sequence: last.sequence } : null, serverTime: Date.now(),
    };
  });
}

export function setAvailableStock(itemId: string, input: AdjustmentInput, actor: SessionUser | null): AdjustmentResult {
  const admin = requireAdmin(actor);
  let reason: string, expectedStock: number, expectedAvailable: number;
  try {
    reason = adjustmentReason(input.reason);
    expectedStock = adjustmentNumber(input.expectedStock, "Previous stock");
    expectedAvailable = adjustmentNumber(input.expectedAvailable, "Previous available quantity");
  } catch (error) { throw badRequest((error as Error).message); }
  if (input.requestId !== undefined && (typeof input.requestId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(input.requestId))) throw badRequest("Invalid adjustment request ID");
  const details = { itemId, quantity: input.quantity, unit: input.unit, reason, expectedStock, expectedAvailable, packSize: input.packSize };
  const adjustment = orderRequest(`manual-stock-adjustment:${admin.id}`, input.requestId as string | undefined, details, () => {
    const item = getInventoryItem(itemId);
    if (!item) throw notFound("Inventory item not found");
    if (item.trackingMode !== "sellable") throw badRequest("Choose a sellable stock item");
    if (item.currentStock !== expectedStock || item.availablePieces !== expectedAvailable) throw conflict("Stock changed on another screen. Review the current quantity and save again");
    let preview: ReturnType<typeof adjustmentPreview>;
    try { preview = adjustmentPreview(item, input.quantity, input.unit); }
    catch (error) { throw badRequest((error as Error).message); }
    if (preview.saleUnit === "packet" && input.packSize !== item.packSize) throw conflict("Pack size changed. Review the conversion and save again");
    if (!preview.difference) throw badRequest("New quantity is the same as the current available quantity");
    const id = uuid(), stamp = nowStamp();
    if (!run("UPDATE inventory_items SET current_stock=? WHERE id=? AND current_stock=?", preview.newStock, itemId, expectedStock).changes) throw conflict("Stock changed. Review the current quantity and save again");
    const record = {
      inventoryItemId: itemId, itemName: item.name, sku: item.sku, previousQuantity: item.availablePieces,
      newQuantity: preview.newQuantity, difference: preview.difference, unit: "pieces", enteredQuantity: preview.enteredQuantity,
      saleUnit: preview.saleUnit, packSizeSnapshot: preview.packSize, previousStock: item.currentStock, newStock: preview.newStock,
      reservedPieces: item.reservedPieces, reason, actorId: admin.id, actorName: admin.name, createdAt: stamp,
    };
    const auditId = audit(admin, "inventory.manual_adjustment", "inventory_item", itemId, JSON.stringify({ adjustmentId: id, ...record }));
    run(`INSERT INTO inventory_adjustments (id,inventory_item_id,item_name,sku,previous_quantity,new_quantity,difference,unit,entered_quantity,sale_unit,pack_size_snapshot,previous_stock,new_stock,reserved_pieces,reason,actor_id,actor_name,created_at,audit_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id,itemId,item.name,item.sku,item.availablePieces,preview.newQuantity,preview.difference,"pieces",preview.enteredQuantity,preview.saleUnit,preview.packSize,item.currentStock,preview.newStock,item.reservedPieces,reason,admin.id,admin.name,stamp,auditId);
    run(`INSERT INTO inventory_transactions (id,inventory_item_id,delta,reason,reference_id,actor,created_at,business_date)
      VALUES (?,?,?,'adjustment',?,?,?,?)`, uuid(),itemId,preview.difference,id,admin.name,stamp,businessDateNow());
    return get<StockAdjustment>(`${SELECT} WHERE id=?`, id)!;
  });
  return { adjustment, item: getInventoryItem(itemId)!, serverTime: Date.now() };
}
