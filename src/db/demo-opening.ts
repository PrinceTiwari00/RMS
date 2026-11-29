import { all, get, isPostgres, run, tx, uuid } from "@/db/client";
import { businessDateNow, nowStamp } from "@/domain/time";

// Child rows first; foreign-key enforcement stays enabled throughout the reset.
const ACTIVITY_TABLES = [
  "staff_notification_reads", "staff_notifications",
  "quiz_answers", "quiz_participants", "quiz_matches", "email_receipts",
  "guest_reviews", "service_requests", "loyalty_ledger", "table_visit_requests", "table_guests",
  "table_sessions", "loyalty_accounts", "guest_alerts", "waitlist_parties",
  "reservations", "order_discounts", "order_item_modifiers", "voids",
  "payments", "order_items", "orders", "day_book_entries", "cash_counts", "z_reports",
  "business_days", "attendance_punches", "time_entries", "shift_swaps", "waste_log",
  "inventory_counts", "inventory_transactions", "inventory_adjustments", "order_requests", "audit_log",
] as const;

/** Explicit demo-only preparation; never called automatically during startup. */
export function prepareDemoOpeningDay() {
  if (process.env.RMS_ENV !== "demo" || process.env.NODE_ENV === "production" || process.env.RMS_ALLOW_RESET !== "1") {
    throw new Error("Opening-day preparation requires RMS_ENV=demo, RMS_ALLOW_RESET=1 and a non-production Node environment.");
  }
  const marker = get<{ value: string }>("SELECT value FROM settings WHERE key = 'seed_version'")?.value;
  if (!marker?.startsWith("rms-demo")) throw new Error("Refusing to clear a restaurant without the demo seed marker.");
  const date = businessDateNow();
  const stamp = nowStamp();
  const float = Number(get<{ value: string }>("SELECT value FROM settings WHERE key = 'cash_float'")?.value ?? 0);
  if (!Number.isSafeInteger(float) || float < 0) throw new Error("Configure a valid opening cash float before preparing the demo.");

  return tx(() => {
    const cleared: Record<string, number> = {};
    for (const table of ACTIVITY_TABLES) cleared[table] = run(`DELETE FROM ${table}`).changes;
    run("UPDATE tables SET status = 'available', guests = 0, server_id = NULL, seated_at = NULL");
    run("UPDATE qr_tokens SET scans = 0");
    // Keep configured stock exactly as it is, as the opening balance. Old sales,
    // waste and count examples must not remain in the new day's inventory ledger.
    for (const item of all<{ id: string; current_stock: number }>("SELECT id, current_stock FROM inventory_items")) {
      run("INSERT INTO inventory_transactions (id, inventory_item_id, delta, reason, reference_id, actor, created_at, business_date) VALUES (?, ?, ?, 'adjustment', 'demo-opening-balance', 'Demo opening balance', ?, ?)", uuid(), item.id, item.current_stock, stamp, date);
    }
    run("INSERT INTO business_days (id, business_date, opened_at, opening_float, status, notes) VALUES (?, ?, ?, ?, 'open', 'Fresh demo opening: no customer activity')", uuid(), date, stamp, float);
    run("INSERT INTO settings (key, value, updated_at) VALUES ('demo_opening_date', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", date, stamp);
    run("INSERT INTO audit_log (id, actor_name, action, entity_type, detail, created_at) VALUES (?, 'system', 'demo.opening', 'demo', 'Prepared opening day; configuration and opening stock retained.', ?)", uuid(), stamp);
    if (!isPostgres() && all("PRAGMA foreign_key_check").length) throw new Error("Opening-day foreign-key verification failed; reset rolled back.");
    return { date, openingFloat: float, cleared };
  });
}
