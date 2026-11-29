import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

if (process.env.RMS_ENV !== "demo") throw new Error("This setup only runs with RMS_ENV=demo.");
const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const directory = path.resolve(root, process.env.RMS_DEMO_DATA_DIR || "data-demo");
if (!directory.startsWith(root + path.sep)) throw new Error("The demo directory must be inside this project.");
process.env.RMS_DATA_DIR = directory;
process.env.RMS_CONTROL_DB_PATH = path.join(directory, "control.db");
process.env.RMS_DB_PATH = path.join(directory, "rms.db");
if (!fs.existsSync(process.env.RMS_CONTROL_DB_PATH)) throw new Error("Create the local demo first.");
const { db, get, all, migrate, withTenant, resetConnection } = await import("@/db/client");
const { getTenantByCode, tenantScope } = await import("@/server/tenant");
const { configureDemoSellableStock } = await import("@/db/demo-sellable-stock");
try {
  const tenant = getTenantByCode("terai-kitchen");
  if (!tenant) throw new Error("The terai-kitchen demo was not found.");
  const scope = tenantScope(tenant);
  if (!path.resolve(scope.dbPath).startsWith(directory + path.sep) || !fs.existsSync(scope.dbPath)) throw new Error("Invalid demo database path.");
  withTenant(scope, () => {
    if (!get<{ value: string }>("SELECT value FROM settings WHERE key='seed_version'")?.value.startsWith("rms-demo")) throw new Error("The selected database is not demo data.");
    const snapshots = ["orders", "order_items", "payments", "employees", "table_guests"].map(table => ({ table, count: Number(get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n ?? 0) }));
    const backupDirectory = path.join(directory, "backups");
    fs.mkdirSync(backupDirectory, { recursive: true });
    const backupFile = path.join(backupDirectory, `before-sellable-stock-${Date.now()}.db`);
    db().prepare("VACUUM INTO ?").run(backupFile);
    const backup = new DatabaseSync(backupFile, { readOnly: true });
    try { if ((backup.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check !== "ok") throw new Error("Backup integrity check failed"); }
    finally { backup.close(); }
    migrate();
    const result = configureDemoSellableStock();
    for (const snapshot of snapshots) if (Number(get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${snapshot.table}`)?.n ?? 0) !== snapshot.count) throw new Error(`Unexpected change in ${snapshot.table}`);
    if (all("PRAGMA foreign_key_check").length) throw new Error("Foreign-key check failed");
    console.log(JSON.stringify({ ...result, backupFile, preserved: snapshots, sellableStock: all("SELECT name,current_stock,pack_size FROM inventory_items WHERE tracking_mode='sellable'") }, null, 2));
  });
} finally { resetConnection(); }
