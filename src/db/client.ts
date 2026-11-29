/**
 * SQLite access layer built on Node's native `node:sqlite` module.
 *
 * No ORM and no native compilation step: the driver ships with Node >= 22.5.
 * Every query goes through `all` / `get` / `run` so parameter normalisation
 * (booleans -> 0/1, Date -> ISO text, undefined -> NULL) happens in one place,
 * and `tx()` gives composable transactions via SAVEPOINTs.
 *
 * Multi-restaurant support: `withTenant()` puts a restaurant in an
 * AsyncLocalStorage scope, and `db()` then hands back that restaurant's own
 * SQLite file. Services keep writing plain SQL and stay tenant-agnostic, while
 * two restaurants can never see each other's rows because they are literally
 * different databases.
 */
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setClockSettingsReader } from "@/domain/time";
import { requiresPreparationByDefault } from "@/domain/preparation";
import {
  CONTROL_SCHEMA,
  databaseUrl,
  isPostgres,
  pgAll,
  pgDropSchema,
  pgExec,
  pgGet,
  pgMigrateControl,
  pgMigrateTenant,
  pgPing,
  pgReadClockSettings,
  pgResetAllSchemas,
  pgRun,
  pgSchemaBytes,
  pgSchemaExists,
  pgTx,
  schemaForScope,
  shutdownPgBridge,
} from "@/db/postgres";

export {
  databaseUrl,
  isPostgres,
  pgDropSchema,
  pgPing,
  pgResetAllSchemas,
  pgSchemaBytes,
  pgSchemaExists,
  schemaForScope,
};

export type SqlValue = string | number | bigint | null | Uint8Array;

/** Rows come back as null-prototype objects; widen them for ergonomics. */
export type Row = Record<string, unknown>;

export function uuid(): string {
  return randomUUID();
}

function normalize(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString().replace("T", " ").slice(0, 19);
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "string") return value;
  if (value instanceof Uint8Array) return value;
  return JSON.stringify(value);
}

function normalizeAll(params: unknown[]): SqlValue[] {
  return params.map(normalize);
}

/** Directory that holds the control plane and every restaurant's database. */
export function dataDir(): string {
  return process.env.RMS_DATA_DIR ?? path.join(process.cwd(), "data");
}

/** The legacy/single-store database path (also the tests' `:memory:` target). */
export function defaultDatabasePath(): string {
  const configured = process.env.RMS_DB_PATH;
  if (configured) return configured;
  return path.join(dataDir(), "rms.db");
}

/** The control-plane database: platform admins and the restaurant registry. */
export function controlDatabasePath(): string {
  return process.env.RMS_CONTROL_DB_PATH ?? path.join(dataDir(), "control.db");
}

export interface TenantScope {
  tenantId: string;
  /** Absolute path to this restaurant's SQLite file. */
  dbPath: string;
}

const tenantStorage = new AsyncLocalStorage<TenantScope>();

/**
 * Run `fn` with every `all`/`get`/`run`/`tx` call pointed at one restaurant's
 * database. Nested calls are allowed and simply keep the active scope.
 */
export function withTenant<T>(scope: TenantScope, fn: () => T): T {
  return tenantStorage.run(scope, fn);
}

/** The restaurant scope of the current async context, if any. */
export function currentTenantScope(): TenantScope | null {
  return tenantStorage.getStore() ?? null;
}

/** The database file that the current context reads and writes. */
export function activeDatabasePath(): string {
  return tenantStorage.getStore()?.dbPath ?? defaultDatabasePath();
}

