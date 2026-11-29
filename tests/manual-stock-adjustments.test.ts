import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { all, db, get, migrate, resetConnection, run, scalar, uuid, withTenant } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createInventoryItem, getInventoryItem, receiveStock, updateInventoryItem } from "@/server/inventory";
import { setAvailableStock, stockAdjustmentSection } from "@/server/stock-adjustments";
import { signInWithPin } from "@/server/staff";
import { createMenuItem } from "@/server/menu";
import { setStockLink } from "@/server/sellable-stock";
import { addLine, createStaffOrder, sendToKitchen } from "@/server/orders";
import { dispatch } from "@/server/router";
import "@/server/routes/inventory";
import "@/server/routes/stock-adjustments";
import type { SessionUser } from "@/types";
import type { StockSaleMode } from "@/domain/stock-receipt";
import type { AdjustmentInput } from "@/types/stock-adjustment";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-manual-stock-"));
process.env.RMS_DB_PATH = path.join(directory, "restaurant.db");
let admin: SessionUser;
beforeAll(() => { seedIfEmpty(); migrate(); admin = signInWithPin("1357", false).user; });
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });

function stock(mode: StockSaleMode = "piece", pieces = 100, packSize = 12) {
  const item = createInventoryItem({ name: "Correction water", sku: uuid() }, admin);
  if (pieces) receiveStock(item.id, { saleMode: mode, ...(mode === "packed" ? { packets: pieces / packSize } : { pieces }), ...(mode === "piece" ? {} : { packSize }) }, admin);
  return getInventoryItem(item.id)!;
}
function input(itemId: string, quantity: unknown, unit = "piece", extra: AdjustmentInput = {}): AdjustmentInput {
  const item = getInventoryItem(itemId)!;
  return { quantity, unit, reason: "Physical stock count correction", expectedStock: item.currentStock, expectedAvailable: item.availablePieces,
    ...(unit === "packet" ? { packSize: item.packSize } : {}), ...extra };
}
const count = (id: string) => Number(scalar("SELECT COUNT(*) FROM inventory_adjustments WHERE inventory_item_id=?", id));
const auditCount = (id: string) => Number(scalar("SELECT COUNT(*) FROM audit_log WHERE action='inventory.manual_adjustment' AND entity_id=?", id));
async function request(url: string, body?: Record<string, unknown>, user: SessionUser | null = admin, method = body ? "POST" : "GET") {
  const [pathname, query] = url.split("?");
  const result = await dispatch({ method, segments: pathname.split("/"), query: new URLSearchParams(query), body: body ?? {}, user });
  if (result.kind === "no-match") throw new Error("Expected adjustment route");
  return result.response;
}

