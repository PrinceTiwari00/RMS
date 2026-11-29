import { afterAll, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-migration-"));
process.env.RMS_DATA_DIR = directory;
process.env.RMS_DB_PATH = path.join(directory, "legacy.db");
process.env.RMS_CONTROL_DB_PATH = path.join(directory, "control.db");
process.env.RMS_ENV = "production";
process.env.RMS_SECRET_KEY = "test-only-migration-secret-0123456789abcdef";
const { all, db, get, migrateControl, resetConnection, run, withTenant, controlRun } = await import("@/db/client");
const { createTenant, tenantScope, tenantAdminPinMatches } = await import("@/server/tenant");
const { ensureDatabase } = await import("@/db/boot");
afterAll(() => { resetConnection(); fs.rmSync(directory, { recursive: true, force: true }); });

it("upgrades existing active and suspended restaurants on boot without replacing their setup", () => {
  migrateControl();
  const tenants = ["open-store", "paused-store"].map((code) => createTenant({ name: code, code, adminName: "Store manager", adminPin: "642810", starter: "blank", plan: "pro" }).tenant);
  controlRun("UPDATE tenants SET status='suspended' WHERE id=?", tenants[1].id);
  const columns = ["picked_up_at", "picked_up_by", "served_at", "served_by"];
  for (const tenant of tenants) withTenant(tenantScope(tenant), () => {
    for (const column of columns) db().exec(`ALTER TABLE order_items DROP COLUMN ${column}`);
    run("DELETE FROM role_permissions WHERE permission='pos.serve'");
    run("DELETE FROM settings WHERE key='migration.food_pickup_permission'");
  });
  ensureDatabase();
  for (const tenant of tenants) {
    withTenant(tenantScope(tenant), () => {
      const migrated = all<{ name: string }>("PRAGMA table_info(order_items)").map((column) => column.name);
      expect(columns.every((column) => migrated.includes(column))).toBe(true);
      expect(get("SELECT role_id FROM role_permissions JOIN roles r ON r.id=role_id WHERE r.name='server' AND permission='pos.serve'")).toBeTruthy();
      expect(all("SELECT id FROM employees")).toHaveLength(1);
      expect(all("SELECT id FROM orders")).toHaveLength(0);
    });
    expect(tenantAdminPinMatches(tenant, "642810")).toBe(true);
  }
});