function openDatabase(target: string): DatabaseSync {
  if (target !== ":memory:") {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  const db = new DatabaseSync(target);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

const globalForDb = globalThis as unknown as { __rmsDbs?: Map<string, DatabaseSync> };

function connections(): Map<string, DatabaseSync> {
  if (!globalForDb.__rmsDbs) globalForDb.__rmsDbs = new Map();
  return globalForDb.__rmsDbs;
}

/** Active PostgreSQL schema for the current async context. */
export function activePostgresSchema(): string {
  return schemaForScope(tenantStorage.getStore() ?? null);
}

// Read the active tenant's clock without opening a database during pure time calculations.
setClockSettingsReader(() => {
  if (isPostgres()) {
    return pgReadClockSettings(activePostgresSchema());
  }
  const connection = connections().get(activeDatabasePath());
  if (!connection) return null;
  try {
    const rows = connection.prepare("SELECT key,value FROM settings WHERE key IN ('time_zone','business_day_rollover')").all() as {key:string;value:string}[];
    const values = Object.fromEntries(rows.map(row => [row.key,row.value]));
    return { timeZone: values.time_zone, rolloverHour: values.business_day_rollover === undefined ? undefined : Number(values.business_day_rollover) };
  } catch { return null; }
});

function connectionFor(target: string): DatabaseSync {
  const cache = connections();
  const existing = cache.get(target);
  if (existing) return existing;
  const opened = openDatabase(target);
  cache.set(target, opened);
  return opened;
}

/** The database for the active context. */
export function db(): DatabaseSync {
  return connectionFor(activeDatabasePath());
}

/** Open a specific database file (used by the control plane). */
export function dbAt(target: string): DatabaseSync {
  return connectionFor(target);
}

export function controlDb(): DatabaseSync {
  return connectionFor(controlDatabasePath());
}

/** Test helper: drop every cached connection (used with RMS_DB_PATH=":memory:"). */
export function resetConnection(): void {
  if (isPostgres()) {
    shutdownPgBridge();
  }
  const cache = connections();
  for (const connection of cache.values()) {
    try {
      connection.close();
    } catch {
      /* already closed */
    }
  }
  cache.clear();
}

/** Close one restaurant's handle, e.g. after a failed provisioning attempt. */
export function closeConnection(target: string): void {
  const cache = connections();
  const connection = cache.get(target);
  if (!connection) return;
  try {
    connection.close();
  } catch {
    /* already closed */
  }
  cache.delete(target);
}

export function all<T = Row>(sql: string, ...params: unknown[]): T[] {
  if (isPostgres()) return pgAll<T>(activePostgresSchema(), sql, params);
  const rows = db().prepare(sql).all(...normalizeAll(params));
  return rows as unknown as T[];
}

export function get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
  if (isPostgres()) return pgGet<T>(activePostgresSchema(), sql, params);
  const row = db().prepare(sql).get(...normalizeAll(params));
  return row as unknown as T | undefined;
}

export function run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number | bigint } {
  if (isPostgres()) return pgRun(activePostgresSchema(), sql, params);
  const result = db().prepare(sql).run(...normalizeAll(params));
  // node:sqlite types `changes` as number|bigint; normalise so callers can compare.
  return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
}

export function exec(sql: string): void {
  if (isPostgres()) {
    pgExec(activePostgresSchema(), sql);
    return;
  }
  db().exec(sql);
}

export function scalar<T = unknown>(sql: string, ...params: unknown[]): T | undefined {
  if (isPostgres()) {
    const row = pgGet<Record<string, unknown>>(activePostgresSchema(), sql, params);
    if (!row) return undefined;
    return Object.values(row)[0] as T | undefined;
  }
  const row = db().prepare(sql).get(...normalizeAll(params)) as unknown as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const first = Object.values(row)[0];
  return first as T | undefined;
}

// ------------------------------------------------------------- control plane I/O
// The control plane owns the restaurant registry, so it must never depend on the
// active tenant scope. These helpers always talk to `control.db` (or `rms_control` on PostgreSQL).

export function controlAll<T = Row>(sql: string, ...params: unknown[]): T[] {
  if (isPostgres()) return pgAll<T>(CONTROL_SCHEMA, sql, params);
  return controlDb().prepare(sql).all(...normalizeAll(params)) as unknown as T[];
}

