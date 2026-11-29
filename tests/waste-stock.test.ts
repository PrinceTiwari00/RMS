import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { all, db, get, migrate, resetConnection, run, scalar, uuid, withTenant } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createInventoryItem, getInventoryItem, getWaste, getWasteEntry, logWaste, receiveStock, updateInventoryItem, wasteSection } from "@/server/inventory";
import { signInWithPin } from "@/server/staff";
import { createMenuItem } from "@/server/menu";
import { setStockLink } from "@/server/sellable-stock";
import { addLine, createStaffOrder, sendToKitchen } from "@/server/orders";
import { dispatch } from "@/server/router";
import "@/server/routes/inventory";
import type { SessionUser } from "@/types";
import type { StockSaleMode } from "@/domain/stock-receipt";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-waste-stock-"));
process.env.RMS_DB_PATH = path.join(directory, "restaurant.db");
let admin: SessionUser;
beforeAll(() => { seedIfEmpty(); migrate(); admin = signInWithPin("1357", false).user; });
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });

function stock(mode: StockSaleMode = "both", pieces = 63, packSize = 12) {
  const item = createInventoryItem({ name: "Waste test water", sku: uuid() }, admin);
  if (pieces) receiveStock(item.id, { saleMode: mode, ...(mode === "packed" ? { packets: pieces / packSize } : { pieces }), ...(mode !== "piece" ? { packSize } : {}) }, admin);
  return getInventoryItem(item.id)!;
}
const count = (id: string) => Number(scalar("SELECT COUNT(*) FROM waste_log WHERE inventory_item_id=?", id));
const wasteLedger = (id: string) => Number(scalar("SELECT COALESCE(SUM(delta),0) FROM inventory_transactions WHERE inventory_item_id=? AND reason='waste'", id));
async function request(url: string, body?: Record<string, unknown>, user: SessionUser | null = admin, method = body ? "POST" : "GET") {
  const [path, search] = url.split("?");
  const result = await dispatch({ method, segments: path.split("/"), query: new URLSearchParams(search), body: body ?? {}, user });
  if (result.kind === "no-match") throw new Error("No registered route");
  return result.response;
}