describe("administrator manual stock correction", () => {
  it("sets the available total downward and records complete, linked audit snapshots", () => {
    const item = stock(), result = setAvailableStock(item.id, input(item.id, 85, "piece", { reason: "  Physical stock count correction  " }), admin);
    expect(result.item).toMatchObject({ id: item.id, currentStock: 85, availablePieces: 85 });
    expect(result.adjustment).toMatchObject({ inventoryItemId: item.id, itemName: item.name, sku: item.sku, previousQuantity: 100, newQuantity: 85, difference: -15, unit: "pieces", enteredQuantity: 85, saleUnit: "piece", previousStock: 100, newStock: 85, reason: "Physical stock count correction", actorId: admin.id, actorName: admin.name });
    expect(result.adjustment.createdAt).toBeTruthy();
    const audit = get<{ detail: string; actor_id: string }>("SELECT detail,actor_id FROM audit_log WHERE id=?", result.adjustment.auditId)!;
    expect(audit.actor_id).toBe(admin.id);
    expect(JSON.parse(audit.detail)).toMatchObject({ previousQuantity: 100, newQuantity: 85, difference: -15, sku: item.sku, adjustmentId: result.adjustment.id });
    expect(get("SELECT delta,reference_id FROM inventory_transactions WHERE reason='adjustment' AND inventory_item_id=?", item.id)).toMatchObject({ delta: -15, reference_id: result.adjustment.id });
    expect(count(item.id)).toBe(1);
    expect(auditCount(item.id)).toBe(1);
  });

  it("increases existing stock and supports correction of a zero-stock item", () => {
    const item = stock("piece", 0);
    expect(stockAdjustmentSection(admin).items.some(row => row.id === item.id)).toBe(true);
    const beforeItems = scalar("SELECT COUNT(*) FROM inventory_items");
    expect(setAvailableStock(item.id, input(item.id, 25), admin).adjustment).toMatchObject({ previousQuantity: 0, newQuantity: 25, difference: 25 });
    expect(setAvailableStock(item.id, input(item.id, 40), admin).item.currentStock).toBe(40);
    expect(scalar("SELECT COUNT(*) FROM inventory_items")).toBe(beforeItems);
    expect(scalar("SELECT SUM(delta) FROM inventory_transactions WHERE inventory_item_id=?", item.id)).toBe(40);
  });

  it("allows a correction to zero but rejects a quantity that makes no change", () => {
    const item = stock();
    expect(setAvailableStock(item.id, input(item.id, 0), admin).item.availablePieces).toBe(0);
    expect(() => setAvailableStock(item.id, input(item.id, 0), admin)).toThrow(/same as/);
    expect(count(item.id)).toBe(1);
  });

  it.each([undefined, "", "   ", "\n\t", "\u200b\u200d", 123])("requires a written reason: %j", reason => {
    const item = stock();
    expect(() => setAvailableStock(item.id, input(item.id, 85, "piece", { reason }), admin)).toThrow(/written reason/);
    expect(getInventoryItem(item.id)?.currentStock).toBe(100);
    expect(count(item.id)).toBe(0);
    expect(auditCount(item.id)).toBe(0);
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "", null, true])("rejects invalid new quantity: %j", quantity => {
    const item = stock();
    expect(() => setAvailableStock(item.id, input(item.id, quantity), admin)).toThrow(/New quantity/);
    expect(getInventoryItem(item.id)?.currentStock).toBe(100);
    expect(count(item.id)).toBe(0);
  });

  it("uses stored pack conversion and enforces configured sale modes", () => {
    const packed = stock("packed", 60);
    const result = setAvailableStock(packed.id, input(packed.id, 4, "packet"), admin);
    expect(result.item.currentStock).toBe(48);
    expect(result.adjustment).toMatchObject({ previousQuantity: 60, newQuantity: 48, difference: -12, enteredQuantity: 4, saleUnit: "packet", packSizeSnapshot: 12 });
    expect(() => setAvailableStock(packed.id, input(packed.id, 40), admin)).toThrow(/complete packs/);
    const piece = stock();
    expect(() => setAvailableStock(piece.id, input(piece.id, 2, "packet"), admin)).toThrow(/choose pieces/);
    const both = stock("both", 63);
    expect(setAvailableStock(both.id, input(both.id, 5, "packet"), admin).item.currentStock).toBe(60);
    expect(setAvailableStock(both.id, input(both.id, 63), admin).item).toMatchObject({ currentStock: 63, fullPackets: 5, loosePieces: 3 });
  });

  it("rejects stale balances, stale conversion and unsupported converted totals", () => {
    const item = stock("both", 60), stale = input(item.id, 40);
    receiveStock(item.id, { saleMode: "both", pieces: 1, packSize: 12 }, admin);
    expect(() => setAvailableStock(item.id, stale, admin)).toThrow(/another screen/);
    expect(() => setAvailableStock(item.id, input(item.id, 3, "packet", { packSize: 6 }), admin)).toThrow(/Pack size changed/);
    expect(() => setAvailableStock(item.id, input(item.id, Number.MAX_SAFE_INTEGER, "packet"), admin)).toThrow(/Equivalent new pieces/);
    expect(() => setAvailableStock(item.id, { ...input(item.id, 5), expectedStock: undefined }, admin)).toThrow(/Previous stock/);
    expect(count(item.id)).toBe(0);
  });

  it("sets the requested available balance while preserving existing reservations and order confirmation", () => {
    const item = stock("piece", 10), menu = createMenuItem({ name: "Reserved correction item", price: 100, course: "drink" });
    setStockLink(item.id, menu.id, "piece", admin);
    const order = createStaffOrder({ channel: "takeout" }, admin);
    const stale = input(item.id, 0);
    addLine(order.id, { menuItemId: menu.id, quantity: 8 }, admin);
    expect(() => setAvailableStock(item.id, stale, admin)).toThrow(/another screen/);
    const result = setAvailableStock(item.id, input(item.id, 0), admin);
    expect(result.item).toMatchObject({ currentStock: 8, reservedPieces: 8, availablePieces: 0 });
    expect(result.adjustment).toMatchObject({ previousQuantity: 2, newQuantity: 0, difference: -2, previousStock: 10, newStock: 8, reservedPieces: 8 });
    sendToKitchen(order.id, admin);
    expect(getInventoryItem(item.id)?.currentStock).toBe(0);
    expect(stockAdjustmentSection(admin).entries.find(entry => entry.id === result.adjustment.id)?.newStock).toBe(8);
  });

  it.each(["audit", "history", "ledger"])("rolls back the correction when %s writing fails", failure => {
    const item = stock(), requestId = uuid();
    const trigger = failure === "audit" ? "BEFORE INSERT ON audit_log WHEN NEW.action='inventory.manual_adjustment'" : failure === "history" ? "BEFORE INSERT ON inventory_adjustments" : "BEFORE INSERT ON inventory_transactions WHEN NEW.reason='adjustment'";
    db().exec(`CREATE TEMP TRIGGER fail_manual_adjustment ${trigger} BEGIN SELECT RAISE(ABORT,'Test adjustment failure'); END`);
    try { expect(() => setAvailableStock(item.id, input(item.id, 85, "piece", { requestId }), admin)).toThrow(/Test adjustment failure/); }
    finally { db().exec("DROP TRIGGER fail_manual_adjustment"); }
    expect(getInventoryItem(item.id)?.currentStock).toBe(100);
    expect(count(item.id)).toBe(0);
    expect(auditCount(item.id)).toBe(0);
    expect(scalar("SELECT COUNT(*) FROM inventory_transactions WHERE inventory_item_id=? AND reason='adjustment'", item.id)).toBe(0);
    expect(scalar("SELECT COUNT(*) FROM order_requests WHERE request_id=?", requestId)).toBe(0);
  });

  it("prevents two screens from overwriting each other's corrections", async () => {
    const item = stock(), initial = input(item.id, 85);
    const results = await Promise.all([85, 90].map(quantity => request("inventory/adjustments", { inventoryItemId: item.id, ...initial, quantity, requestId: uuid() })));
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect(count(item.id)).toBe(1);
    expect(auditCount(item.id)).toBe(1);
  });

  it("deduplicates repeated submissions and rejects a retry key reused for different details", async () => {
    const item = stock(), body = { inventoryItemId: item.id, ...input(item.id, 85, "piece", { requestId: uuid() }) };
    const results = await Promise.all([1, 2].map(() => request("inventory/adjustments", body)));
    expect(results.map(result => result.status)).toEqual([201, 201]);
    expect((await results[0].json()).adjustment.id).toBe((await results[1].json()).adjustment.id);
    expect((await request("inventory/adjustments", { ...body, quantity: 80 })).status).toBe(409);
    expect(count(item.id)).toBe(1);
    expect(auditCount(item.id)).toBe(1);
  });

  it("protects both adjustment endpoints and history with the existing administrator permission", async () => {
    const item = stock(), denied: SessionUser = { ...admin, role: "server", permissions: ["pos.open", "admin.waste"] };
    expect((await request("inventory/adjustments", undefined, null)).status).toBe(401);
    expect((await request("inventory/adjustments", undefined, denied)).status).toBe(403);
    for (const url of ["inventory/adjustments", `inventory/items/${item.id}/adjust`]) expect((await request(url, { inventoryItemId: item.id, ...input(item.id, 85) }, denied)).status).toBe(403);
    expect(() => setAvailableStock(item.id, input(item.id, 85), denied)).toThrow(/administrator permission/);
    expect(() => stockAdjustmentSection(denied)).toThrow(/administrator permission/);
    expect((await request(`inventory/items/${item.id}/adjust`, { delta: -15 })).status).toBe(400);
    const response = await request(`inventory/items/${item.id}/adjust`, { ...input(item.id, 85) });
    expect(response.status).toBe(200);
    expect((await response.json()).adjustment.newQuantity).toBe(85);
    expect(count(item.id)).toBe(1);
  });

  it("preserves old snapshots after another correction, item edits, conversion changes and deactivation", () => {
    const item = stock("both", 60), first = setAvailableStock(item.id, input(item.id, 4, "packet"), admin).adjustment;
    setAvailableStock(item.id, input(item.id, 40), admin);
    updateInventoryItem(item.id, { name: "Renamed correction item", sku: uuid() }, admin);
    receiveStock(item.id, { saleMode: "both", pieces: 1, packSize: 6 }, admin);
    updateInventoryItem(item.id, { isActive: false }, admin);
    expect(stockAdjustmentSection(admin).entries.find(entry => entry.id === first.id)).toEqual(first);
    expect(stockAdjustmentSection(admin).items.find(row => row.id === item.id)?.isActive).toBe(false);
    expect(setAvailableStock(item.id, input(item.id, 5), admin).item).toMatchObject({ availablePieces: 5, isActive: false });
    expect(stockAdjustmentSection(admin).entries.find(entry => entry.id === first.id)).toEqual(first);
    expect(count(item.id)).toBe(3);
  });

  it("provides permanent newest-first history without edit or delete endpoints", async () => {
    const item = stock("piece", 0), ids: string[] = [];
    for (let quantity = 1; quantity <= 55; quantity++) ids.push(setAvailableStock(item.id, input(item.id, quantity), admin).adjustment.id);
    const first = stockAdjustmentSection(admin);
    expect(first.entries.map(entry => entry.id)).toEqual(ids.slice(5).reverse());
    expect(first.nextCursor).toBeTruthy();
    setAvailableStock(item.id, input(item.id, 100), admin);
    const older = stockAdjustmentSection(admin, first.nextCursor!);
    expect(older.entries.slice(0, 5).map(entry => entry.id)).toEqual(ids.slice(0, 5).reverse());
    for (const method of ["PATCH", "DELETE"]) {
      const result = await dispatch({ method, segments: ["inventory", "adjustments", ids[0]], query: new URLSearchParams(), body: {}, user: admin });
      expect(result.kind).toBe("no-match");
    }
    expect(count(item.id)).toBe(56);
  });

  it("leaves normal receiving unchanged and does not label it as a manual correction", () => {
    const item = stock("piece", 0);
    receiveStock(item.id, { saleMode: "piece", pieces: 40 }, admin);
    receiveStock(item.id, { saleMode: "piece", pieces: 24 }, admin);
    expect(getInventoryItem(item.id)?.currentStock).toBe(64);
    expect(count(item.id)).toBe(0);
    expect(auditCount(item.id)).toBe(0);
  });

  it("isolates restaurants, safely migrates older databases and persists the stock and audit after reconnect", () => {
    const item = stock(), result = setAvailableStock(item.id, input(item.id, 85), admin), missingInput = input(item.id, 80);
    withTenant({ tenantId: "other-adjustments", dbPath: path.join(directory, "other.db") }, () => {
      migrate();
      expect(stockAdjustmentSection(admin).entries).toHaveLength(0);
      expect(() => setAvailableStock(item.id, missingInput, admin)).toThrow(/not found/);
      const legacy = createInventoryItem({ name: "Legacy preserved", sku: "LEGACY-ADJUSTMENT" }, admin);
      receiveStock(legacy.id, { saleMode: "piece", pieces: 10 }, admin);
      const before = JSON.stringify(all("SELECT * FROM inventory_items ORDER BY id"));
      db().exec("DROP TABLE inventory_adjustments");
      migrate(); migrate();
      expect(JSON.stringify(all("SELECT * FROM inventory_items ORDER BY id"))).toBe(before);
      expect(stockAdjustmentSection(admin).entries).toHaveLength(0);
    });
    resetConnection(); migrate();
    expect(getInventoryItem(item.id)?.currentStock).toBe(85);
    expect(stockAdjustmentSection(admin).entries.find(entry => entry.id === result.adjustment.id)).toEqual(result.adjustment);
    expect(get("SELECT id FROM audit_log WHERE id=?", result.adjustment.auditId)).toBeTruthy();
    expect(all("PRAGMA foreign_key_check")).toHaveLength(0);
    expect(scalar("PRAGMA integrity_check")).toBe("ok");
  });
});