export function controlGet<T = Row>(sql: string, ...params: unknown[]): T | undefined {
  if (isPostgres()) return pgGet<T>(CONTROL_SCHEMA, sql, params);
  return controlDb().prepare(sql).get(...normalizeAll(params)) as unknown as T | undefined;
}

export function controlRun(sql: string, ...params: unknown[]): { changes: number } {
  if (isPostgres()) {
    const res = pgRun(CONTROL_SCHEMA, sql, params);
    return { changes: res.changes };
  }
  const result = controlDb().prepare(sql).run(...normalizeAll(params));
  return { changes: Number(result.changes) };
}

let controlSavepointDepth = 0;

export function controlTx<T>(fn: () => T): T {
  if (isPostgres()) return pgTx(CONTROL_SCHEMA, fn);
  const connection = controlDb();
  if (controlSavepointDepth > 0) return fn();
  controlSavepointDepth = 1;
  connection.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    connection.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      connection.exec("ROLLBACK");
    } catch {
      /* the transaction was already aborted */
    }
    throw error;
  } finally {
    controlSavepointDepth = 0;
  }
}

let savepointDepth = 0;

/**
 * Run `fn` inside a transaction. Nested calls use SAVEPOINTs so domain
 * helpers can stay atomic while composing into a larger operation.
 */
export function tx<T>(fn: () => T): T {
  if (isPostgres()) return pgTx(activePostgresSchema(), fn);
  const connection = db();
  const outermost = savepointDepth === 0;
  if (outermost) {
    connection.exec("BEGIN IMMEDIATE");
    savepointDepth = 1;
    try {
      const result = fn();
      connection.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        connection.exec("ROLLBACK");
      } catch {
        /* the transaction was already aborted */
      }
      throw error;
    } finally {
      savepointDepth = 0;
    }
  }

  const name = `sp_${savepointDepth}_${Math.random().toString(36).slice(2, 8)}`;
  savepointDepth += 1;
  connection.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    connection.exec(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (error) {
    connection.exec(`ROLLBACK TO SAVEPOINT ${name}`);
    connection.exec(`RELEASE SAVEPOINT ${name}`);
    throw error;
  } finally {
    savepointDepth -= 1;
  }
}

const schemaCache: { sql?: string; controlSql?: string } = {};

/** Next's standalone bundle can retain build-machine module URLs, so prefer the
 * colocated SQL file and fall back to the runtime workspace copy. */
function readSchema(fileName: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const colocated = path.join(here, fileName);
  const workspace = path.join(process.cwd(), "src", "db", fileName);
  const schemaPath = fs.existsSync(colocated) ? colocated : workspace;
  return fs.readFileSync(schemaPath, "utf8");
}