describe("unit-aware Waste & Count", () => {
  it("filters zero stock, inactive items and unavailable reservations from the selector", () => {
    const zero = stock("piece", 0), available = stock("piece", 8), inactive = stock("piece", 3);
    run("UPDATE inventory_items SET is_active=0 WHERE id=?", inactive.id);
    const ids = wasteSection().items.map(item => item.id);
    expect(ids).toContain(available.id);
    expect(ids).not.toContain(zero.id);
    expect(ids).not.toContain(inactive.id);
    expect(() => logWaste({ inventoryItemId: zero.id, quantity: 1 }, admin)).toThrow(/only 0 pieces available/);
    expect(() => logWaste({ inventoryItemId: inactive.id, quantity: 1 }, admin)).toThrow(/active/);
    expect(() => logWaste({ inventoryItemId: "missing", quantity: 1 }, admin)).toThrow(/not found/);
    expect(count(zero.id)).toBe(0);
  });

  it("deducts pieces and stores item, SKU, unit, note, timestamp and user snapshots", () => {
    const item = stock("piece", 10);
    const entry = logWaste({ inventoryItemId: item.id, quantity: 3, unit: "piece", notes: "  Broken packaging  " }, admin);
    expect(getInventoryItem(item.id)?.availablePieces).toBe(7);
    expect(entry).toMatchObject({ itemName: item.name, sku: item.sku, quantity: 3, enteredQuantity: 3, saleUnit: "piece", unit: "pieces", notes: "Broken packaging", loggedBy: admin.name, loggedById: admin.id });
    expect(entry.createdAt).toBeTruthy();
    expect(wasteLedger(item.id)).toBe(-3);
    expect(get("SELECT reference_id FROM inventory_transactions WHERE reason='waste' AND inventory_item_id=?", item.id)).toMatchObject({ reference_id: entry.id });
    expect(count(item.id)).toBe(1);
  });

  it("deducts complete packs using the configured conversion", () => {
    const item = stock("packed", 60, 12);
    const entry = logWaste({ inventoryItemId: item.id, quantity: 2, unit: "packet", packSize: 12 }, admin);
    expect(entry).toMatchObject({ quantity: 24, enteredQuantity: 2, saleUnit: "packet", packSizeSnapshot: 12, notes: "" });
    expect(getInventoryItem(item.id)?.currentStock).toBe(36);
    expect(wasteLedger(item.id)).toBe(-24);
  });

  it("deducts packs and pieces from the same balance without losing the remainder", () => {
    const item = stock("both", 63, 12);
    logWaste({ inventoryItemId: item.id, quantity: 2, unit: "packet" }, admin);
    expect(getInventoryItem(item.id)).toMatchObject({ currentStock: 39, fullPackets: 3, loosePieces: 3 });
    logWaste({ inventoryItemId: item.id, quantity: 3, unit: "piece" }, admin);
    expect(getInventoryItem(item.id)).toMatchObject({ currentStock: 36, fullPackets: 3, loosePieces: 0 });
    expect(wasteLedger(item.id)).toBe(-27);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid quantity %s without creating history or changing stock", quantity => {
    const item = stock("piece", 10);
    expect(() => logWaste({ inventoryItemId: item.id, quantity }, admin)).toThrow(/whole number/);
    expect(getInventoryItem(item.id)?.currentStock).toBe(10);
    expect(count(item.id)).toBe(0);
    expect(wasteLedger(item.id)).toBe(0);
  });

  it("enforces piece-only and packed-only modes on the backend", () => {
    const piece = stock("piece", 24), packed = stock("packed", 24);
    expect(() => logWaste({ inventoryItemId: piece.id, quantity: 1, unit: "packet" }, admin)).toThrow(/choose pieces/);
    expect(() => logWaste({ inventoryItemId: packed.id, quantity: 1, unit: "piece" }, admin)).toThrow(/complete packs/);
    expect(() => logWaste({ inventoryItemId: packed.id, quantity: 0.5, unit: "packet" }, admin)).toThrow(/whole number/);
    expect(() => logWaste({ inventoryItemId: piece.id, quantity: 1, unit: "box" }, admin)).toThrow(/sale mode/);
    expect(getInventoryItem(piece.id)?.currentStock).toBe(24);
    expect(getInventoryItem(packed.id)?.currentStock).toBe(24);
  });

  it("rejects insufficient stock, an invalid stored conversion, stale pack size and overflow", () => {
    const item = stock("both", 20);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 2, unit: "packet" }, admin)).toThrow(/only 20 pieces/);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 21 }, admin)).toThrow(/available/);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 1, unit: "packet", packSize: 6 }, admin)).toThrow(/Pack size changed/);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: Number.MAX_SAFE_INTEGER, unit: "packet" }, admin)).toThrow(/Equivalent waste pieces/);
    run("UPDATE inventory_items SET pack_size=0 WHERE id=?", item.id);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 1, unit: "packet" }, admin)).toThrow(/Pieces per pack/);
    expect(count(item.id)).toBe(0);
    expect(getInventoryItem(item.id)?.currentStock).toBe(20);
  });

  it("rechecks stock when saving, including reservations, and leaves confirmed order deduction intact", () => {
    const item = stock("piece", 10), menu = createMenuItem({ name: "Reserved waste stock", price: 100, course: "drink" });
    setStockLink(item.id, menu.id, "piece", admin);
    const order = createStaffOrder({ channel: "takeout" }, admin);
    addLine(order.id, { menuItemId: menu.id, quantity: 8 }, admin);
    expect(getInventoryItem(item.id)?.availablePieces).toBe(2);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 3 }, admin)).toThrow(/reserved/);
    logWaste({ inventoryItemId: item.id, quantity: 2 }, admin);
    expect(wasteSection().items.some(row => row.id === item.id)).toBe(false);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 1 }, admin)).toThrow(/only 0 pieces/);
    sendToKitchen(order.id, admin);
    expect(getInventoryItem(item.id)?.currentStock).toBe(0);
  });

  it("serializes competing waste requests so only available stock can be removed", async () => {
    const item = stock("piece", 10);
    const results = await Promise.all([1, 2].map(() => request("inventory/waste", { inventoryItemId: item.id, quantity: 6, unit: "piece", requestId: uuid() })));
    expect(results.map(result => result.status).sort()).toEqual([201, 400]);
    expect(getInventoryItem(item.id)?.currentStock).toBe(4);
    expect(count(item.id)).toBe(1);
    expect(wasteLedger(item.id)).toBe(-6);
  });

  it("composes safely with simultaneous regular stock addition", async () => {
    const item = stock("piece", 10);
    const results = await Promise.all([
      request("inventory/waste", { inventoryItemId: item.id, quantity: 4, requestId: uuid() }),
      request(`inventory/items/${item.id}/receive`, { saleMode: "piece", pieces: 2 }),
    ]);
    expect(results.map(result => result.status)).toEqual([201, 200]);
    expect(getInventoryItem(item.id)?.currentStock).toBe(8);
    expect(wasteLedger(item.id)).toBe(-4);
  });

  it("replays a duplicate submission once and rejects reuse with different details", async () => {
    const item = stock("piece", 10), body = { inventoryItemId: item.id, quantity: 4, requestId: uuid() };
    const results = await Promise.all([1, 2].map(() => request("inventory/waste", body)));
    expect(results.map(result => result.status)).toEqual([201, 201]);
    const a = await results[0].json(), b = await results[1].json();
    expect(a.entry.id).toBe(b.entry.id);
    expect(a.item.availablePieces).toBe(6);
    expect(count(item.id)).toBe(1);
    expect((await request("inventory/waste", { ...body, quantity: 3 })).status).toBe(409);
    expect(getInventoryItem(item.id)?.currentStock).toBe(6);
  });

  it("rolls back stock, waste, ledger, audit and retry record when a write fails", () => {
    const item = stock("piece", 10), requestId = uuid();
    db().exec("CREATE TEMP TRIGGER fail_waste_audit BEFORE INSERT ON audit_log WHEN NEW.action='inventory.waste' BEGIN SELECT RAISE(ABORT,'Waste audit unavailable'); END");
    try { expect(() => logWaste({ inventoryItemId: item.id, quantity: 4, requestId }, admin)).toThrow(/Waste audit unavailable/); }
    finally { db().exec("DROP TRIGGER fail_waste_audit"); }
    expect(getInventoryItem(item.id)?.currentStock).toBe(10);
    expect(count(item.id)).toBe(0);
    expect(wasteLedger(item.id)).toBe(0);
    expect(scalar("SELECT COUNT(*) FROM order_requests WHERE request_id=?", requestId)).toBe(0);
    expect(scalar("SELECT COUNT(*) FROM audit_log WHERE entity_id=? AND action='inventory.waste'", item.id)).toBe(0);
  });

  it("preserves snapshots after item edits, conversion changes and deactivation", () => {
    const item = stock("both", 63);
    const entry = logWaste({ inventoryItemId: item.id, quantity: 2, unit: "packet", notes: "Expired item" }, admin);
    updateInventoryItem(item.id, { name: "Renamed water", sku: uuid() }, admin);
    receiveStock(item.id, { saleMode: "both", pieces: 1, packSize: 6 }, admin);
    updateInventoryItem(item.id, { isActive: false }, admin);
    expect(getWasteEntry(entry.id)).toMatchObject({ itemName: item.name, sku: item.sku, enteredQuantity: 2, quantity: 24, packSizeSnapshot: 12, notes: "Expired item" });
    expect(wasteSection().entries.some(row => row.id === entry.id)).toBe(true);
  });

  it("retains the legacy waste endpoint and base-unit totals", async () => {
    const item = stock("both", 60);
    const result = await request("waste", { inventoryItemId: item.id, quantity: 2, unit: "packet", reason: "expired" });
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({ quantity: 24, enteredQuantity: 2, saleUnit: "packet", reason: "expired" });
    expect(getWaste({ itemId: item.id })[0].quantity).toBe(24);
    expect(getInventoryItem(item.id)?.currentStock).toBe(36);
  });

  it("requires waste permission and exposes no history-edit or delete route", async () => {
    const item = stock("piece", 10), denied = { ...admin, permissions: [] };
    expect((await request("inventory/waste", undefined, null)).status).toBe(401);
    expect((await request("inventory/waste", undefined, denied)).status).toBe(403);
    expect((await request("inventory/waste", { inventoryItemId: item.id, quantity: 1 }, denied)).status).toBe(403);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 1 }, null)).toThrow(/permission/);
    const entry = logWaste({ inventoryItemId: item.id, quantity: 1 }, admin);
    for (const method of ["PATCH", "DELETE"]) {
      const result = await dispatch({ method, segments: ["inventory", "waste", entry.id], query: new URLSearchParams(), body: {}, user: admin });
      expect(result.kind).toBe("no-match");
    }
    expect(count(item.id)).toBe(1);
  });

  it("paginates permanent history newest first without losing entries when new waste arrives", () => {
    const item = stock("piece", 100), ids: string[] = [];
    for (let i = 0; i < 55; i++) ids.push(logWaste({ inventoryItemId: item.id, quantity: 1 }, admin).id);
    const page = wasteSection();
    expect(page.entries).toHaveLength(50);
    expect(page.nextCursor).toBeTruthy();
    expect(page.entries.map(entry => entry.id)).toEqual(ids.slice(5).reverse());
    logWaste({ inventoryItemId: item.id, quantity: 1 }, admin);
    const older = wasteSection(page.nextCursor!);
    expect(older.entries.slice(0, 5).map(entry => entry.id)).toEqual(ids.slice(0, 5).reverse());
    expect(new Set([...page.entries, ...older.entries].map(entry => entry.id)).size).toBe(page.entries.length + older.entries.length);
  });

  it("migrates legacy waste safely and preserves original base quantity and unit", () => {
    withTenant({ tenantId: "legacy-waste", dbPath: path.join(directory, "legacy.db") }, () => {
      migrate();
      const item = createInventoryItem({ name: "Legacy item", sku: "LEGACY-WASTE" }, admin);
      db().exec("DROP INDEX idx_waste_bdate; DROP INDEX idx_waste_created; DROP TABLE waste_log; CREATE TABLE waste_log(id TEXT PRIMARY KEY,inventory_item_id TEXT,quantity REAL,reason TEXT,notes TEXT,logged_by TEXT,created_at TEXT,business_date TEXT)");
      run("INSERT INTO waste_log VALUES (?,?,?,?,?,?,?,?)", "legacy", item.id, 2, "expired", "Legacy note", "Previous staff", "2026-01-01 08:00:00", "2026-01-01");
      migrate(); migrate();
      expect(getWasteEntry("legacy")).toMatchObject({ quantity: 2, enteredQuantity: 2, saleUnit: null, packSizeSnapshot: null, sku: "LEGACY-WASTE", itemName: "Legacy item", notes: "Legacy note", loggedBy: "Previous staff" });
      updateInventoryItem(item.id, { name: "Changed after migration", sku: "CHANGED-LEGACY" }, admin);
      expect(getWasteEntry("legacy")).toMatchObject({ itemName: "Legacy item", sku: "LEGACY-WASTE" });
      expect(count(item.id)).toBe(1);
      expect(getInventoryItem(item.id)?.currentStock).toBe(0);
    });
  });

  it("isolates restaurants and persists stock and waste history after a database reconnect", () => {
    const item = stock("both", 63), entry = logWaste({ inventoryItemId: item.id, quantity: 2, unit: "packet" }, admin);
    withTenant({ tenantId: "other-waste", dbPath: path.join(directory, "other.db") }, () => {
      migrate();
      expect(getWasteEntry(entry.id)).toBeNull();
      expect(() => logWaste({ inventoryItemId: item.id, quantity: 1 }, admin)).toThrow(/not found/);
    });
    resetConnection(); migrate();
    expect(getWasteEntry(entry.id)).toEqual(entry);
    expect(getInventoryItem(item.id)?.currentStock).toBe(39);
    expect(all("PRAGMA foreign_key_check")).toHaveLength(0);
    expect(scalar("PRAGMA integrity_check")).toBe("ok");
  });
});
