/**
 * Database bootstrap.
 *
 * Kept separate from `db/client` on purpose: `seed.ts` imports the client, so
 * putting the seeding call inside the client would create an import cycle. Both
 * the API entrypoint and server components call `ensureDatabase()` before
 * touching a table.
 *
 * Since the platform layer exists, "boot" means three things:
 *   1. create/migrate the control-plane database (registry + platform accounts),
 *   2. ensure a platform account exists (demo seed, or env-provided credentials),
 *   3. in demo mode, ensure the sample restaurant and its demo tenant database.
 *
 * The legacy single-store database is still migrated so a production install can
 * use the original `/setup` flow without any platform account.
 */
import { db, get, controlGet, isPostgres, migrate, migrateControl, pgPing, withTenant } from "@/db/client";
import { ensurePlatformBootstrap } from "@/server/platform";
import { ensureDemoTenant, listTenants, tenantScope } from "@/server/tenant";
import { isDemoMode, isProduction, validateProductionEnvironment } from "@/lib/session";
import { startAttendancePoller } from "@/server/attendance-poller";

let ready = false;

export function ensureDatabase(): void {
  if (ready) return;
  validateProductionEnvironment();
  migrateControl();
  ensurePlatformBootstrap();
  // The legacy/single-store file is still schema-migrated so `/setup` and the
  // original deployment path keep working.
  migrate();
  // Demo identities are opt-in development data, never a production recovery
  // mechanism. Production restaurants are created by a platform admin.
  if (isDemoMode()) {
    ensureDemoTenant();
  }
  // Existing tenants need additive schema/permission migrations on restart too;
  // provisioning is not the only path that can open a restaurant database.
  for (const tenant of listTenants({ includeSuspended: true })) {
    withTenant(tenantScope(tenant), migrate);
  }
  if (isProduction()) {
    // Refuse a reused demo volume instead of silently exposing known accounts.
    // Never automatically delete databases: an operator must preserve real records.
    const demoOwner = controlGet("SELECT id FROM platform_users WHERE email = ? AND is_active = 1", "owner@rms.local");
    const hasDemoData = () => Boolean(get("SELECT value FROM settings WHERE key = 'seed_version' AND value LIKE 'rms-demo%'") );
    if (demoOwner || hasDemoData() || listTenants().some((tenant) => withTenant(tenantScope(tenant), hasDemoData))) {
      throw new Error("Demo data detected. Back up this volume and provision a clean production data directory before serving clients.");
    }
  }
  // Touch the handle so a permissions, path, or connection problem fails during
  // boot rather than halfway through the first query.
  if (isPostgres()) pgPing();
  else db();
  ready = true;
  startAttendancePoller();
}

/** True once this process has opened, migrated and seeded the databases. */
export function isDatabaseReady(): boolean {
  return ready;
}
