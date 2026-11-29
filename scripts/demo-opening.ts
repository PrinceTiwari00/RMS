import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

if (process.env.RMS_ENV !== "demo" || process.env.NODE_ENV === "production" || process.env.RMS_ALLOW_RESET !== "1") {
  throw new Error("Use RMS_ENV=demo and RMS_ALLOW_RESET=1 to explicitly prepare the demo opening day. Stop the demo server first.");
}
const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const dataRoot = path.resolve(root, process.env.RMS_DEMO_DATA_DIR || "data-demo");
if (dataRoot === root || !dataRoot.startsWith(root + path.sep)) throw new Error("The demo directory must be a dedicated subdirectory of this project.");
const controlPath = path.join(dataRoot, "control.db");
if (!fs.existsSync(controlPath)) throw new Error("Run npm run dev:demo once to create the demo workspace first.");
process.env.RMS_DATA_DIR = dataRoot;
process.env.RMS_CONTROL_DB_PATH = controlPath;
process.env.RMS_DB_PATH = path.join(dataRoot, "rms.db");

const { db, get, all, withTenant, resetConnection } = await import("@/db/client");
const { getTenantByCode, tenantScope } = await import("@/server/tenant");
const { prepareDemoOpeningDay } = await import("@/db/demo-opening");
try {
  const tenant = getTenantByCode("terai-kitchen");
  if (!tenant) throw new Error("The named demo restaurant terai-kitchen was not found.");
  const scope = tenantScope(tenant);
  const target = path.resolve(scope.dbPath);
  if (!target.startsWith(dataRoot + path.sep) || !fs.existsSync(target)) throw new Error("The demo tenant database is outside its dedicated directory or is missing.");
  withTenant(scope, () => {
    const marker = get<{ value: string }>("SELECT value FROM settings WHERE key = 'seed_version'")?.value;
    if (!marker?.startsWith("rms-demo")) throw new Error("This restaurant is not marked as demo data.");
    const backupDirectory = path.join(dataRoot, "backups");
    fs.mkdirSync(backupDirectory, { recursive: true });
    const backupFile = path.join(backupDirectory, `before-opening-${Date.now()}.db`);
    db().prepare("VACUUM INTO ?").run(backupFile);
    const snapshot = new DatabaseSync(backupFile, { readOnly: true });
    try {
      const check = snapshot.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      if (check.integrity_check !== "ok") throw new Error("Backup verification failed; demo was not changed.");
    } finally { snapshot.close(); }
    const summary = prepareDemoOpeningDay();
    if (all("PRAGMA foreign_key_check").length) throw new Error("Demo foreign-key verification failed.");
    console.log(JSON.stringify({ restaurant: tenant.code, backupFile, ...summary }, null, 2));
  });
} finally { resetConnection(); }
