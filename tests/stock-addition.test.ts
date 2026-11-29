import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { all, db, get, migrate, resetConnection, run, scalar, uuid, withTenant } from "@/db/client";
import { createInventoryItem, getInventoryItem, receiveStock } from "@/server/inventory";
import { createMenuItem, getMenu } from "@/server/menu";
import { setStockLink, stockLink } from "@/server/sellable-stock";
import { addLine, createStaffOrder } from "@/server/orders";
import { signInWithPin } from "@/server/staff";
import { seedIfEmpty } from "@/db/seed";
import { dispatch } from "@/server/router";
import "@/server/routes/inventory";
import type { SessionUser } from "@/types";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-stock-addition-"));
process.env.RMS_DB_PATH = path.join(directory, "restaurant.db");
let admin: SessionUser;
beforeAll(() => { seedIfEmpty(); admin = signInWithPin("1357", false).user; });
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });
const item = () => createInventoryItem({ name: "Stock receipt item", sku: uuid() }, admin);
const ledgerTotal = (id: string) => Number(scalar("SELECT COALESCE(SUM(delta),0) FROM inventory_transactions WHERE inventory_item_id=?", id));

describe("add stock with sale modes", () => {
  it("adds pieces to existing stock instead of replacing it", () => {
    const stock = item();
    const first = receiveStock(stock.id, { saleMode: "piece", pieces: 40 }, admin);
    const second = receiveStock(stock.id, { saleMode: "piece", pieces: 24 }, admin);
    expect(first.item).toMatchObject({ currentStock: 40, availablePieces: 40, saleMode: "piece" });
    expect(second).toMatchObject({ previousStock: 40, previousAvailable: 40, piecesAdded: 24 });
    expect(second.item.currentStock).toBe(64);
    expect(ledgerTotal(stock.id)).toBe(64);
    expect(all("SELECT id FROM inventory_transactions WHERE inventory_item_id=?", stock.id)).toHaveLength(2);
  });

  it("adds full packs using the saved piece conversion", () => {
    const stock = item();
    const result = receiveStock(stock.id, { saleMode: "packed", packets: 5, packSize: 12 }, admin);
    expect(result.piecesAdded).toBe(60);
    expect(result.item).toMatchObject({ currentStock: 60, availablePieces: 60, packSize: 12, fullPackets: 5, loosePieces: 0, saleMode: "packed" });
  });

  it("adds 5 packs plus 3 pieces as 63 pieces and preserves remainders on repeated additions", () => {
    const stock = item(), input = { saleMode: "both", packets: 5, pieces: 3, packSize: 12 };
    expect(receiveStock(stock.id, input, admin).item).toMatchObject({ currentStock: 63, fullPackets: 5, loosePieces: 3, saleMode: "both" });
    expect(receiveStock(stock.id, input, admin).item).toMatchObject({ currentStock: 126, fullPackets: 10, loosePieces: 6 });
    expect(receiveStock(stock.id, { saleMode: "both", pieces: 1, packSize: 12 }, admin).item.currentStock).toBe(127);
    expect(receiveStock(stock.id, { saleMode: "both", packets: 1, packSize: 12 }, admin).item.currentStock).toBe(139);
    expect(ledgerTotal(stock.id)).toBe(139);
    expect(scalar("SELECT COUNT(*) FROM inventory_items WHERE id=?", stock.id)).toBe(1);
    const audit = get<{ detail: string }>("SELECT detail FROM audit_log WHERE action='inventory.receive' AND entity_id=? ORDER BY rowid LIMIT 1", stock.id)!;
    expect(JSON.parse(audit.detail)).toMatchObject({ packets: 5, pieces: 3, packSize: 12, piecesAdded: 63, previousStock: 0, newStock: 63 });
  });

  it.each([
    { saleMode: "unknown", pieces: 1 },
    { saleMode: "piece", pieces: 0 }, { saleMode: "piece", pieces: -1 },
    { saleMode: "piece", pieces: 1.5 }, { saleMode: "piece", pieces: "" },
    { saleMode: "piece", pieces: null }, { saleMode: "piece", pieces: true },
    { saleMode: "piece", pieces: 1, packets: 1 },
    { saleMode: "packed", packets: 1, pieces: 1, packSize: 12 },
    { saleMode: "packed", packets: -1, packSize: 12 },
    { saleMode: "packed", packets: 1.5, packSize: 12 },
    { saleMode: "packed", packets: 1 },
    { saleMode: "packed", packets: 1, packSize: 0 },
    { saleMode: "both", pieces: 1, packSize: -2 },
    { saleMode: "both", pieces: 1, packSize: 1.5 },
    { saleMode: "both", pieces: 1, packSize: "" },
    { saleMode: "both", pieces: 1, packSize: null },
    { saleMode: "both", pieces: 1, packSize: true },
    { saleMode: "packed", packets: Number.MAX_SAFE_INTEGER, packSize: 2 },
  ])("rejects invalid receipts atomically: %j", input => {
    const stock = item();
    expect(() => receiveStock(stock.id, input, admin)).toThrow();
    expect(getInventoryItem(stock.id)).toMatchObject({ currentStock: 0, saleMode: "both", packSize: 1 });
    expect(ledgerTotal(stock.id)).toBe(0);
    expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='inventory.receive' AND entity_id=?", stock.id)).toBe(0);
  });

  it("blocks overflowing totals without overwriting existing stock", () => {
    const stock = item();
    receiveStock(stock.id, { saleMode: "piece", pieces: Number.MAX_SAFE_INTEGER }, admin);
    expect(() => receiveStock(stock.id, { saleMode: "piece", pieces: 1 }, admin)).toThrow("Resulting stock");
    expect(getInventoryItem(stock.id)?.currentStock).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("rolls back mode, conversion, stock and ledger together if audit writing fails", () => {
    const stock = item();
    db().exec("CREATE TRIGGER fail_receive_audit BEFORE INSERT ON audit_log WHEN NEW.action='inventory.receive' BEGIN SELECT RAISE(ABORT,'Audit unavailable'); END");
    try {
      expect(() => receiveStock(stock.id, { saleMode: "packed", packets: 2, packSize: 12 }, admin)).toThrow("Audit unavailable");
      expect(getInventoryItem(stock.id)).toMatchObject({ currentStock: 0, saleMode: "both", packSize: 1 });
      expect(ledgerTotal(stock.id)).toBe(0);
      expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='inventory.adjust' AND entity_id=?", stock.id)).toBe(0);
    } finally { db().exec("DROP TRIGGER fail_receive_audit"); }
  });

  it("rejects a conversion that would overflow a linked pack's stored cost", () => {
    const stock = item();
    run("UPDATE inventory_items SET unit_cost=2500 WHERE id=?", stock.id);
    const packet = createMenuItem({ name: "Cost-safe pack", price: 10000 });
    setStockLink(stock.id, packet.id, "packet", admin);
    expect(() => receiveStock(stock.id, { saleMode: "both", pieces: 1, packSize: Number.MAX_SAFE_INTEGER }, admin)).toThrow("Pack cost");
    expect(getInventoryItem(stock.id)).toMatchObject({ currentStock: 0, packSize: 1 });
    expect(stockLink(packet.id)?.units_per_sale).toBe(1);
    expect(ledgerTotal(stock.id)).toBe(0);
  });

  it("enforces sale modes in menu availability, link validation and direct backend sales", () => {
    const stock = item();
    receiveStock(stock.id, { saleMode: "both", packets: 5, pieces: 3, packSize: 12 }, admin);
    const piece = createMenuItem({ name: "Receipt single", price: 1000 });
    const packet = createMenuItem({ name: "Receipt pack", price: 10000 });
    setStockLink(stock.id, piece.id, "piece", admin); setStockLink(stock.id, packet.id, "packet", admin);
    const ticket = createStaffOrder({ guests: 1, channel: "takeout" }, admin);
    const oldLine = addLine(ticket.id, { menuItemId: packet.id }, admin).items[0];
    receiveStock(stock.id, { saleMode: "piece", pieces: 1 }, admin);
    expect(getMenu().find(row => row.id === piece.id)?.isAvailable).toBe(true);
    expect(getMenu().find(row => row.id === packet.id)?.isAvailable).toBe(false);
    expect(() => addLine(ticket.id, { menuItemId: packet.id }, admin)).toThrow("selling unit is disabled");
    expect(() => setStockLink(stock.id, packet.id, "packet", admin)).toThrow("sale mode");
    receiveStock(stock.id, { saleMode: "packed", packets: 1, packSize: 24 }, admin);
    expect(getInventoryItem(stock.id)).toMatchObject({ currentStock: 88, availablePieces: 76, packSize: 24 });
    expect(stockLink(packet.id)?.units_per_sale).toBe(24);
    expect(scalar("SELECT stock_units_per_sale FROM order_items WHERE id=?", oldLine.id)).toBe(12);
    expect(getMenu().find(row => row.id === piece.id)?.isAvailable).toBe(false);
    expect(() => addLine(ticket.id, { menuItemId: piece.id }, admin)).toThrow("selling unit is disabled");
    const newLine = addLine(ticket.id, { menuItemId: packet.id }, admin).items.at(-1)!;
    expect(scalar("SELECT stock_units_per_sale FROM order_items WHERE id=?", newLine.id)).toBe(24);
    receiveStock(stock.id, { saleMode: "both", pieces: 1, packSize: 24 }, admin);
    expect(getMenu().filter(row => [piece.id, packet.id].includes(row.id)).every(row => row.isAvailable)).toBe(true);
  });

  it("enforces Piece/Packed restrictions even when a pack contains only one piece", () => {
    const stock = item();
    receiveStock(stock.id, { saleMode: "both", packets: 10, packSize: 1 }, admin);
    const packet = createMenuItem({ name: "One-piece pack", price: 1000 });setStockLink(stock.id, packet.id, "packet", admin);
    receiveStock(stock.id, { saleMode: "piece", pieces: 1 }, admin);
    const ticket = createStaffOrder({ guests: 1, channel: "takeout" }, admin);
    expect(() => addLine(ticket.id, { menuItemId: packet.id }, admin)).toThrow("selling unit is disabled");
  });

  it("keeps configured modes after reopening the database and repeated migrations", () => {
    const stock = item();receiveStock(stock.id, { saleMode: "packed", packets: 3, packSize: 7 }, admin);
    resetConnection();migrate();migrate();
    expect(getInventoryItem(stock.id)).toMatchObject({ currentStock: 21, packSize: 7, saleMode: "packed" });
    expect(ledgerTotal(stock.id)).toBe(21);
  });

  it("adds the mode column safely to an older store without changing balances or movements", () => {
    withTenant({ tenantId: "older-store", dbPath: path.join(directory, "older.db") }, () => {
      migrate();
      run("DELETE FROM settings WHERE key='migration.inventory_sale_modes'");
      db().exec("ALTER TABLE inventory_items DROP COLUMN sale_mode");
      run("INSERT INTO inventory_items (id,name,sku,current_stock,pack_size,tracking_mode) VALUES ('old','Old item','OLD',40,12,'sellable')");
      migrate();migrate();
      expect(getInventoryItem("old")).toMatchObject({ currentStock: 40, packSize: 12, saleMode: "both" });
      expect(ledgerTotal("old")).toBe(0);
      expect(db().prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      expect(db().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    });
  });

  it("requires inventory permissions and supports existing receipts without a mode field", async () => {
    const stock = item();
    const input = { method: "POST", segments: ["inventory", "items", stock.id, "receive"], query: new URLSearchParams(), body: { packets: 2, pieces: 3 } };
    const denied = await dispatch({ ...input, user: { ...admin, permissions: [] } });
    expect(denied.kind !== "no-match" && denied.response.status).toBe(403);
    const result = await dispatch({ ...input, user: admin });
    expect(result.kind !== "no-match" && result.response.status).toBe(200);
    expect(getInventoryItem(stock.id)?.currentStock).toBe(5);
  });
});
