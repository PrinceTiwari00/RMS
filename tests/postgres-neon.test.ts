import { createRequire } from "node:module";
import net from "node:net";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cleanDatabaseUrl,
  schemaForScope,
  translatePlaceholders,
} from "@/db/postgres";
import {
  all,
  controlGet,
  get,
  isPostgres,
  pgSchemaExists,
  resetConnection,
  run,
  tx,
  uuid,
  withTenant,
} from "@/db/client";
import { businessDateNow, shiftDate } from "@/domain/time";
import { ensureDatabase } from "@/db/boot";
import {
  DEMO_PLATFORM_EMAIL,
  DEMO_PLATFORM_PASSWORD,
  signInPlatform,
} from "@/server/platform";
import {
  createTenant,
  destroyTenant,
  getTenantByCode,
  publicTenant,
  resetTenantAdminPin,
  tenantAdminPinMatches,
  tenantScope,
} from "@/server/tenant";
import { signInWithPin } from "@/server/staff";
import {
  guestCallWaiter,
  guestJoinSession,
  guestView,
  payGuestOrder,
  resolveToken,
  submitGuestOrder,
} from "@/server/customer";
import { approveOrder, getOrder } from "@/server/orders";
import { getAllStationsBoard, markReady } from "./kitchen-actions";
import {
  acknowledgeServiceRequest,
  lookupOrLinkLoyalty,
  resolveServiceRequest,
  submitGuestReview,
} from "@/server/engagement";
import { createInventoryItem, getWaste, logWaste } from "@/server/inventory";
import { closeBusinessDay, executiveReport, getZReport, pmixReport, reopenBusinessDay } from "@/server/reports";
import { tipPayoutByServer } from "@/server/checkout";
import { buildMetrics } from "@/server/state";
import { notificationFeed, notifyStaff, readNotification } from "@/server/notifications";
import { setAvailableStock, stockAdjustmentSection } from "@/server/stock-adjustments";
import { addDayBookEntry, dayBookReport, voidDayBookEntry } from "@/server/daybook";
import { CASH_DENOMINATIONS } from "@/domain/reconciliation";
import {
  openReconciliationDay,
  reconciliationReport,
  reviewReconciliation,
  saveReconcileDraft,
} from "@/server/reconciliation";
import { attendanceReport, saveAttendancePreferences } from "@/server/attendance";
import { copyPreviousWeek, coverageForDate, getSchedule, publishWeek } from "@/server/labor";
import { kitchenDisplay } from "@/server/kitchen-display";
import { decideVisitRequest, pendingVisitRequests, requestVisit } from "@/server/table-visits";

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

