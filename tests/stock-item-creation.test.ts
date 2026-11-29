import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { all, db, get, migrate, resetConnection, run, scalar, withTenant } from "@/db/client";
import { createInventoryItem, getInventoryItem } from "@/server/inventory";
import { dispatch } from "@/server/router";
import "@/server/routes/inventory";
import type { SessionUser } from "@/types";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-add-item-"));
const databasePath = path.join(directory, "restaurant.db");
process.env.RMS_DB_PATH = databasePath;
const admin: SessionUser = { id: "item-admin", name: "Admin", initials: "AD", color: "#333333", role: "manager", roleTitle: "Manager", permissions: ["admin.inventory"] };
const request = (body: Record<string, unknown>, user: SessionUser | null = admin) => dispatch({ method: "POST", segments: ["inventory", "items"], query: new URLSearchParams(), body, user });
beforeAll(() => migrate());
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });

describe("minimal stock item creation", () => {
  it("persists trimmed name, normalized SKU, ID and timestamp with zero stock and no movements", () => {
    const item = createInventoryItem({ name: "  Bottled water  ", sku: "  water-001  " }, admin);
    expect(item).toMatchObject({ name: "Bottled water", sku: "WATER-001", currentStock: 0, availablePieces: 0, reservedPieces: 0, unitCost: 0 });
    expect(item.id).toMatch(/^[\da-f-]{36}$/i);
    expect(item.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/);
    expect(get("SELECT created_at FROM inventory_items WHERE id=?", item.id)?.created_at).toBe(item.createdAt);
    expect(scalar("SELECT COUNT(*) FROM inventory_transactions WHERE inventory_item_id=?", item.id)).toBe(0);
    expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='inventory.create' AND entity_id=?", item.id)).toBe(1);
    resetConnection();
    expect(getInventoryItem(item.id)).toMatchObject({ name: item.name, sku: item.sku, createdAt: item.createdAt, currentStock: 0 });
  });

  it.each([
    [{ sku: "A" }, "Item Name is required"],
    [{ name: " \t\n ", sku: "A" }, "Item Name is required"],
    [{ name: 123, sku: "A" }, "Item Name is required"],
  ])("rejects empty or invalid input without inserting anything: %j", (input, message) => {
    const count = scalar("SELECT COUNT(*) FROM inventory_items");
    expect(() => createInventoryItem(input, admin)).toThrow(message);
    expect(scalar("SELECT COUNT(*) FROM inventory_items")).toBe(count);
  });

  it("generates a readable code when none is supplied", () => {
    const water = createInventoryItem({ name: "  Sparkling Water 750ml  " }, admin);
    expect(water.sku).toBe("SPARKLING-001");
    // The same leading word gets the next free number rather than colliding.
    expect(createInventoryItem({ name: "Sparkling Water 1L", sku: "" }, admin).sku).toBe("SPARKLING-002");
    expect(createInventoryItem({ name: "Sparkling Water 2L", sku: "   " }, admin).sku).toBe("SPARKLING-003");
    // A caller that supplies a code still gets exactly that code.
    expect(createInventoryItem({ name: "Hand coded", sku: " my-code " }, admin).sku).toBe("MY-CODE");
    // Otherwise unusable names still get a short alphanumeric code of their own.
    expect(createInventoryItem({ name: "🍜 500ml" }, admin).sku).toBe("500ML-001");
    expect(createInventoryItem({ name: "🍜" }, admin).sku).toBe("ITEM-001");
  });

  it("rejects duplicate and repeated submissions including case and surrounding whitespace", () => {
    const before = scalar("SELECT COUNT(*) FROM inventory_items");
    const audits = scalar("SELECT COUNT(*) FROM audit_log WHERE action='inventory.create'");
    for (const sku of ["WATER-001", "water-001", " WATER-001 "]) {
      expect(() => createInventoryItem({ name: "Another name", sku }, admin)).toThrow("SKU / Item Code already exists");
    }
    expect(scalar("SELECT COUNT(*) FROM inventory_items")).toBe(before);
    // A rejected duplicate must not leave an audit trail behind.
    expect(scalar("SELECT COUNT(*) FROM audit_log WHERE action='inventory.create'")).toBe(audits);
  });

  it("enforces uniqueness in SQLite as well as the service", () => {
    expect(() => run("INSERT INTO inventory_items (id,name,sku) VALUES ('duplicate','Duplicate',' water-001 ')")).toThrow("SKU / Item Code already exists");
    const second = createInventoryItem({ name: "Second item", sku: "SECOND" }, admin);
    expect(() => run("UPDATE inventory_items SET sku='water-001' WHERE id=?", second.id)).toThrow("SKU / Item Code already exists");
    expect(getInventoryItem(second.id)?.sku).toBe("SECOND");
  });

  it("rolls back creation if its audit record cannot be saved", () => {
    db().exec("CREATE TRIGGER fail_item_audit BEFORE INSERT ON audit_log WHEN NEW.action='inventory.create' BEGIN SELECT RAISE(ABORT, 'Audit unavailable'); END");
    try {
      expect(() => createInventoryItem({ name: "Rollback", sku: "ROLLBACK" }, admin)).toThrow("Audit unavailable");
      expect(get("SELECT id FROM inventory_items WHERE sku='ROLLBACK'")).toBeUndefined();
    } finally { db().exec("DROP TRIGGER fail_item_audit"); }
  });

  it("checks role permissions and ignores stock or other extra creation fields", async () => {
    const anonymous = await request({ name: "Blocked", sku: "BLOCKED" }, null);
    expect(anonymous.kind !== "no-match" && anonymous.response.status).toBe(401);
    const denied = await request({ name: "Blocked", sku: "BLOCKED" }, { ...admin, permissions: [] });
    expect(denied.kind !== "no-match" && denied.response.status).toBe(403);
    const result = await request({ name: "API item", sku: "API-ITEM", currentStock: 100, unitCost: 999, vendorId: "ignored", packSize: 12 });
    expect(result.kind).toBe("handled");
    if (result.kind === "no-match") throw new Error("Missing creation route");
    expect(result.response.status).toBe(201);
    const item = await result.response.json();
    expect(item).toMatchObject({ currentStock: 0, availablePieces: 0, unitCost: 0, packSize: 1 });
    const repeated = await request({ name: "API item", sku: "API-ITEM" });
    expect(repeated.kind !== "no-match" && repeated.response.status).toBe(409);
  });

  it("safely migrates old records, even with historical duplicate or blank codes", () => {
    withTenant({ tenantId: "older-store", dbPath: path.join(directory, "older.db") }, () => {
      migrate();
      db().exec("DROP TRIGGER inventory_item_insert_validation; DROP TRIGGER inventory_item_sku_unique; DROP TRIGGER inventory_item_created_at; ALTER TABLE inventory_items DROP COLUMN created_at;");
      run("INSERT INTO inventory_items (id,name,sku,current_stock) VALUES ('old-a','Old A','dup',7),('old-b','Old B',' DUP ',9),('old-c','Old C','',3)");
      run("INSERT INTO audit_log (id,action,entity_type,entity_id,created_at) VALUES ('old-create','inventory.create','inventory_item','old-a','2024-01-02 03:04:05')");
      migrate();
      migrate();
      expect(all("SELECT id,sku,current_stock FROM inventory_items ORDER BY id")).toEqual([
        { id: "old-a", sku: "dup", current_stock: 7 }, { id: "old-b", sku: " DUP ", current_stock: 9 }, { id: "old-c", sku: "", current_stock: 3 },
      ]);
      expect(get("SELECT created_at FROM inventory_items WHERE id='old-a'")?.created_at).toBe("2024-01-02 03:04:05");
      expect(scalar("SELECT COUNT(*) FROM inventory_items WHERE created_at IS NULL OR created_at=''")).toBe(0);
      expect(() => createInventoryItem({ name: "New duplicate", sku: "dup" }, admin)).toThrow("already exists");
      const item = createInventoryItem({ name: "New item", sku: "NEW-UNIQUE" }, admin);
      expect(item.currentStock).toBe(0);
      expect(db().prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      expect(db().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    });
  });

  it("leaves the database consistent after validation and duplicate failures", () => {
    const persisted = new DatabaseSync(databasePath, { readOnly: true });
    expect(persisted.prepare("SELECT current_stock,created_at FROM inventory_items WHERE sku='API-ITEM'").get()).toMatchObject({ current_stock: 0, created_at: expect.any(String) });
    expect(persisted.prepare("SELECT COUNT(*) n FROM inventory_items WHERE trim(sku)=''").get()).toMatchObject({ n: 0 });
    expect(persisted.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
    expect(persisted.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    persisted.close();
  });
});
