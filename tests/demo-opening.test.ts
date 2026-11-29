import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { all, db, get, run, scalar, resetConnection } from "@/db/client";
import { prepareDemoOpeningDay } from "@/db/demo-opening";
import { seedIfEmpty } from "@/db/seed";
import { buildMetrics } from "@/server/state";
import { businessDateNow } from "@/domain/time";

const previousAllow = process.env.RMS_ALLOW_RESET;
process.env.RMS_DB_PATH = ":memory:";
beforeAll(() => { seedIfEmpty(); process.env.RMS_ALLOW_RESET = "1"; });
afterAll(() => {
  resetConnection();
  if (previousAllow === undefined) delete process.env.RMS_ALLOW_RESET;
  else process.env.RMS_ALLOW_RESET = previousAllow;
});

describe("demo opening-day preparation", () => {
  it("requires explicit reset authorization and a marked demo database", () => {
    const before = Number(scalar("SELECT COUNT(*) FROM orders"));
    delete process.env.RMS_ALLOW_RESET;
    expect(() => prepareDemoOpeningDay()).toThrow(/requires/);
    process.env.RMS_ALLOW_RESET = "1";
    const version = get<{ value: string }>("SELECT value FROM settings WHERE key = 'seed_version'")!.value;
    run("DELETE FROM settings WHERE key = 'seed_version'");
    expect(() => prepareDemoOpeningDay()).toThrow(/without the demo seed marker/);
    run("INSERT INTO settings (key,value) VALUES ('seed_version', ?)", version);
    expect(Number(scalar("SELECT COUNT(*) FROM orders"))).toBe(before);
  });

  it("rolls back removed activity if preparing opening balances fails", () => {
    const before = Number(scalar("SELECT COUNT(*) FROM orders"));
    db().exec("CREATE TEMP TRIGGER fail_opening BEFORE INSERT ON inventory_transactions BEGIN SELECT RAISE(ABORT, 'opening insert failed'); END");
    try { expect(() => prepareDemoOpeningDay()).toThrow(/opening insert failed/); }
    finally { db().exec("DROP TRIGGER fail_opening"); }
    expect(Number(scalar("SELECT COUNT(*) FROM orders"))).toBe(before);
  });

  it("retains restaurant setup and stock but removes customers and activity", () => {
    const stock = all("SELECT id,current_stock FROM inventory_items ORDER BY id");
    const staff = all("SELECT id,name,is_active FROM employees ORDER BY id");
    const menu = all("SELECT id,name,price FROM menu_items ORDER BY id");
    const summary = prepareDemoOpeningDay();
    expect(summary.cleared.orders).toBeGreaterThan(400);
    expect(all("SELECT id,current_stock FROM inventory_items ORDER BY id")).toEqual(stock);
    expect(all("SELECT id,name,is_active FROM employees ORDER BY id")).toEqual(staff);
    expect(all("SELECT id,name,price FROM menu_items ORDER BY id")).toEqual(menu);
    for (const table of ["orders", "order_items", "payments", "waitlist_parties", "reservations", "table_guests", "table_sessions", "service_requests", "loyalty_accounts", "guest_reviews", "email_receipts", "time_entries", "z_reports", "waste_log"]) {
      expect(Number(scalar(`SELECT COUNT(*) FROM ${table}`)), table).toBe(0);
    }
    expect(Number(scalar("SELECT COUNT(*) FROM tables WHERE status = 'available' AND guests = 0 AND server_id IS NULL AND seated_at IS NULL"))).toBe(21);
    expect(Number(scalar("SELECT COUNT(*) FROM business_days"))).toBe(1);
    expect(get<{ status: string }>("SELECT status FROM business_days WHERE business_date = ?", businessDateNow())?.status).toBe("open");
    const metrics = buildMetrics();
    expect(metrics.netSalesToday).toBe(0);
    expect(metrics.openOrders + metrics.sentOrders + metrics.pendingKds + metrics.staffClockedIn).toBe(0);
    expect(all("PRAGMA foreign_key_check")).toHaveLength(0);
  });

  it("does not reintroduce sample orders on a subsequent seed or preparation", () => {
    expect(seedIfEmpty().seeded).toBe(false);
    prepareDemoOpeningDay();
    expect(Number(scalar("SELECT COUNT(*) FROM orders"))).toBe(0);
    expect(Number(scalar("SELECT COUNT(*) FROM business_days"))).toBe(1);
    expect(Number(scalar("SELECT COUNT(*) FROM inventory_transactions"))).toBe(Number(scalar("SELECT COUNT(*) FROM inventory_items")));
  });
});