describe("Neon / PostgreSQL integration (DATABASE_URL over pg Pool)", () => {
  let serverWorker: Worker;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousRmsEnv = process.env.RMS_ENV;

  beforeAll(async () => {
    const port = await findFreePort();
    const req = createRequire(import.meta.url);
    const pglitePath = req.resolve("@electric-sql/pglite");
    const socketPath = req.resolve("@electric-sql/pglite-socket");

    // Run the embedded PostgreSQL TCP server in its own worker thread so its
    // event loop stays completely independent of the main thread (matching a
    // remote Neon PostgreSQL endpoint).
    serverWorker = new Worker(
      `
      const { parentPort, workerData } = require("node:worker_threads");
      (async () => {
        const { PGlite } = await import(workerData.pglitePath);
        const { PGLiteSocketServer } = await import(workerData.socketPath);
        const db = await PGlite.create();
        const srv = new PGLiteSocketServer({
          db,
          host: "127.0.0.1",
          port: workerData.port,
          maxConnections: 10,
        });
        await srv.start();
        parentPort.postMessage({ ready: true });
        parentPort.on("message", async (msg) => {
          if (msg === "stop") {
            await srv.stop();
            await db.close();
            parentPort.postMessage({ stopped: true });
            process.exit(0);
          }
        });
      })().catch((err) => {
        parentPort.postMessage({ error: err.message || String(err) });
        process.exit(1);
      });
      `,
      {
        eval: true,
        workerData: { port, pglitePath, socketPath },
      },
    );

    await new Promise<void>((resolve, reject) => {
      serverWorker.once("message", (msg: { ready?: boolean; error?: string }) => {
        if (msg.ready) resolve();
        else reject(new Error(msg.error || "Failed to start PGlite TCP server"));
      });
      serverWorker.once("error", reject);
    });

    process.env.RMS_ENV = "demo";
    process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`;
    resetConnection();
  }, 60_000);

  afterAll(async () => {
    resetConnection();
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousRmsEnv === undefined) delete process.env.RMS_ENV;
    else process.env.RMS_ENV = previousRmsEnv;

    if (serverWorker) {
      await new Promise<void>((resolve) => {
        serverWorker.once("exit", () => resolve());
        serverWorker.postMessage("stop");
        setTimeout(() => {
          void serverWorker.terminate();
          resolve();
        }, 3000);
      });
    }
  });

  it("cleans pasted Neon URLs, translates placeholders safely, and derives readable tenant schemas", () => {
    expect(
      cleanDatabaseUrl(
        `psql 'postgresql://neondb_owner:secret@ep-cool-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require'`,
      ),
    ).toBe(
      "postgresql://neondb_owner:secret@ep-cool-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
    );

    expect(
      translatePlaceholders(
        `SELECT * FROM orders WHERE note = 'Ready? ''Yes?''' AND id = ? -- ignore ?\n AND total > ?`,
      ),
    ).toBe(
      `SELECT * FROM orders WHERE note = 'Ready? ''Yes?''' AND id = $1 -- ignore ?\n AND total > $2`,
    );

    expect(
      schemaForScope({ tenantId: "t-1", dbPath: "/var/data/tenants/terai-kitchen/rms.db" }),
    ).toBe("tenant_terai_kitchen");
  });

  it("boots the control plane and demo restaurant into isolated PostgreSQL schemas", () => {
    expect(isPostgres()).toBe(true);
    ensureDatabase();

    // Case-insensitive platform super-admin sign-in on PostgreSQL
    const signedIn = signInPlatform(DEMO_PLATFORM_EMAIL.toUpperCase(), DEMO_PLATFORM_PASSWORD);
    expect(signedIn.user.email).toBe(DEMO_PLATFORM_EMAIL);

    const demo = getTenantByCode("TERAI-KITCHEN");
    expect(demo).not.toBeNull();
    expect(pgSchemaExists("rms_control")).toBe(true);
    expect(pgSchemaExists("tenant_terai_kitchen")).toBe(true);

    const view = publicTenant(demo!);
    expect(view.stats.healthy).toBe(true);
    expect(view.stats.menuItems).toBeGreaterThan(10);
    expect(view.stats.tables).toBeGreaterThan(5);
    expect(view.stats.dbBytes).toBeGreaterThan(0);
  });

  it("isolates multiple restaurants in separate PostgreSQL schemas and drops schemas on destroy", () => {
    const demo = getTenantByCode("terai-kitchen")!;
    const { tenant: grill } = createTenant({
      name: "Himalayan Grill",
      code: "himalayan-grill",
      tagline: "Woodfire · Birgunj",
      adminName: "Sita Gurung",
      adminPin: "778899",
      plan: "standard",
    });

    expect(pgSchemaExists("tenant_himalayan_grill")).toBe(true);
    expect(tenantAdminPinMatches(grill, "778899")).toBe(true);
    expect(tenantAdminPinMatches(demo, "778899")).toBe(false);

    // Blank tenant has 0 menu items while demo tenant keeps its full menu
    const grillCount = withTenant(tenantScope(grill), () => all("SELECT id FROM menu_items").length);
    const demoCount = withTenant(tenantScope(demo), () => all("SELECT id FROM menu_items").length);
    expect(grillCount).toBe(0);
    expect(demoCount).toBeGreaterThan(10);

    // Resetting admin PIN writes to both tenant schema and rms_control audit log
    const updated = resetTenantAdminPin(
      grill.id,
      "654321",
      { id: "platform-owner", email: DEMO_PLATFORM_EMAIL },
      "Postgres PIN rotation test",
    );
    expect(updated.pinLength).toBe(6);
    expect(tenantAdminPinMatches(grill, "654321")).toBe(true);
    expect(
      controlGet<{ action: string }>(
        "SELECT action FROM platform_audit WHERE tenant_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        grill.id,
      )?.action,
    ).toBe("platform.tenant.reset_admin");

    destroyTenant(grill.id);
    expect(pgSchemaExists("tenant_himalayan_grill")).toBe(false);
    expect(getTenantByCode("himalayan-grill")).toBeNull();
  });

  it("executes full dining, KDS, checkout, inventory triggers, savepoints, and reports on PostgreSQL", async () => {
    const demo = getTenantByCode("terai-kitchen")!;

    await withTenant(tenantScope(demo), async () => {
      const manager = signInWithPin("2468", false).user;
      expect(manager.role).toBe("manager");

      // Nested SAVEPOINT rollback leaves outer transaction intact
      tx(() => {
        run(
          "INSERT INTO settings (key, value) VALUES ('pg.outer', 'kept') ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        );
        expect(() =>
          tx(() => {
            run("INSERT INTO settings (key, value) VALUES ('pg.inner', 'rolled-back')");
            throw new Error("abort inner savepoint");
          }),
        ).toThrow(/abort inner savepoint/);
      });
      expect(get<{ value: string }>("SELECT value FROM settings WHERE key = 'pg.outer'")?.value).toBe("kept");
      expect(get("SELECT value FROM settings WHERE key = 'pg.inner'")).toBeUndefined();

      // PL/pgSQL SKU validation & uniqueness triggers on inventory_items
      const createdStock = createInventoryItem(
        { name: "Gorkha Strong 650ml", sku: "bev-gorkha-650" },
        manager,
      );
      expect(createdStock.sku).toBe("BEV-GORKHA-650");
      expect(() =>
        createInventoryItem(
          { name: "Duplicate SKU", sku: "  bev-gorkha-650 " },
          manager,
        ),
      ).toThrow(/SKU \/ Item Code already exists/);
      // Direct SQL insert also hits the PL/pgSQL BEFORE INSERT validation trigger
      expect(() =>
        run(
          "INSERT INTO inventory_items (id, name, sku, category, unit) VALUES (?, 'Trigger Direct', 'bev-gorkha-650', 'beverage', 'bottle')",
          uuid(),
        ),
      ).toThrow(/SKU \/ Item Code already exists/);

      // Waste logging & rowid cursor pagination
      run("UPDATE inventory_items SET current_stock = 24 WHERE id = ?", createdStock.id);
      logWaste({ inventoryItemId: createdStock.id, quantity: 2, reason: "dropped", notes: "PG test" }, manager);
      const wastePage = getWaste({ itemId: createdStock.id, limit: 5 });
      expect(wastePage.length).toBe(1);
      expect(wastePage[0]?.sequence).toBeGreaterThan(0);

      // Full QR guest order -> KDS -> split payment -> review -> reports
      const availTable = get<{ id: string; label: string }>(
        "SELECT id, label FROM tables WHERE status = 'available' ORDER BY label LIMIT 1",
      )!;
      const resolved = resolveToken(availTable.label.toLowerCase())!;
      const joined = guestJoinSession(resolved.token, { name: "Aarav" });
      const view = await guestView(resolved.token);
      const dish = view.menu.find((m) => m.isAvailable && m.requiresPreparation) ?? view.menu[0]!;
      const modIds = dish.groups
        .filter((g) => g.isRequired)
        .map((g) => (g.options.find((o) => o.isDefault) ?? g.options[0])!.id);

      const submitted = submitGuestOrder(
        resolved.token,
        [{ menuItemId: dish.id, quantity: 2, modifiers: modIds, note: "less oil" }],
        { guestId: joined.guest.id, guestName: joined.guest.name },
      );
      const approved = approveOrder(submitted.order.id, manager);
      expect(approved.status).toBe("sent");

      const board = getAllStationsBoard();
      expect(board.stations.length).toBeGreaterThan(0);
      for (const line of approved.activeItems) {
        markReady(line.id, manager);
      }
      expect(getOrder(approved.id)?.allReady).toBe(true);

      const waiterReq = guestCallWaiter(resolved.token, {
        requestType: "napkins",
        guestId: joined.guest.id,
        guestName: "Aarav",
      });
      acknowledgeServiceRequest(waiterReq.id, manager);
      expect(resolveServiceRequest(waiterReq.id, manager).status).toBe("resolved");

      lookupOrLinkLoyalty({ phone: "9841223344", name: "Aarav", guestId: joined.guest.id });
      const beforePay = getOrder(approved.id)!;
      const settled = payGuestOrder(resolved.token, approved.id, {
        method: "wallet",
        amount: beforePay.total,
        tip: 2500,
        guestId: joined.guest.id,
        guestName: "Aarav",
      });
      expect(settled.paidInFull).toBe(true);

      submitGuestReview({
        orderId: approved.id,
        sessionId: joined.session.id,
        tableId: availTable.id,
        guestName: "Aarav",
        rating: 5,
        tags: ["Fast Service"],
        comment: "PostgreSQL backend works great",
      });

      // Notifications sequence & boolean read flag
      notifyStaff({ kind: "guest_order", title: "PG Alert", message: "Order settled", key: `pg:${uuid()}` });
      const feedBefore = notificationFeed(manager);
      expect(feedBefore.notifications.length).toBeGreaterThan(0);
      readNotification(feedBefore.notifications[0]!.id, manager);
      const feedAfter = notificationFeed(manager);
      expect(feedAfter.notifications.find((n) => n.id === feedBefore.notifications[0]!.id)?.read).toBe(true);

      // Reports & aggregates (NUMERIC / BIGINT / GROUP BY / substr)
      const metrics = buildMetrics();
      expect(typeof metrics.avgReviewRating).toBe("number");
      const exec = executiveReport();
      expect(exec.kpis.checks).toBeGreaterThan(0);
      const pmix = pmixReport();
      expect(pmix.rows.length).toBeGreaterThan(0);
      const tips = tipPayoutByServer(beforePay.businessDate!);
      expect(Array.isArray(tips)).toBe(true);
      const zr = getZReport(beforePay.businessDate!);
      expect(zr.businessDate).toBe(beforePay.businessDate);

      // Verify PL/pgSQL closed-day Z-Report trigger blocks duplicate close & manual daybook inserts
      const closedDate = "2025-01-15";
      const bdId = uuid();
      run(
        "INSERT INTO business_days (id, business_date, status, opening_float) VALUES (?, ?, 'closed', 0)",
        bdId,
        closedDate,
      );
      run(
        "INSERT INTO z_reports (id, business_day_id, business_date, payload) VALUES (?, ?, ?, '{}')",
        uuid(),
        bdId,
        closedDate,
      );
      expect(() =>
        run(
          "INSERT INTO z_reports (id, business_day_id, business_date, payload) VALUES (?, ?, ?, '{}')",
          uuid(),
          bdId,
          closedDate,
        ),
      ).toThrow(/already has a saved Z Report/);
      expect(() =>
        run(
          `INSERT INTO day_book_entries
             (id, request_id, business_date, kind, amount, category, method, description, created_by_name, created_at)
           VALUES (?, ?, ?, 'expense', 1000, 'supplies', 'cash', 'Late voucher', 'Manager', '2025-01-15 23:00:00')`,
          uuid(),
          uuid(),
          closedDate,
        ),
      ).toThrow(/This business day is closed/);
    });
  }, 60_000);

  it("runs stock adjustments, daybook, reconciliation, labor, attendance, kitchen display, and visit approvals on PostgreSQL", () => {
    const demo = getTenantByCode("terai-kitchen")!;

    withTenant(tenantScope(demo), () => {
      const manager = signInWithPin("2468", false).user;

      // Manual sellable stock adjustment & rowid cursor pagination
      const initialSection = stockAdjustmentSection(manager);
      const sellable = initialSection.items[0]!;
      const adjusted = setAvailableStock(
        sellable.id,
        {
          quantity: sellable.availablePieces + 7,
          unit: "piece",
          expectedStock: sellable.currentStock,
          expectedAvailable: sellable.availablePieces,
          reason: "Neon stock audit",
        },
        manager,
      );
      expect(adjusted.adjustment.newQuantity).toBe(sellable.availablePieces + 7);
      const section = stockAdjustmentSection(manager);
      expect(section.entries.length).toBeGreaterThan(0);

      // DayBook manual income/expense + voiding
      const voucherDate = businessDateNow();
      const voucher = addDayBookEntry(
        {
          date: voucherDate,
          kind: "expense",
          amount: "250",
          category: "Food & supplies",
          method: "cash",
          description: "Fresh coriander",
          requestId: uuid(),
        },
        manager,
      );
      expect(voucher.voucher).toMatch(/^DB-\d{6}$/);
      expect(dayBookReport(voucherDate).entries.some((e) => e.id === voucher.id)).toBe(true);
      expect(voidDayBookEntry(voucher.id, "Duplicate entry", manager).voidedAt).toBeTruthy();

      // Reconciliation report & opening day confirmation
      const openPastDate = "2026-01-15";
      openReconciliationDay(openPastDate, { cash: "500", bank: "1000" }, manager);
      const recon = reconciliationReport(openPastDate);
      expect(recon.openingConfirmed).toBe(true);

      // Labor scheduling & attendance queries
      const sched = getSchedule();
      expect(sched.dates.length).toBe(7);
      publishWeek(sched.weekStart, manager);
      copyPreviousWeek(sched.weekStart, manager);
      expect(coverageForDate(sched.dates[0]!).date).toBe(sched.dates[0]);

      saveAttendancePreferences(10, manager);
      const att = attendanceReport();
      expect(Array.isArray(att.rows)).toBe(true);

      // Single-screen kitchen display
      const kd = kitchenDisplay();
      expect(Array.isArray(kd.active)).toBe(true);

      // Table visit request & staff approval
      const avail = get<{ id: string; label: string }>(
        "SELECT id, label FROM tables WHERE status = 'available' ORDER BY label LIMIT 1",
      );
      if (avail) {
        const token = resolveToken(avail.label.toLowerCase())!;
        const req = requestVisit(token.token, { name: "Prakash", partySize: 2 }, null, "203.0.113.50");
        expect(req.access.status).toBe("pending");
        const pending = pendingVisitRequests();
        const queued = pending.find((p) => p.tableId === avail.id)!;
        expect(queued).toBeTruthy();
        decideVisitRequest(queued.id, true, manager);
      }
    });
  }, 60_000);
  it("closes, reopens and re-closes a business day on PostgreSQL", () => {
    // `business_days` gained `carried_from_report_id`, `reopened_at` and
    // `reopened_by` in SQLite, but they were never added to the PostgreSQL
    // schema, so `POST /api/reports/zreport/close` failed with a 500 on Neon.
    // A blank tenant keeps the day closeable without demo history in the way.
    const { tenant } = createTenant({
      name: "Close Day Cafe",
      code: "close-day-cafe",
      adminName: "Recon Manager",
      adminPin: "4321",
      plan: "standard",
      starter: "blank",
    });

    withTenant(tenantScope(tenant), () => {
      const manager = signInWithPin("4321", false).user;
      const closeDate = businessDateNow();
      openReconciliationDay(closeDate, { cash: "1000", bank: "2000" }, manager);
      const closeCounts = CASH_DENOMINATIONS.map((row) => ({ denomination: row.label, counted: 0 }));

      const draft = saveReconcileDraft(
        closeDate,
        { counts: closeCounts, bankActual: "2000" },
        reconciliationReport(closeDate).draftRevision,
        manager,
      );
      const input = { counts: closeCounts, bankActual: "2000", revision: draft.draftRevision };
      const review = reviewReconciliation(closeDate, input, manager);
      const closed = closeBusinessDay(
        closeDate,
        {
          ...input,
          reviewToken: review.reviewToken,
          reviewed: true,
          bankConfirmed: true,
          varianceReviewed: true,
          requestId: uuid(),
        },
        manager,
      );
      expect(closed.status).toBe("closed");

      const closedRow = get<{ reopened_at: string | null; reopened_by: string | null }>(
        "SELECT reopened_at, reopened_by FROM business_days WHERE business_date = ?",
        closeDate,
      );
      expect(closedRow?.reopened_at).toBeNull();
      expect(closedRow?.reopened_by).toBeNull();

      // The closing balances carry into the next business day.
      const nextDay = get<{ opening_source_report_id: string | null }>(
        "SELECT opening_source_report_id FROM business_days WHERE business_date = ?",
        shiftDate(closeDate, 1),
      );
      expect(nextDay?.opening_source_report_id).toBeTruthy();

      // Reopening supersedes the active report and withdraws the carryover.
      const reopened = reopenBusinessDay(
        closeDate,
        { reason: "Bank statement arrived late", requestId: uuid() },
        manager,
      );
      expect(reopened).toMatchObject({ status: "open", reopenedBy: manager.name });
      expect(reopened.superseded).toHaveLength(1);

      const reopenedRow = get<{ reopened_at: string | null; reopened_by: string | null }>(
        "SELECT reopened_at, reopened_by FROM business_days WHERE business_date = ?",
        closeDate,
      );
      expect(reopenedRow?.reopened_at).toBeTruthy();
      expect(reopenedRow?.reopened_by).toBe(manager.name);
      expect(
        get<{ opening_source_report_id: string | null }>(
          "SELECT opening_source_report_id FROM business_days WHERE business_date = ?",
          shiftDate(closeDate, 1),
        )?.opening_source_report_id,
      ).toBeNull();

      // ...and the day closes again, replacing rather than duplicating.
      const again = saveReconcileDraft(
        closeDate,
        { counts: closeCounts, bankActual: "2000" },
        reconciliationReport(closeDate).draftRevision,
        manager,
      );
      const againInput = { counts: closeCounts, bankActual: "2000", revision: again.draftRevision };
      const againReview = reviewReconciliation(closeDate, againInput, manager);
      expect(
        closeBusinessDay(
          closeDate,
          {
            ...againInput,
            reviewToken: againReview.reviewToken,
            reviewed: true,
            bankConfirmed: true,
            varianceReviewed: true,
            requestId: uuid(),
          },
          manager,
        ).status,
      ).toBe("closed");
      expect(
        all("SELECT rowid FROM z_reports WHERE business_date = ? AND superseded_at IS NULL", closeDate),
      ).toHaveLength(1);
    });
  }, 60_000);
});
