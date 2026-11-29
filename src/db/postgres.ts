/**
 * Synchronous PostgreSQL / Neon execution bridge for RMS.
 *
 * RMS's ~40 server modules, domain clock helpers, SSE listeners, and 400+ tests
 * use a synchronous query & savepoint-transaction API (`all`, `get`, `run`,
 * `exec`, `scalar`, `tx`). Running `node-postgres` (`pg.Pool`) inside a
 * dedicated worker thread bridged via `MessageChannel` + `Atomics.wait` lets
 * RMS talk natively to Neon's pooled PostgreSQL endpoint (`DATABASE_URL`) with:
 *   - full multi-statement `BEGIN ... SAVEPOINT ... COMMIT / ROLLBACK` pinning
 *     compatible with Neon PgBouncer transaction pooling (`-pooler`),
 *   - physical per-restaurant isolation via dedicated PostgreSQL schemas
 *     (`rms_control`, `rms_default`, `tenant_<code>`),
 *   - zero regressions to existing synchronous domain/service code or SQLite
 *     fallback mode.
 */
import { createHash } from "node:crypto";
import { MessageChannel, Worker, receiveMessageOnPort, type MessagePort } from "node:worker_threads";
import "pg";
import { POSTGRES_CONTROL_SCHEMA, POSTGRES_TENANT_SCHEMA } from "@/db/postgres-schema";
import { requiresPreparationByDefault } from "@/domain/preparation";

export const CONTROL_SCHEMA = "rms_control";
export const DEFAULT_SCHEMA = "rms_default";

const SAFE_SCHEMA_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** Clean accidental quotes or `psql ` prefixes pasted into hosting env vars. */
export function cleanDatabaseUrl(raw: string): string {
  let value = raw.trim();
  if (/^psql\s+/i.test(value)) {
    value = value.replace(/^psql\s+/i, "").trim();
  }
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

/** Configured Neon / PostgreSQL connection URL, or null when using SQLite. */
export function databaseUrl(): string | null {
  const raw =
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.POSTGRES_URL ||
    "";
  const cleaned = cleanDatabaseUrl(raw);
  return cleaned.length > 0 ? cleaned : null;
}

export function isPostgres(): boolean {
  return databaseUrl() !== null;
}

export function assertValidSchemaName(schema: string): string {
  if (!SAFE_SCHEMA_RE.test(schema)) {
    throw new Error(`Invalid PostgreSQL schema identifier: ${schema}`);
  }
  return schema;
}

/**
 * Map a tenant scope to its isolated PostgreSQL schema name.
 * Provisioned restaurants (`tenants/<code>/rms.db`) map cleanly to
 * `tenant_<code_with_underscores>` (e.g. `tenant_terai_kitchen`) so each
 * restaurant is immediately recognisable in the Neon Console Table Explorer.
 */
export function schemaForScope(scope: { tenantId: string; dbPath: string } | null): string {
  if (!scope) return DEFAULT_SCHEMA;
  const normalizedPath = scope.dbPath.replace(/\\/g, "/");
  const match = /(?:^|\/)tenants\/([a-z0-9-]+)\/rms\.db$/.exec(normalizedPath);
  if (match && match[1] && match[1].length <= 48) {
    return assertValidSchemaName(`tenant_${match[1].replace(/-/g, "_")}`);
  }
  const cleanId = scope.tenantId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32) || "store";
  const digest = createHash("sha256")
    .update(`${scope.tenantId}:${normalizedPath}`)
    .digest("hex")
    .slice(0, 12);
  return assertValidSchemaName(`tenant_${cleanId}_${digest}`);
}

/**
 * Convert SQLite `?` positional placeholders into PostgreSQL `$1, $2, ...`
 * while leaving string literals, quoted identifiers, dollar-quoted PL/pgSQL
 * blocks, and SQL comments untouched.
 */