/** Idempotent schema creation for the active restaurant, safe on every cold start. */
export function migrate(): void {
  if (isPostgres()) {
    pgMigrateTenant(activePostgresSchema());
    return;
  }
  if (!schemaCache.sql) schemaCache.sql = readSchema("schema.sql");
  const connection = db();
  connection.exec(schemaCache.sql);
  // Safe additive column migrations for pre-existing tenant/demo SQLite files.
  ensureColumn(connection, "business_days", "opening_bank", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(connection, "business_days", "opening_confirmed", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(connection, "business_days", "opening_source_report_id", "TEXT");
  ensureColumn(connection, "business_days", "expected_bank", "INTEGER");
  ensureColumn(connection, "business_days", "actual_bank", "INTEGER");
  ensureColumn(connection, "business_days", "bank_variance", "INTEGER");
  ensureColumn(connection, "business_days", "closed_by_id", "TEXT");
  ensureColumn(connection, "business_days", "reconcile_draft", "TEXT");
  ensureColumn(connection, "business_days", "reconcile_revision", "INTEGER NOT NULL DEFAULT 0");
  // Reopened closings are kept as superseded reports rather than deleted.
  ensureColumn(connection, "business_days", "carried_from_report_id", "TEXT");
  for (const column of ["reopened_at", "reopened_by"]) ensureColumn(connection, "business_days", column, "TEXT");
  for (const column of ["superseded_at", "superseded_by"]) ensureColumn(connection, "z_reports", column, "TEXT");
  ensureColumn(connection, "z_reports", "superseded_reason", "TEXT NOT NULL DEFAULT ''");
  // An older file's trigger refuses any second report; rebuild it so a date can
  // hold one active report plus the superseded closings a reopen creates.
  connection.exec(`DROP TRIGGER IF EXISTS z_report_one_close;
    CREATE TRIGGER z_report_one_close BEFORE INSERT ON z_reports
    WHEN EXISTS(SELECT 1 FROM z_reports WHERE business_date=NEW.business_date AND superseded_at IS NULL)
    BEGIN SELECT RAISE(ABORT,'This business day already has a saved Z Report'); END;`);
  connection.exec(`DROP TRIGGER IF EXISTS closed_day_manual_insert;
    DROP TRIGGER IF EXISTS closed_day_manual_update;
    DROP TRIGGER IF EXISTS closed_day_payment_insert;
    DROP TRIGGER IF EXISTS closed_day_payment_capture;
    CREATE TRIGGER closed_day_manual_insert BEFORE INSERT ON day_book_entries
    WHEN EXISTS(SELECT 1 FROM business_days WHERE business_date=NEW.business_date AND status='closed') OR EXISTS(SELECT 1 FROM z_reports WHERE business_date=NEW.business_date AND superseded_at IS NULL)
    BEGIN SELECT RAISE(ABORT,'This business day is closed'); END;
    CREATE TRIGGER closed_day_manual_update BEFORE UPDATE ON day_book_entries
    WHEN EXISTS(SELECT 1 FROM business_days WHERE business_date=OLD.business_date AND status='closed') OR EXISTS(SELECT 1 FROM z_reports WHERE business_date=OLD.business_date AND superseded_at IS NULL)
    BEGIN SELECT RAISE(ABORT,'This business day is closed'); END;
    CREATE TRIGGER closed_day_payment_insert BEFORE INSERT ON payments
    WHEN NEW.status='captured' AND EXISTS(SELECT 1 FROM z_reports WHERE business_date=COALESCE(NEW.business_date,(SELECT business_date FROM orders WHERE id=NEW.order_id),substr(NEW.created_at,1,10)) AND superseded_at IS NULL)
    BEGIN SELECT RAISE(ABORT,'This business day is closed'); END;
    CREATE TRIGGER closed_day_payment_capture BEFORE UPDATE OF status ON payments
    WHEN NEW.status='captured' AND OLD.status<>'captured' AND EXISTS(SELECT 1 FROM z_reports WHERE business_date=COALESCE(NEW.business_date,(SELECT business_date FROM orders WHERE id=NEW.order_id),substr(NEW.created_at,1,10)) AND superseded_at IS NULL)
    BEGIN SELECT RAISE(ABORT,'This business day is closed'); END;`);
  ensureColumn(connection, "menu_items", "spice_level", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(connection, "menu_items", "upsell_item_id", "TEXT");
  ensureColumn(connection, "menu_items", "upsell_discount_percent", "INTEGER NOT NULL DEFAULT 20");
  ensureColumn(connection, "menu_items", "requires_preparation", "INTEGER NOT NULL DEFAULT 1 CHECK(requires_preparation IN (0,1))");
  ensureColumn(connection, "order_items", "requires_preparation", "INTEGER NOT NULL DEFAULT 1 CHECK(requires_preparation IN (0,1))");
  ensureColumn(connection, "orders", "session_id", "TEXT");
  ensureColumn(connection, "orders", "guest_id", "TEXT");
  ensureColumn(connection, "orders", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
  ensureColumn(connection, "orders", "approved_at", "TEXT");
  ensureColumn(connection, "orders", "approved_by", "TEXT");
  ensureColumn(connection, "payments", "payment_category", "TEXT CHECK(payment_category IN ('cash','bank'))");
  connection.exec("UPDATE payments SET payment_category=CASE WHEN method='cash' THEN 'cash' ELSE 'bank' END WHERE payment_category IS NULL AND method IN ('cash','bank','card','wallet','esewa','khalti','qr','online','bank_transfer')");
  for (const column of ["picked_up_at", "picked_up_by", "served_at", "served_by"]) ensureColumn(connection, "order_items", column, "TEXT");
  for (const column of ["fulfillment_kind", "fulfilled_at", "order_item_id"]) ensureColumn(connection, "service_requests", column, "TEXT");
  ensureColumn(connection, "service_requests", "fulfilled_quantity", "INTEGER");
  ensureColumn(connection, "inventory_items", "tracking_mode", "TEXT NOT NULL DEFAULT 'legacy'");
  ensureColumn(connection, "inventory_items", "sale_mode", "TEXT NOT NULL DEFAULT 'both' CHECK(sale_mode IN ('piece','packed','both'))");
  for (const column of ["item_name_snapshot", "sku_snapshot", "unit_snapshot", "logged_by_id"]) ensureColumn(connection, "waste_log", column, "TEXT");
  ensureColumn(connection, "waste_log", "entered_quantity", "REAL");
  ensureColumn(connection, "waste_log", "sale_unit", "TEXT CHECK(sale_unit IN ('piece','packet'))");
  ensureColumn(connection, "waste_log", "pack_size_snapshot", "INTEGER");
  // Old waste quantities remain base units; their historical pack conversion is unknown.
  connection.exec(`UPDATE waste_log SET
    item_name_snapshot=COALESCE(item_name_snapshot,(SELECT name FROM inventory_items WHERE id=waste_log.inventory_item_id)),
    sku_snapshot=COALESCE(sku_snapshot,(SELECT sku FROM inventory_items WHERE id=waste_log.inventory_item_id)),
    unit_snapshot=COALESCE(unit_snapshot,(SELECT unit FROM inventory_items WHERE id=waste_log.inventory_item_id)),
    entered_quantity=COALESCE(entered_quantity,quantity)
    WHERE item_name_snapshot IS NULL OR sku_snapshot IS NULL OR unit_snapshot IS NULL OR entered_quantity IS NULL`);
  if (!get("SELECT value FROM settings WHERE key='migration.inventory_sale_modes'")) {
    tx(() => {
      // Prior versions had no enforced sale mode. Keep both existing units available.
      run("UPDATE inventory_items SET sale_mode='both'");
      run("INSERT INTO settings (key,value) VALUES ('migration.inventory_sale_modes','1')");
    });
  }
  ensureColumn(connection, "inventory_items", "created_at", "TEXT");
  connection.exec(`
    UPDATE inventory_items SET created_at = COALESCE(
      (SELECT MIN(a.created_at) FROM audit_log a WHERE a.entity_type='inventory_item'
        AND a.entity_id=inventory_items.id AND a.action='inventory.create'), datetime('now'))
      WHERE created_at IS NULL OR trim(created_at)='';
    CREATE INDEX IF NOT EXISTS idx_inventory_sku_normalized ON inventory_items(upper(trim(sku)));
    -- Triggers protect new writes without deleting or renaming any historical duplicate codes.
    -- Codes are generated by createInventoryItem when a caller supplies none, so a
    -- blank code is only rejected when it would collide with another blank one.
    CREATE TRIGGER IF NOT EXISTS inventory_item_insert_validation BEFORE INSERT ON inventory_items BEGIN
      SELECT CASE WHEN trim(NEW.name)='' THEN RAISE(ABORT, 'Item Name is required') END;
      SELECT CASE WHEN trim(NEW.sku)<>'' AND EXISTS (SELECT 1 FROM inventory_items WHERE upper(trim(sku))=upper(trim(NEW.sku)))
        THEN RAISE(ABORT, 'SKU / Item Code already exists') END;
    END;
    CREATE TRIGGER IF NOT EXISTS inventory_item_sku_unique BEFORE UPDATE OF sku ON inventory_items
      WHEN upper(trim(NEW.sku))<>upper(trim(OLD.sku)) BEGIN
      SELECT CASE WHEN trim(NEW.sku)<>'' AND EXISTS (SELECT 1 FROM inventory_items WHERE id<>OLD.id AND upper(trim(sku))=upper(trim(NEW.sku)))
        THEN RAISE(ABORT, 'SKU / Item Code already exists') END;
    END;
    CREATE TRIGGER IF NOT EXISTS inventory_item_created_at AFTER INSERT ON inventory_items
      WHEN NEW.created_at IS NULL OR trim(NEW.created_at)='' BEGIN
      UPDATE inventory_items SET created_at=datetime('now') WHERE id=NEW.id;
    END;
  `);
  ensureColumn(connection, "order_items", "stock_item_id", "TEXT");
  ensureColumn(connection, "order_items", "stock_units_per_sale", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(connection, "order_items", "stock_deducted", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(connection, "po_items", "pack_size_snapshot", "INTEGER");
  connection.exec(`UPDATE po_items SET pack_size_snapshot = (SELECT pack_size FROM inventory_items WHERE id = po_items.inventory_item_id) WHERE pack_size_snapshot IS NULL`);
  ensureColumn(connection, "time_entries", "source", "TEXT NOT NULL DEFAULT 'pin'");
  ensureColumn(connection, "time_entries", "source_ref", "TEXT");
  ensureColumn(connection, "time_entries", "break_started_at", "TEXT");
  connection.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entries_source_ref ON time_entries(source_ref) WHERE source_ref IS NOT NULL");
  if (!get("SELECT value FROM settings WHERE key = 'migration.food_pickup_permission'")) {
    tx(() => {
      run("INSERT OR IGNORE INTO role_permissions (role_id, permission) SELECT id, 'pos.serve' FROM roles WHERE name IN ('manager','server','shift_lead','bartender') AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = roles.id AND rp.permission = 'pos.open')");
      run("INSERT OR IGNORE INTO settings (key,value) VALUES ('migration.food_pickup_permission','1')");
    });
  }
  if (!get("SELECT value FROM settings WHERE key = 'migration.preparation_routing_v1'")) {
    tx(() => {
      for (const item of all<{ id: string; name: string }>("SELECT id,name FROM menu_items")) {
        if (!requiresPreparationByDefault(item.name)) run("UPDATE menu_items SET requires_preparation=0 WHERE id=?", item.id);
      }
      // Snapshot routing without rewriting prices, payments or historical preparation statuses.
      run("UPDATE order_items SET requires_preparation=COALESCE((SELECT requires_preparation FROM menu_items WHERE id=menu_item_id),1)");
      run(`UPDATE order_items SET kds_status='READY',ready_at=COALESCE(ready_at,sent_at)
        WHERE requires_preparation=0 AND is_void=0 AND sent_at IS NOT NULL AND kds_status<>'HOLD'
        AND order_id IN (SELECT id FROM orders WHERE status='sent')`);
      run("INSERT INTO settings (key,value) VALUES ('migration.preparation_routing_v1','1')");
    });
  }
}

function ensureColumn(connection: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = connection.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((col) => col.name === column)) {
    connection.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** Idempotent schema creation for the platform/control database. */
export function migrateControl(): void {
  if (isPostgres()) {
    pgMigrateControl();
    return;
  }
  if (!schemaCache.controlSql) schemaCache.controlSql = readSchema("control-schema.sql");
  controlDb().exec(schemaCache.controlSql);
}