export function translatePlaceholders(sql: string): string {
  let out = "";
  let paramIndex = 0;
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    // Single-quoted string literal ('...' with '' escapes)
    if (ch === "'") {
      out += ch;
      i += 1;
      while (i < len) {
        const c = sql[i]!;
        out += c;
        i += 1;
        if (c === "'") {
          if (sql[i] === "'") {
            out += "'";
            i += 1;
          } else {
            break;
          }
        }
      }
      continue;
    }

    // Double-quoted identifier ("..." with "" escapes)
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < len) {
        const c = sql[i]!;
        out += c;
        i += 1;
        if (c === '"') {
          if (sql[i] === '"') {
            out += '"';
            i += 1;
          } else {
            break;
          }
        }
      }
      continue;
    }

    // Dollar-quoted block ($$...$$ or $tag$...$tag$)
    if (ch === "$") {
      const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        out += tag;
        i += tag.length;
        const closeAt = sql.indexOf(tag, i);
        if (closeAt === -1) {
          out += sql.slice(i);
          break;
        }
        out += sql.slice(i, closeAt + tag.length);
        i = closeAt + tag.length;
        continue;
      }
    }

    // Line comment (-- ...\n)
    if (ch === "-" && next === "-") {
      const nl = sql.indexOf("\n", i + 2);
      if (nl === -1) {
        out += sql.slice(i);
        break;
      }
      out += sql.slice(i, nl + 1);
      i = nl + 1;
      continue;
    }

    // Block comment (/* ... */)
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) {
        out += sql.slice(i);
        break;
      }
      out += sql.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    if (ch === "?") {
      paramIndex += 1;
      out += `$${paramIndex}`;
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/** Normalize parameter values for node-postgres. */
function normalizePgParam(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString().replace("T", " ").slice(0, 19);
  if (typeof value === "bigint") {
    const asNumber = Number(value);
    return Number.isSafeInteger(asNumber) ? asNumber : value.toString();
  }
  if (typeof value === "number" || typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return JSON.stringify(value);
}

interface WorkerRequest {
  id: number;
  op: "query" | "exec" | "txBegin" | "txCommit" | "txRollback" | "dropSchema" | "resetAll" | "ping" | "close";
  schema?: string;
  sql?: string;
  params?: unknown[];
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  rows?: Record<string, unknown>[];
  rowCount?: number;
  error?: string;
  code?: string;
}

interface PgBridgeState {
  url: string;
  worker: Worker;
  port: MessagePort;
  signal: Int32Array;
  nextId: number;
  exited: boolean;
  exitError?: string;
  txDepth: number;
  initializedSchemas: Set<string>;
  clockCache: Map<string, { timeZone?: string; rolloverHour?: number }>;
}

const globalForPg = globalThis as unknown as { __rmsPgBridge?: PgBridgeState };

const WORKER_SCRIPT = `
const { workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const path = require("node:path");
const fs = require("node:fs");

const port = workerData.port;
const signal = workerData.signal;

try {
  let pg = null;
  const pkgCandidates = [
    path.join(process.cwd(), "package.json"),
    path.join(process.cwd(), ".next", "standalone", "package.json"),
  ];
  for (const pkgPath of pkgCandidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        pg = createRequire(pkgPath)("pg");
        break;
      }
    } catch {}
  }
  if (!pg) {
    pg = require("pg");
  }

  // Parse BIGINT (OID 20) and NUMERIC (OID 1700) into JS numbers so aggregate
  // queries (COUNT, SUM, AVG) and 64-bit timestamps match node:sqlite semantics.
  pg.types.setTypeParser(20, (val) => {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : BigInt(val);
  });
  pg.types.setTypeParser(1700, (val) => Number(val));

  function buildPoolConfig(rawUrl) {
    let normalized = rawUrl;
    let enableChannelBinding = false;
    try {
      const parsed = new URL(rawUrl);
      const cb = (parsed.searchParams.get("channel_binding") || "").toLowerCase();
      if (cb === "require" || cb === "prefer") {
        enableChannelBinding = true;
      }
      const isNeon = parsed.hostname.endsWith(".neon.tech");
      const sslmode = parsed.searchParams.get("sslmode");
      if (isNeon && !sslmode) {
        parsed.searchParams.set("sslmode", "verify-full");
      } else if (isNeon && sslmode === "require" && !parsed.searchParams.has("uselibpqcompat")) {
        parsed.searchParams.set("sslmode", "verify-full");
      }
      normalized = parsed.toString();
    } catch {
      // Let pg report invalid connection URLs with its standard error message.
    }

    return {
      connectionString: normalized,
      enableChannelBinding,
      max: Number(process.env.RMS_PG_POOL_MAX) || 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 20000,
      allowExitOnIdle: true,
    };
  }

  const pool = new pg.Pool(buildPoolConfig(workerData.connectionString));
  // Prevent idle socket disconnects (e.g. Neon scale-to-zero auto-suspend) from crashing the process.
  pool.on("error", () => {});

  const ensuredSchemas = new Set();

let txClient = null;
let txSchema = null;

function quoteIdent(name) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) {
    throw new Error("Unsafe schema identifier: " + name);
  }
  return '"' + name + '"';
}

async function ensureSchemaOnClient(client, schema) {
  if (!schema || ensuredSchemas.has(schema)) return;
  await client.query("CREATE SCHEMA IF NOT EXISTS " + quoteIdent(schema));
  ensuredSchemas.add(schema);
}

async function handleMessage(msg) {
  switch (msg.op) {
    case "ping": {
      await pool.query("SELECT 1");
      return { rows: [], rowCount: 1 };
    }

    case "txBegin": {
      if (txClient) {
        throw new Error("Transaction client already active");
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        if (msg.schema) {
          await ensureSchemaOnClient(client, msg.schema);
          await client.query("SET LOCAL search_path TO " + quoteIdent(msg.schema) + ", public");
          txSchema = msg.schema;
        }
        txClient = client;
        return { rows: [], rowCount: 0 };
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch {}
        client.release();
        throw err;
      }
    }

    case "txCommit": {
      if (!txClient) return { rows: [], rowCount: 0 };
      const client = txClient;
      txClient = null;
      txSchema = null;
      try {
        await client.query("COMMIT");
        return { rows: [], rowCount: 0 };
      } finally {
        client.release();
      }
    }

    case "txRollback": {
      if (!txClient) return { rows: [], rowCount: 0 };
      const client = txClient;
      txClient = null;
      txSchema = null;
      try {
        await client.query("ROLLBACK");
        return { rows: [], rowCount: 0 };
      } finally {
        client.release();
      }
    }

    case "query": {
      const schema = msg.schema || "public";
      if (txClient) {
        await ensureSchemaOnClient(txClient, schema);
        if (txSchema !== schema) {
          await txClient.query("SET LOCAL search_path TO " + quoteIdent(schema) + ", public");
          txSchema = schema;
        }
        const res = await txClient.query(msg.sql, msg.params || []);
        return { rows: res.rows || [], rowCount: res.rowCount ?? 0 };
      }

      const client = await pool.connect();
      try {
        await client.query(
          (ensuredSchemas.has(schema)
            ? ""
            : "CREATE SCHEMA IF NOT EXISTS " + quoteIdent(schema) + "; ") +
          "BEGIN; SET LOCAL search_path TO " + quoteIdent(schema) + ", public"
        );
        ensuredSchemas.add(schema);
        const res = await client.query(msg.sql, msg.params || []);
        await client.query("COMMIT");
        return { rows: res.rows || [], rowCount: res.rowCount ?? 0 };
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch {}
        throw err;
      } finally {
        client.release();
      }
    }

    case "exec": {
      const schema = msg.schema || "public";
      if (txClient) {
        await ensureSchemaOnClient(txClient, schema);
        if (txSchema !== schema) {
          await txClient.query("SET LOCAL search_path TO " + quoteIdent(schema) + ", public");
          txSchema = schema;
        }
        await txClient.query(msg.sql);
        return { rows: [], rowCount: 0 };
      }

      const client = await pool.connect();
      try {
        await client.query(
          "CREATE SCHEMA IF NOT EXISTS " + quoteIdent(schema) + "; " +
          "BEGIN; SET LOCAL search_path TO " + quoteIdent(schema) + ", public; " +
          msg.sql + "; COMMIT"
        );
        ensuredSchemas.add(schema);
        return { rows: [], rowCount: 0 };
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch {}
        throw err;
      } finally {
        client.release();
      }
    }

    case "dropSchema": {
      const schema = msg.schema;
      ensuredSchemas.delete(schema);
      const target = txClient || pool;
      await target.query("DROP SCHEMA IF EXISTS " + quoteIdent(schema) + " CASCADE");
      return { rows: [], rowCount: 0 };
    }

    case "resetAll": {
      if (txClient) {
        try { await txClient.query("ROLLBACK"); } catch {}
        txClient.release();
        txClient = null;
        txSchema = null;
      }
      ensuredSchemas.clear();
      const res = await pool.query(
        "SELECT nspname FROM pg_namespace WHERE nspname IN ('rms_control', 'rms_default') OR nspname LIKE 'tenant_%'"
      );
      for (const row of res.rows) {
        if (/^[a-z_][a-z0-9_]{0,62}$/.test(row.nspname)) {
          await pool.query("DROP SCHEMA IF EXISTS " + quoteIdent(row.nspname) + " CASCADE");
        }
      }
      return { rows: [], rowCount: 0 };
    }

    case "close": {
      if (txClient) {
        try { await txClient.query("ROLLBACK"); } catch {}
        txClient.release();
        txClient = null;
        txSchema = null;
      }
      await pool.end();
      port.close();
      return { rows: [], rowCount: 0 };
    }

    default:
      throw new Error("Unknown worker operation: " + msg.op);
  }
}

port.on("message", async (msg) => {
  let payload;
  try {
    const out = await handleMessage(msg);
    payload = { id: msg.id, ok: true, rows: out.rows, rowCount: out.rowCount };
  } catch (err) {
    payload = {
      id: msg.id,
      ok: false,
      error: err && err.message ? String(err.message) : String(err),
      code: err && err.code ? String(err.code) : "ERR_POSTGRES",
    };
  }
  port.postMessage(payload);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0, 1);
});
} catch (bootErr) {
  port.postMessage({
    id: -1,
    ok: false,
    error: bootErr && bootErr.message ? String(bootErr.message) : String(bootErr),
    code: "ERR_POSTGRES_WORKER_BOOT",
  });
  Atomics.store(signal, 0, -1);
  Atomics.notify(signal, 0, 1);
}
`;

function bridge(): PgBridgeState {
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL is not configured");

  const existing = globalForPg.__rmsPgBridge;
  if (existing && !existing.exited && existing.url === url) {
    return existing;
  }
  if (existing && !existing.exited) {
    shutdownPgBridge();
  }

  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(WORKER_SCRIPT, {
    eval: true,
    workerData: {
      port: port2,
      signal,
      connectionString: url,
    },
    transferList: [port2],
  });
  worker.unref();

  const state: PgBridgeState = {
    url,
    worker,
    port: port1,
    signal,
    nextId: 0,
    exited: false,
    txDepth: 0,
    initializedSchemas: new Set<string>(),
    clockCache: new Map(),
  };

  worker.on("error", (err) => {
    state.exited = true;
    state.exitError = err.message;
    Atomics.store(signal, 0, -1);
    Atomics.notify(signal, 0);
  });

  worker.on("exit", (code) => {
    state.exited = true;
    if (code !== 0 && !state.exitError) {
      state.exitError = `PostgreSQL worker exited with code ${code}`;
    }
    Atomics.store(signal, 0, -1);
    Atomics.notify(signal, 0);
  });

  globalForPg.__rmsPgBridge = state;
  return state;
}

function callWorker(req: Omit<WorkerRequest, "id">): WorkerResponse {
  const state = bridge();
  const id = (state.nextId += 1);
  Atomics.store(state.signal, 0, 0);
  state.port.postMessage({ ...req, id } satisfies WorkerRequest);

  const deadline = Date.now() + 60_000;
  while (true) {
    const received = receiveMessageOnPort(state.port);
    if (received) {
      const msg = received.message as WorkerResponse;
      if (msg.id === -1) {
        state.exited = true;
        state.exitError = msg.error || "PostgreSQL worker failed to initialize";
        const err = new Error(state.exitError);
        Object.assign(err, { code: msg.code || "ERR_POSTGRES_WORKER_BOOT" });
        throw err;
      }
      if (msg.id === id) {
        if (!msg.ok) {
          const err = new Error(msg.error || "PostgreSQL query failed");
          Object.assign(err, { code: msg.code || "ERR_POSTGRES" });
          throw err;
        }
        return msg;
      }
    }
    if (state.exited) {
      const err = new Error(state.exitError || "PostgreSQL worker terminated unexpectedly");
      Object.assign(err, { code: "ERR_POSTGRES_WORKER" });
      throw err;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const err = new Error("PostgreSQL operation timed out after 60s");
      Object.assign(err, { code: "ERR_POSTGRES_TIMEOUT" });
      throw err;
    }
    Atomics.wait(state.signal, 0, 0, Math.min(100, remaining));
  }
}

function invalidateClockIfSettingsTouched(schema: string, sql: string): void {
  const state = globalForPg.__rmsPgBridge;
  if (!state) return;
  if (/\bsettings\b/i.test(sql)) {
    state.clockCache.delete(schema);
  }
}

export function pgPing(): void {
  callWorker({ op: "ping" });
}

export function pgAll<T = Record<string, unknown>>(schema: string, sql: string, params: unknown[]): T[] {
  const state = bridge();
  state.initializedSchemas.add(schema);
  invalidateClockIfSettingsTouched(schema, sql);
  const res = callWorker({
    op: "query",
    schema,
    sql: translatePlaceholders(sql),
    params: params.map(normalizePgParam),
  });
  return (res.rows ?? []) as unknown as T[];
}

export function pgGet<T = Record<string, unknown>>(schema: string, sql: string, params: unknown[]): T | undefined {
  const rows = pgAll<T>(schema, sql, params);
  return rows[0];
}

export function pgRun(
  schema: string,
  sql: string,
  params: unknown[],
): { changes: number; lastInsertRowid: number | bigint } {
  const state = bridge();
  state.initializedSchemas.add(schema);
  invalidateClockIfSettingsTouched(schema, sql);
  const res = callWorker({
    op: "query",
    schema,
    sql: translatePlaceholders(sql),
    params: params.map(normalizePgParam),
  });
  return { changes: Number(res.rowCount ?? 0), lastInsertRowid: 0 };
}

export function pgExec(schema: string, sql: string): void {
  const state = bridge();
  state.initializedSchemas.add(schema);
  invalidateClockIfSettingsTouched(schema, sql);
  callWorker({ op: "exec", schema, sql });
}

export function pgTx<T>(schema: string, fn: () => T): T {
  const state = bridge();
  if (state.txDepth === 0) {
    callWorker({ op: "txBegin", schema });
    state.txDepth = 1;
    try {
      const result = fn();
      callWorker({ op: "txCommit" });
      return result;
    } catch (error) {
      state.clockCache.clear();
      try {
        callWorker({ op: "txRollback" });
      } catch {
        /* already aborted */
      }
      throw error;
    } finally {
      state.txDepth = 0;
    }
  }

  const sp = `sp_${state.txDepth}_${Math.random().toString(36).slice(2, 8)}`;
  state.txDepth += 1;
  callWorker({ op: "query", schema, sql: `SAVEPOINT ${sp}`, params: [] });
  try {
    const result = fn();
    callWorker({ op: "query", schema, sql: `RELEASE SAVEPOINT ${sp}`, params: [] });
    return result;
  } catch (error) {
    state.clockCache.clear();
    try {
      callWorker({ op: "query", schema, sql: `ROLLBACK TO SAVEPOINT ${sp}`, params: [] });
      callWorker({ op: "query", schema, sql: `RELEASE SAVEPOINT ${sp}`, params: [] });
    } catch {
      /* parent transaction will roll back */
    }
    throw error;
  } finally {
    state.txDepth -= 1;
  }
}

export function pgReadClockSettings(schema: string): { timeZone?: string; rolloverHour?: number } | null {
  const state = globalForPg.__rmsPgBridge;
  if (!state || state.exited || !state.initializedSchemas.has(schema)) {
    return null;
  }
  const cached = state.clockCache.get(schema);
  if (cached) return cached;
  try {
    const rows = pgAll<{ key: string; value: string }>(
      schema,
      "SELECT key, value FROM settings WHERE key IN ('time_zone', 'business_day_rollover')",
      [],
    );
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    const parsed = {
      timeZone: values.time_zone,
      rolloverHour:
        values.business_day_rollover === undefined ? undefined : Number(values.business_day_rollover),
    };
    state.clockCache.set(schema, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function pgMigrateControl(): void {
  pgExec(CONTROL_SCHEMA, POSTGRES_CONTROL_SCHEMA);
}

export function pgMigrateTenant(schema: string): void {
  pgExec(schema, POSTGRES_TENANT_SCHEMA);

  // Run the same idempotent post-DDL data backfills as SQLite `migrate()`.
  pgExec(
    schema,
    `
    UPDATE payments
       SET payment_category = CASE WHEN method = 'cash' THEN 'cash' ELSE 'bank' END
     WHERE payment_category IS NULL
       AND method IN ('cash','bank','card','wallet','esewa','khalti','qr','online','bank_transfer');

    UPDATE waste_log SET
      item_name_snapshot = COALESCE(item_name_snapshot, (SELECT name FROM inventory_items WHERE id = waste_log.inventory_item_id)),
      sku_snapshot = COALESCE(sku_snapshot, (SELECT sku FROM inventory_items WHERE id = waste_log.inventory_item_id)),
      unit_snapshot = COALESCE(unit_snapshot, (SELECT unit FROM inventory_items WHERE id = waste_log.inventory_item_id)),
      entered_quantity = COALESCE(entered_quantity, quantity)
    WHERE item_name_snapshot IS NULL OR sku_snapshot IS NULL OR unit_snapshot IS NULL OR entered_quantity IS NULL;

    UPDATE inventory_items SET created_at = COALESCE(
      (SELECT MIN(a.created_at) FROM audit_log a
        WHERE a.entity_type = 'inventory_item' AND a.entity_id = inventory_items.id AND a.action = 'inventory.create'),
      to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    ) WHERE created_at IS NULL OR btrim(created_at) = '';

    UPDATE po_items
       SET pack_size_snapshot = (SELECT CAST(pack_size AS BIGINT) FROM inventory_items WHERE id = po_items.inventory_item_id)
     WHERE pack_size_snapshot IS NULL;
    `,
  );

  if (!pgGet(schema, "SELECT value FROM settings WHERE key = 'migration.inventory_sale_modes'", [])) {
    pgTx(schema, () => {
      pgRun(schema, "UPDATE inventory_items SET sale_mode = 'both'", []);
      pgRun(schema, "INSERT INTO settings (key, value) VALUES ('migration.inventory_sale_modes', '1') ON CONFLICT (key) DO NOTHING", []);
    });
  }

  if (!pgGet(schema, "SELECT value FROM settings WHERE key = 'migration.food_pickup_permission'", [])) {
    pgTx(schema, () => {
      pgRun(
        schema,
        `INSERT INTO role_permissions (role_id, permission)
         SELECT id, 'pos.serve' FROM roles
          WHERE name IN ('manager','server','shift_lead','bartender')
            AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = roles.id AND rp.permission = 'pos.open')
         ON CONFLICT DO NOTHING`,
        [],
      );
      pgRun(schema, "INSERT INTO settings (key, value) VALUES ('migration.food_pickup_permission', '1') ON CONFLICT (key) DO NOTHING", []);
    });
  }

  if (!pgGet(schema, "SELECT value FROM settings WHERE key = 'migration.preparation_routing_v1'", [])) {
    pgTx(schema, () => {
      for (const item of pgAll<{ id: string; name: string }>(schema, "SELECT id, name FROM menu_items", [])) {
        if (!requiresPreparationByDefault(item.name)) {
          pgRun(schema, "UPDATE menu_items SET requires_preparation = 0 WHERE id = ?", [item.id]);
        }
      }
      pgRun(
        schema,
        "UPDATE order_items SET requires_preparation = COALESCE((SELECT requires_preparation FROM menu_items WHERE id = menu_item_id), 1)",
        [],
      );
      pgRun(
        schema,
        `UPDATE order_items SET kds_status = 'READY', ready_at = COALESCE(ready_at, sent_at)
          WHERE requires_preparation = 0 AND is_void = 0 AND sent_at IS NOT NULL AND kds_status <> 'HOLD'
            AND order_id IN (SELECT id FROM orders WHERE status = 'sent')`,
        [],
      );
      pgRun(schema, "INSERT INTO settings (key, value) VALUES ('migration.preparation_routing_v1', '1') ON CONFLICT (key) DO NOTHING", []);
    });
  }
}

export function pgSchemaBytes(schema: string): number {
  try {
    const row = pgGet<{ bytes: number }>(
      schema,
      `SELECT COALESCE(SUM(pg_total_relation_size(quote_ident(schemaname) || '.' || quote_ident(tablename))), 0) AS bytes
         FROM pg_tables WHERE schemaname = ?`,
      [schema],
    );
    return Number(row?.bytes ?? 0);
  } catch {
    return 0;
  }
}

export function pgSchemaExists(schema: string): boolean {
  try {
    const row = pgGet<{ ok: number }>(
      CONTROL_SCHEMA,
      "SELECT 1 AS ok FROM pg_namespace WHERE nspname = ?",
      [schema],
    );
    return Boolean(row);
  } catch {
    return false;
  }
}

export function pgDropSchema(schema: string): void {
  const state = globalForPg.__rmsPgBridge;
  state?.initializedSchemas.delete(schema);
  state?.clockCache.delete(schema);
  callWorker({ op: "dropSchema", schema: assertValidSchemaName(schema) });
}

export function pgResetAllSchemas(): void {
  const state = globalForPg.__rmsPgBridge;
  state?.initializedSchemas.clear();
  state?.clockCache.clear();
  callWorker({ op: "resetAll" });
}

export function shutdownPgBridge(): void {
  const state = globalForPg.__rmsPgBridge;
  if (!state) return;
  globalForPg.__rmsPgBridge = undefined;
  if (!state.exited) {
    try {
      callWorkerOnState(state, { op: "close" });
    } catch {
      /* ignore shutdown errors */
    }
    void state.worker.terminate();
  }
}

function callWorkerOnState(state: PgBridgeState, req: Omit<WorkerRequest, "id">): void {
  const id = (state.nextId += 1);
  Atomics.store(state.signal, 0, 0);
  state.port.postMessage({ ...req, id } satisfies WorkerRequest);
  const deadline = Date.now() + 5_000;
  while (!state.exited && Date.now() < deadline) {
    const received = receiveMessageOnPort(state.port);
    if (received && (received.message as WorkerResponse).id === id) return;
    Atomics.wait(state.signal, 0, 0, 50);
  }
}
