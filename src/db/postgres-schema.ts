/**
 * PostgreSQL / Neon DDL for RMS.
 *
 * Mirrors `src/db/control-schema.sql`, `src/db/schema.sql`, and all additive
 * column/index/trigger migrations in `src/db/client.ts` so a fresh or existing
 * Neon database boots idempotently with zero external migration tooling.
 *
 * Design notes:
 * - Control-plane tables live in schema `rms_control`.
 * - Each restaurant tenant gets its own isolated PostgreSQL schema
 *   (e.g. `tenant_terai_kitchen`), preserving RMS's physical per-restaurant
 *   isolation inside a single Neon database.
 * - Money, counts, and millisecond epochs use `BIGINT` (parsed back to JS
 *   `number` via pg type parser OID 20), matching SQLite's 64-bit `INTEGER`.
 * - Fractional recipe/stock quantities use `DOUBLE PRECISION` (IEEE-754 64-bit
 *   float), matching SQLite's 64-bit `REAL` and JavaScript `number`.
 * - Tables queried by SQLite's implicit `rowid` expose `rowid BIGSERIAL` for
 *   deterministic insertion-order tie-breaking and cursor pagination.
 */

export const POSTGRES_UTC_NOW_DEFAULT =
  "to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";

export const POSTGRES_CONTROL_SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_users (
  rowid          BIGSERIAL,
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL,
  name           TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  is_active      BIGINT NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  last_signin_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_users_email_nocase ON platform_users (LOWER(email));

CREATE TABLE IF NOT EXISTS tenants (
  rowid              BIGSERIAL,
  id                 TEXT PRIMARY KEY,
  code               TEXT NOT NULL,
  name               TEXT NOT NULL,
  tagline            TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'active',
  plan               TEXT NOT NULL DEFAULT 'standard',
  contact_name       TEXT NOT NULL DEFAULT '',
  contact_email      TEXT NOT NULL DEFAULT '',
  contact_phone      TEXT NOT NULL DEFAULT '',
  notes              TEXT NOT NULL DEFAULT '',
  db_file            TEXT NOT NULL,
  admin_employee_id  TEXT NOT NULL DEFAULT '',
  admin_name         TEXT NOT NULL DEFAULT '',
  pin_length         BIGINT NOT NULL DEFAULT 4,
  created_by         TEXT,
  created_at         TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  updated_at         TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  suspended_at       TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_code_nocase ON tenants (LOWER(code));
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_audit (
  rowid       BIGSERIAL,
  id          TEXT PRIMARY KEY,
  actor_id    TEXT,
  actor_email TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL,
  tenant_id   TEXT,
  tenant_code TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_platform_audit_created ON platform_audit(created_at DESC);

CREATE TABLE IF NOT EXISTS tenant_admin_resets (
  rowid      BIGSERIAL,
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL,
  actor_id   TEXT,
  reason     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
`;

export const POSTGRES_TENANT_SCHEMA = `
-- ============================================================ BUSINESS CONFIG
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

CREATE TABLE IF NOT EXISTS terminals (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  area      TEXT NOT NULL DEFAULT 'main',
  kind      TEXT NOT NULL DEFAULT 'pos',
  is_active BIGINT NOT NULL DEFAULT 1
);

-- ================================================================== RBAC / HR
CREATE TABLE IF NOT EXISTS roles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  hourly_rate BIGINT NOT NULL DEFAULT 0,
  is_system   BIGINT NOT NULL DEFAULT 0,
  sort_order  BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id    TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE IF NOT EXISTS employees (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  role_id    TEXT REFERENCES roles(id),
  pin        TEXT NOT NULL,
  initials   TEXT NOT NULL DEFAULT '',
  color      TEXT NOT NULL DEFAULT '#137c70',
  phone      TEXT,
  is_active  BIGINT NOT NULL DEFAULT 1,
  hire_date  TEXT,
  created_at TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_employees_pin ON employees(pin);

CREATE TABLE IF NOT EXISTS audit_log (
  rowid       BIGSERIAL,
  id          TEXT PRIMARY KEY,
  actor_id    TEXT,
  actor_name  TEXT,
  action      TEXT NOT NULL,
  entity_type TEXT,
  entity_id   TEXT,
  detail      TEXT,
  created_at  TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at DESC);

-- ====================================================================== MENU
CREATE TABLE IF NOT EXISTS categories (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  icon       TEXT NOT NULL DEFAULT '🍽',
  color      TEXT NOT NULL DEFAULT '#137c70',
  sort_order BIGINT NOT NULL DEFAULT 0,
  is_active  BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS menu_items (
  id                      TEXT PRIMARY KEY,
  category_id             TEXT REFERENCES categories(id),
  name                    TEXT NOT NULL,
  description             TEXT NOT NULL DEFAULT '',
  price                   BIGINT NOT NULL DEFAULT 0,
  cost                    BIGINT NOT NULL DEFAULT 0,
  course                  TEXT NOT NULL DEFAULT 'entree',
  station                 TEXT NOT NULL DEFAULT 'grill',
  allergens               TEXT NOT NULL DEFAULT '',
  prep_minutes            BIGINT NOT NULL DEFAULT 8,
  spice_level             BIGINT NOT NULL DEFAULT 0,
  upsell_item_id          TEXT,
  upsell_discount_percent BIGINT NOT NULL DEFAULT 20,
  requires_preparation    BIGINT NOT NULL DEFAULT 1 CHECK(requires_preparation IN (0,1)),
  emoji                   TEXT NOT NULL DEFAULT '🍽',
  is_available            BIGINT NOT NULL DEFAULT 1,
  is_featured             BIGINT NOT NULL DEFAULT 0,
  sort_order              BIGINT NOT NULL DEFAULT 0,
  created_at              TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  updated_at              TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_menu_category ON menu_items(category_id, sort_order);

CREATE TABLE IF NOT EXISTS modifier_groups (
  id           TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  min_select   BIGINT NOT NULL DEFAULT 0,
  max_select   BIGINT NOT NULL DEFAULT 0,
  is_required  BIGINT NOT NULL DEFAULT 0,
  sort_order   BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS modifiers (
  id           TEXT PRIMARY KEY,
  group_id     TEXT NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  price        BIGINT NOT NULL DEFAULT 0,
  is_default   BIGINT NOT NULL DEFAULT 0,
  is_available BIGINT NOT NULL DEFAULT 1,
  sort_order   BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_modifiers_group ON modifiers(group_id, sort_order);

CREATE TABLE IF NOT EXISTS prep_sheets (
  id           TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL UNIQUE REFERENCES menu_items(id) ON DELETE CASCADE,
  station      TEXT NOT NULL DEFAULT 'grill',
  allergens    TEXT NOT NULL DEFAULT '',
  plating      TEXT NOT NULL DEFAULT '',
  steps        TEXT NOT NULL DEFAULT '[]',
  updated_at   TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

-- ================================================================ FLOOR PLAN
CREATE TABLE IF NOT EXISTS sections (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#137c70',
  sort_order BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tables (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  section_id TEXT REFERENCES sections(id),
  capacity   BIGINT NOT NULL DEFAULT 4,
  shape      TEXT NOT NULL DEFAULT 'round',
  x          DOUBLE PRECISION NOT NULL DEFAULT 0,
  y          DOUBLE PRECISION NOT NULL DEFAULT 0,
  w          DOUBLE PRECISION NOT NULL DEFAULT 12,
  h          DOUBLE PRECISION NOT NULL DEFAULT 12,
  rotation   DOUBLE PRECISION NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'available',
  guests     BIGINT NOT NULL DEFAULT 0,
  server_id  TEXT REFERENCES employees(id),
  seated_at  TEXT,
  sort_order BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tables_section ON tables(section_id);

-- ==================================================================== ORDERS
CREATE TABLE IF NOT EXISTS orders (
  id              TEXT PRIMARY KEY,
  check_number    BIGINT,
  table_id        TEXT REFERENCES tables(id),
  terminal_id     TEXT REFERENCES terminals(id),
  server_id       TEXT REFERENCES employees(id),
  status          TEXT NOT NULL DEFAULT 'open',
  channel         TEXT NOT NULL DEFAULT 'dine_in',
  guests          BIGINT NOT NULL DEFAULT 1,
  subtotal        BIGINT NOT NULL DEFAULT 0,
  discount        BIGINT NOT NULL DEFAULT 0,
  vat             BIGINT NOT NULL DEFAULT 0,
  service_charge  BIGINT NOT NULL DEFAULT 0,
  tip             BIGINT NOT NULL DEFAULT 0,
  total           BIGINT NOT NULL DEFAULT 0,
  qr_token        TEXT,
  session_id      TEXT,
  guest_id        TEXT,
  approval_status TEXT NOT NULL DEFAULT 'approved',
  approved_at     TEXT,
  approved_by     TEXT,
  guest_name      TEXT NOT NULL DEFAULT '',
  note            TEXT NOT NULL DEFAULT '',
  business_date   TEXT,
  created_at      TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  sent_at         TEXT,
  fired_at        TEXT,
  closed_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id);
CREATE INDEX IF NOT EXISTS idx_orders_bdate ON orders(business_date);

CREATE TABLE IF NOT EXISTS order_items (
  rowid                BIGSERIAL,
  id                   TEXT PRIMARY KEY,
  order_id             TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id         TEXT REFERENCES menu_items(id),
  name_snapshot        TEXT NOT NULL,
  quantity             BIGINT NOT NULL DEFAULT 1,
  price_at_time        BIGINT NOT NULL,
  course               TEXT NOT NULL DEFAULT 'entree',
  station              TEXT NOT NULL DEFAULT 'grill',
  seat                 BIGINT NOT NULL DEFAULT 0,
  note                 TEXT NOT NULL DEFAULT '',
  kds_status           TEXT NOT NULL DEFAULT 'PENDING',
  requires_preparation BIGINT NOT NULL DEFAULT 1 CHECK(requires_preparation IN (0,1)),
  is_void              BIGINT NOT NULL DEFAULT 0,
  void_reason          TEXT,
  created_at           TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  sent_at              TEXT,
  ready_at             TEXT,
  bumped_at            TEXT,
  picked_up_at         TEXT,
  picked_up_by         TEXT,
  served_at            TEXT,
  served_by            TEXT,
  stock_item_id        TEXT,
  stock_units_per_sale BIGINT NOT NULL DEFAULT 1,
  stock_deducted       BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_station ON order_items(station, kds_status);

CREATE TABLE IF NOT EXISTS kitchen_preparations (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  batch_number BIGINT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','cooking','ready')),
  revision     BIGINT NOT NULL DEFAULT 0,
  content_key  TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  started_at   TEXT,
  ready_at     TEXT,
  UNIQUE(order_id, batch_number)
);

CREATE TABLE IF NOT EXISTS kitchen_preparation_items (
  order_item_id  TEXT PRIMARY KEY REFERENCES order_items(id) ON DELETE CASCADE,
  preparation_id TEXT NOT NULL REFERENCES kitchen_preparations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_kitchen_preparation_items ON kitchen_preparation_items(preparation_id);

CREATE TABLE IF NOT EXISTS order_item_modifiers (
  rowid         BIGSERIAL,
  id            TEXT PRIMARY KEY,
  order_item_id TEXT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  modifier_id   TEXT REFERENCES modifiers(id),
  group_name    TEXT NOT NULL DEFAULT '',
  name_snapshot TEXT NOT NULL,
  price_at_time BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_oim_item ON order_item_modifiers(order_item_id);

CREATE TABLE IF NOT EXISTS order_discounts (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id TEXT REFERENCES order_items(id),
  kind          TEXT NOT NULL DEFAULT 'amount',
  value         BIGINT NOT NULL DEFAULT 0,
  amount        BIGINT NOT NULL DEFAULT 0,
  reason        TEXT NOT NULL DEFAULT '',
  approved_by   TEXT,
  created_at    TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

CREATE TABLE IF NOT EXISTS voids (
  id            TEXT PRIMARY KEY,
  order_id      TEXT REFERENCES orders(id) ON DELETE SET NULL,
  order_item_id TEXT,
  item_name     TEXT NOT NULL DEFAULT '',
  amount        BIGINT NOT NULL DEFAULT 0,
  reason        TEXT NOT NULL DEFAULT '',
  voided_by     TEXT,
  created_at    TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  business_date TEXT
);
CREATE INDEX IF NOT EXISTS idx_voids_bdate ON voids(business_date);

-- ================================================================== PAYMENTS
CREATE TABLE IF NOT EXISTS payments (
  rowid            BIGSERIAL,
  id               TEXT PRIMARY KEY,
  order_id         TEXT REFERENCES orders(id) ON DELETE SET NULL,
  method           TEXT NOT NULL DEFAULT 'cash',
  payment_category TEXT CHECK(payment_category IN ('cash','bank')),
  amount           BIGINT NOT NULL DEFAULT 0,
  tip              BIGINT NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'captured',
  label            TEXT NOT NULL DEFAULT '',
  auth_code        TEXT,
  last4            TEXT,
  card_token       TEXT,
  created_at       TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  business_date    TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_bdate ON payments(business_date);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);

CREATE TABLE IF NOT EXISTS order_requests (
  scope       TEXT NOT NULL,
  request_id  TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (scope, request_id)
);

CREATE TABLE IF NOT EXISTS day_book_entries (
  sequence        BIGSERIAL PRIMARY KEY,
  id              TEXT NOT NULL UNIQUE,
  request_id      TEXT NOT NULL UNIQUE,
  business_date   TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK(kind IN ('income','expense')),
  amount          BIGINT NOT NULL CHECK(amount > 0),
  category        TEXT NOT NULL,
  method          TEXT NOT NULL,
  description     TEXT NOT NULL,
  party           TEXT NOT NULL DEFAULT '',
  reference       TEXT NOT NULL DEFAULT '',
  created_by      TEXT REFERENCES employees(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  voided_at       TEXT,
  voided_by       TEXT,
  void_reason     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_day_book_date ON day_book_entries(business_date, created_at);

-- =========================================================== HOST / WAITLIST
CREATE TABLE IF NOT EXISTS waitlist_parties (
  id             TEXT PRIMARY KEY,
  guest_name     TEXT NOT NULL,
  phone          TEXT NOT NULL DEFAULT '',
  party_size     BIGINT NOT NULL DEFAULT 2,
  status         TEXT NOT NULL DEFAULT 'waiting',
  quoted_minutes BIGINT NOT NULL DEFAULT 20,
  notes          TEXT NOT NULL DEFAULT '',
  table_id       TEXT REFERENCES tables(id),
  business_date  TEXT,
  created_at     TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  notified_at    TEXT,
  seated_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_waitlist_bdate ON waitlist_parties(business_date, created_at);

CREATE TABLE IF NOT EXISTS reservations (
  id             TEXT PRIMARY KEY,
  guest_name     TEXT NOT NULL,
  phone          TEXT NOT NULL DEFAULT '',
  party_size     BIGINT NOT NULL DEFAULT 2,
  reservation_at TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'confirmed',
  table_id       TEXT REFERENCES tables(id),
  source         TEXT NOT NULL DEFAULT 'phone',
  notes          TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_reservations_at ON reservations(reservation_at);

CREATE TABLE IF NOT EXISTS guest_alerts (
  id         TEXT PRIMARY KEY,
  party_id   TEXT NOT NULL,
  channel    TEXT NOT NULL DEFAULT 'sms',
  message    TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

-- ================================================================= INVENTORY
CREATE TABLE IF NOT EXISTS vendors (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  contact_name   TEXT NOT NULL DEFAULT '',
  email          TEXT NOT NULL DEFAULT '',
  phone          TEXT NOT NULL DEFAULT '',
  address        TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  payment_terms  TEXT NOT NULL DEFAULT 'net_15',
  min_order      BIGINT NOT NULL DEFAULT 0,
  lead_time_days BIGINT NOT NULL DEFAULT 2,
  edi_enabled    BIGINT NOT NULL DEFAULT 0,
  cutoff_time    TEXT NOT NULL DEFAULT '17:00',
  preferred      BIGINT NOT NULL DEFAULT 0,
  is_active      BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id                  TEXT PRIMARY KEY,
  sku                 TEXT NOT NULL DEFAULT '',
  name                TEXT NOT NULL,
  category            TEXT NOT NULL DEFAULT 'produce',
  unit                TEXT NOT NULL DEFAULT 'kg',
  current_stock       DOUBLE PRECISION NOT NULL DEFAULT 0,
  unit_cost           BIGINT NOT NULL DEFAULT 0,
  storage_location    TEXT NOT NULL DEFAULT 'walk-in',
  avg_daily_usage     DOUBLE PRECISION NOT NULL DEFAULT 0,
  max_daily_usage     DOUBLE PRECISION NOT NULL DEFAULT 0,
  lead_time_days      DOUBLE PRECISION NOT NULL DEFAULT 2,
  max_lead_time_days  DOUBLE PRECISION NOT NULL DEFAULT 3,
  par_level           DOUBLE PRECISION NOT NULL DEFAULT 0,
  pack_size           DOUBLE PRECISION NOT NULL DEFAULT 1,
  low_stock_threshold DOUBLE PRECISION NOT NULL DEFAULT 0,
  vendor_id           TEXT REFERENCES vendors(id),
  is_active           BIGINT NOT NULL DEFAULT 1,
  tracking_mode       TEXT NOT NULL DEFAULT 'legacy',
  sale_mode           TEXT NOT NULL DEFAULT 'both' CHECK(sale_mode IN ('piece','packed','both')),
  created_at          TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_inventory_vendor ON inventory_items(vendor_id);
CREATE INDEX IF NOT EXISTS idx_inventory_sku_normalized ON inventory_items(UPPER(BTRIM(sku)));

CREATE TABLE IF NOT EXISTS menu_stock_links (
  menu_item_id      TEXT PRIMARY KEY REFERENCES menu_items(id) ON DELETE CASCADE,
  inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id),
  units_per_sale    BIGINT NOT NULL CHECK(units_per_sale > 0),
  sale_unit         TEXT NOT NULL DEFAULT 'piece'
);

CREATE TABLE IF NOT EXISTS recipes (
  menu_item_id      TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  quantity_required DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_modifier       BIGINT NOT NULL DEFAULT 0,
  modifier_id       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (menu_item_id, inventory_item_id, modifier_id)
);
CREATE INDEX IF NOT EXISTS idx_recipes_modifier ON recipes(modifier_id);

CREATE TABLE IF NOT EXISTS inventory_transactions (
  id                TEXT PRIMARY KEY,
  inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  delta             DOUBLE PRECISION NOT NULL,
  reason            TEXT NOT NULL,
  reference_id      TEXT,
  actor             TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  business_date     TEXT
);
CREATE INDEX IF NOT EXISTS idx_inv_tx_item ON inventory_transactions(inventory_item_id, created_at DESC);

CREATE TABLE IF NOT EXISTS inventory_adjustments (
  rowid              BIGSERIAL,
  id                 TEXT PRIMARY KEY,
  inventory_item_id  TEXT NOT NULL REFERENCES inventory_items(id),
  item_name          TEXT NOT NULL,
  sku                TEXT NOT NULL,
  previous_quantity  BIGINT NOT NULL CHECK(previous_quantity >= 0),
  new_quantity       BIGINT NOT NULL CHECK(new_quantity >= 0),
  difference         BIGINT NOT NULL CHECK(difference = new_quantity - previous_quantity),
  unit               TEXT NOT NULL CHECK(unit = 'pieces'),
  entered_quantity   BIGINT NOT NULL CHECK(entered_quantity >= 0),
  sale_unit          TEXT NOT NULL CHECK(sale_unit IN ('piece','packet')),
  pack_size_snapshot BIGINT NOT NULL CHECK(pack_size_snapshot > 0),
  previous_stock     BIGINT NOT NULL CHECK(previous_stock >= 0),
  new_stock          BIGINT NOT NULL CHECK(new_stock >= 0),
  reserved_pieces    BIGINT NOT NULL CHECK(reserved_pieces >= 0),
  reason             TEXT NOT NULL CHECK(length(btrim(reason)) > 0),
  actor_id           TEXT NOT NULL,
  actor_name         TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  audit_id           TEXT NOT NULL UNIQUE REFERENCES audit_log(id)
);
CREATE INDEX IF NOT EXISTS idx_inventory_adjustments_created ON inventory_adjustments(created_at DESC);

CREATE TABLE IF NOT EXISTS waste_log (
  rowid              BIGSERIAL,
  id                 TEXT PRIMARY KEY,
  inventory_item_id  TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  quantity           DOUBLE PRECISION NOT NULL,
  reason             TEXT NOT NULL DEFAULT 'spoiled',
  notes              TEXT NOT NULL DEFAULT '',
  logged_by          TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  business_date      TEXT,
  item_name_snapshot TEXT,
  sku_snapshot       TEXT,
  unit_snapshot      TEXT,
  entered_quantity   DOUBLE PRECISION,
  sale_unit          TEXT CHECK(sale_unit IN ('piece','packet')),
  pack_size_snapshot BIGINT,
  logged_by_id       TEXT
);
CREATE INDEX IF NOT EXISTS idx_waste_bdate ON waste_log(business_date);
CREATE INDEX IF NOT EXISTS idx_waste_created ON waste_log(created_at DESC);

CREATE TABLE IF NOT EXISTS inventory_counts (
  id                TEXT PRIMARY KEY,
  inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  expected          DOUBLE PRECISION NOT NULL DEFAULT 0,
  counted           DOUBLE PRECISION NOT NULL DEFAULT 0,
  variance          DOUBLE PRECISION NOT NULL DEFAULT 0,
  counted_by        TEXT NOT NULL DEFAULT '',
  applied           BIGINT NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  business_date     TEXT
);

-- =========================================================== PURCHASE ORDERS
CREATE TABLE IF NOT EXISTS purchase_orders (
  id            TEXT PRIMARY KEY,
  po_number     TEXT NOT NULL,
  vendor_id     TEXT NOT NULL REFERENCES vendors(id),
  status        TEXT NOT NULL DEFAULT 'draft',
  expected_date TEXT,
  notes         TEXT NOT NULL DEFAULT '',
  total         BIGINT NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  approved_at   TEXT,
  sent_at       TEXT,
  received_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status, created_at DESC);

CREATE TABLE IF NOT EXISTS po_items (
  id                 TEXT PRIMARY KEY,
  po_id              TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  inventory_item_id  TEXT NOT NULL REFERENCES inventory_items(id),
  quantity_packs     DOUBLE PRECISION NOT NULL DEFAULT 1,
  unit_price         BIGINT NOT NULL DEFAULT 0,
  pack_size_snapshot BIGINT
);

CREATE TABLE IF NOT EXISTS po_transmissions (
  id          TEXT PRIMARY KEY,
  po_id       TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  channel     TEXT NOT NULL DEFAULT 'pdf_email',
  destination TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'queued',
  attempts    BIGINT NOT NULL DEFAULT 0,
  reference   TEXT NOT NULL DEFAULT '',
  payload     TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

-- ==================================================================== LABOR
CREATE TABLE IF NOT EXISTS shifts (
  id            TEXT PRIMARY KEY,
  employee_id   TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  starts_at     TEXT NOT NULL,
  ends_at       TEXT NOT NULL,
  break_minutes BIGINT NOT NULL DEFAULT 30,
  note          TEXT NOT NULL DEFAULT '',
  station       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'scheduled',
  created_at    TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_shifts_start ON shifts(starts_at);

CREATE TABLE IF NOT EXISTS availability (
  id          TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  weekday     BIGINT NOT NULL,
  starts      TEXT NOT NULL DEFAULT '09:00',
  ends        TEXT NOT NULL DEFAULT '22:00',
  unavailable BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS shift_swaps (
  id           TEXT PRIMARY KEY,
  shift_id     TEXT NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL,
  requested_to TEXT NOT NULL DEFAULT '',
  reason       TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'pending',
  decided_by   TEXT,
  decided_at   TEXT,
  created_at   TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

CREATE TABLE IF NOT EXISTS time_entries (
  id               TEXT PRIMARY KEY,
  employee_id      TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  clock_in         TEXT NOT NULL,
  clock_out        TEXT,
  break_minutes    BIGINT NOT NULL DEFAULT 0,
  regular_hours    DOUBLE PRECISION NOT NULL DEFAULT 0,
  overtime_hours   DOUBLE PRECISION NOT NULL DEFAULT 0,
  hourly_rate      BIGINT NOT NULL DEFAULT 0,
  business_date    TEXT,
  edited           BIGINT NOT NULL DEFAULT 0,
  edit_reason      TEXT,
  edited_by        TEXT,
  ot_approved      BIGINT NOT NULL DEFAULT 0,
  source           TEXT NOT NULL DEFAULT 'pin',
  source_ref       TEXT,
  break_started_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_time_entries_bdate ON time_entries(business_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entries_source_ref ON time_entries(source_ref) WHERE source_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS attendance_devices (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  ip               TEXT NOT NULL,
  port             BIGINT NOT NULL DEFAULT 4370,
  encrypted_key    TEXT NOT NULL DEFAULT '',
  enabled          BIGINT NOT NULL DEFAULT 1,
  auto_sync        BIGINT NOT NULL DEFAULT 0,
  interval_seconds BIGINT NOT NULL DEFAULT 60,
  last_attempt     BIGINT NOT NULL DEFAULT 0,
  last_success     TEXT,
  last_error       TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance_device_users (
  device_id   TEXT NOT NULL REFERENCES attendance_devices(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  PRIMARY KEY(device_id, user_id),
  UNIQUE(device_id, employee_id)
);

CREATE TABLE IF NOT EXISTS attendance_punches (
  id             TEXT PRIMARY KEY,
  employee_id    TEXT REFERENCES employees(id) ON DELETE SET NULL,
  device_id      TEXT REFERENCES attendance_devices(id) ON DELETE SET NULL,
  device_user_id TEXT,
  source         TEXT NOT NULL,
  kind           TEXT NOT NULL,
  punched_at     TEXT NOT NULL,
  event_key      TEXT NOT NULL UNIQUE,
  received_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attendance_punches_employee ON attendance_punches(employee_id, punched_at);

-- ============================================== BUSINESS DAY / Z-REPORT / QR
CREATE TABLE IF NOT EXISTS business_days (
  id                       TEXT PRIMARY KEY,
  business_date            TEXT NOT NULL UNIQUE,
  opened_at                TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  closed_at                TEXT,
  opening_float            BIGINT NOT NULL DEFAULT 0,
  opening_bank             BIGINT NOT NULL DEFAULT 0,
  opening_confirmed        BIGINT NOT NULL DEFAULT 0,
  opening_source_report_id TEXT,
  carried_from_report_id   TEXT,
  reopened_at              TEXT,
  reopened_by              TEXT,
  expected_cash            BIGINT NOT NULL DEFAULT 0,
  counted_cash             BIGINT,
  variance                 BIGINT,
  status                   TEXT NOT NULL DEFAULT 'open',
  notes                    TEXT NOT NULL DEFAULT '',
  closed_by                TEXT,
  closed_by_id             TEXT,
  expected_bank            BIGINT,
  actual_bank              BIGINT,
  bank_variance            BIGINT,
  reconcile_draft          TEXT,
  reconcile_revision       BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cash_counts (
  rowid           BIGSERIAL,
  id              TEXT PRIMARY KEY,
  business_day_id TEXT NOT NULL REFERENCES business_days(id) ON DELETE CASCADE,
  denomination    TEXT NOT NULL,
  expected_count  BIGINT NOT NULL DEFAULT 0,
  counted_count   BIGINT NOT NULL DEFAULT 0,
  counted_by      TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

CREATE TABLE IF NOT EXISTS z_reports (
  rowid           BIGSERIAL,
  id              TEXT PRIMARY KEY,
  business_day_id TEXT NOT NULL REFERENCES business_days(id) ON DELETE CASCADE,
  business_date   TEXT NOT NULL,
  generated_at    TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  payload         TEXT NOT NULL DEFAULT '{}',
  superseded_at   TEXT,
  superseded_by   TEXT,
  superseded_reason TEXT NOT NULL DEFAULT ''
);
ALTER TABLE z_reports ADD COLUMN IF NOT EXISTS superseded_at TEXT;
ALTER TABLE z_reports ADD COLUMN IF NOT EXISTS superseded_by TEXT;
ALTER TABLE z_reports ADD COLUMN IF NOT EXISTS superseded_reason TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_z_reports_date ON z_reports(business_date);

CREATE TABLE IF NOT EXISTS qr_tokens (
  token      TEXT PRIMARY KEY,
  table_id   TEXT REFERENCES tables(id) ON DELETE CASCADE,
  is_active  BIGINT NOT NULL DEFAULT 1,
  scans      BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

-- ======================================= TABLE SESSIONS, ENGAGEMENT & REVIEWS
CREATE TABLE IF NOT EXISTS table_sessions (
  id        TEXT PRIMARY KEY,
  table_id  TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  qr_token  TEXT,
  status    TEXT NOT NULL DEFAULT 'active',
  opened_at TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_table_sessions_table ON table_sessions(table_id, status);

CREATE TABLE IF NOT EXISTS table_guests (
  id                 TEXT PRIMARY KEY,
  session_id         TEXT NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  initials           TEXT NOT NULL DEFAULT 'G',
  color              TEXT NOT NULL DEFAULT '#e85a2a',
  loyalty_account_id TEXT,
  joined_at          TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  last_seen_at       TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_table_guests_session ON table_guests(session_id);

CREATE TABLE IF NOT EXISTS table_visit_requests (
  id              TEXT PRIMARY KEY,
  table_id        TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  session_id      TEXT REFERENCES table_sessions(id) ON DELETE CASCADE,
  guest_id        TEXT REFERENCES table_guests(id) ON DELETE CASCADE,
  credential_hash TEXT NOT NULL UNIQUE,
  source_hash     TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK(kind IN ('start','join')),
  guest_name      TEXT NOT NULL,
  party_size      BIGINT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined','expired')),
  note            TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  decided_at      TEXT,
  decided_by      TEXT,
  expires_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_visit_requests_queue ON table_visit_requests(status, expires_at, table_id);

CREATE TABLE IF NOT EXISTS service_requests (
  id                 TEXT PRIMARY KEY,
  table_id           TEXT NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  session_id         TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  guest_id           TEXT,
  guest_name         TEXT NOT NULL DEFAULT '',
  request_type       TEXT NOT NULL DEFAULT 'call_waiter',
  note               TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'open',
  assigned_waiter_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  acknowledged_at    TEXT,
  resolved_at        TEXT,
  resolved_by        TEXT,
  fulfillment_kind   TEXT,
  fulfilled_at       TEXT,
  fulfilled_quantity BIGINT,
  order_item_id      TEXT
);
CREATE INDEX IF NOT EXISTS idx_service_requests_status ON service_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_requests_table ON service_requests(table_id, status);

CREATE TABLE IF NOT EXISTS guest_reviews (
  id         TEXT PRIMARY KEY,
  order_id   TEXT REFERENCES orders(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  table_id   TEXT REFERENCES tables(id) ON DELETE SET NULL,
  guest_name TEXT NOT NULL DEFAULT '',
  rating     BIGINT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '',
  comment    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_guest_reviews_order ON guest_reviews(order_id);

CREATE TABLE IF NOT EXISTS loyalty_accounts (
  id              TEXT PRIMARY KEY,
  phone           TEXT NOT NULL DEFAULT '',
  email           TEXT NOT NULL DEFAULT '',
  name            TEXT NOT NULL DEFAULT '',
  points          BIGINT NOT NULL DEFAULT 0,
  lifetime_points BIGINT NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  updated_at      TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_loyalty_phone ON loyalty_accounts(phone);
CREATE INDEX IF NOT EXISTS idx_loyalty_email ON loyalty_accounts(email);

CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES loyalty_accounts(id) ON DELETE CASCADE,
  order_id     TEXT REFERENCES orders(id) ON DELETE SET NULL,
  points_delta BIGINT NOT NULL,
  reason       TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

CREATE TABLE IF NOT EXISTS email_receipts (
  id              TEXT PRIMARY KEY,
  order_id        TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  subject         TEXT NOT NULL,
  html_body       TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'sent',
  created_at      TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

CREATE TABLE IF NOT EXISTS quiz_matches (
  id                  TEXT PRIMARY KEY,
  mode                TEXT NOT NULL DEFAULT 'in_table',
  session_id          TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
  challenger_table_id TEXT REFERENCES tables(id) ON DELETE SET NULL,
  opponent_table_id   TEXT REFERENCES tables(id) ON DELETE SET NULL,
  status              TEXT NOT NULL DEFAULT 'active',
  current_round       BIGINT NOT NULL DEFAULT 1,
  total_rounds        BIGINT NOT NULL DEFAULT 5,
  question_ids        TEXT NOT NULL DEFAULT '[]',
  round_started_at    TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  created_at          TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);

CREATE TABLE IF NOT EXISTS quiz_participants (
  id           TEXT PRIMARY KEY,
  match_id     TEXT NOT NULL REFERENCES quiz_matches(id) ON DELETE CASCADE,
  guest_id     TEXT,
  table_id     TEXT REFERENCES tables(id) ON DELETE SET NULL,
  display_name TEXT NOT NULL,
  avatar_color TEXT NOT NULL DEFAULT '#e85a2a',
  score        BIGINT NOT NULL DEFAULT 0,
  joined_at    TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT})
);
CREATE INDEX IF NOT EXISTS idx_quiz_participants_match ON quiz_participants(match_id);

CREATE TABLE IF NOT EXISTS quiz_answers (
  id              TEXT PRIMARY KEY,
  match_id        TEXT NOT NULL REFERENCES quiz_matches(id) ON DELETE CASCADE,
  round_number    BIGINT NOT NULL,
  participant_id  TEXT NOT NULL REFERENCES quiz_participants(id) ON DELETE CASCADE,
  selected_index  BIGINT NOT NULL,
  is_correct      BIGINT NOT NULL DEFAULT 0,
  points_earned   BIGINT NOT NULL DEFAULT 0,
  answered_at     TEXT NOT NULL DEFAULT (${POSTGRES_UTC_NOW_DEFAULT}),
  UNIQUE(match_id, round_number, participant_id)
);

CREATE TABLE IF NOT EXISTS staff_notifications (
  sequence   BIGSERIAL PRIMARY KEY,
  id         TEXT NOT NULL UNIQUE,
  event_key  TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  message    TEXT NOT NULL,
  order_id   TEXT,
  table_id   TEXT,
  station    TEXT,
  created_at TEXT NOT NULL,
  created_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_staff_notifications_recent ON staff_notifications(created_ms, kind);

CREATE TABLE IF NOT EXISTS staff_notification_reads (
  notification_id TEXT NOT NULL REFERENCES staff_notifications(id) ON DELETE CASCADE,
  employee_id     TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  read_at         TEXT NOT NULL,
  PRIMARY KEY(notification_id, employee_id)
);

-- =================================================== ADDITIVE COLUMN UPGRADES
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS opening_bank BIGINT NOT NULL DEFAULT 0;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS opening_confirmed BIGINT NOT NULL DEFAULT 0;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS opening_source_report_id TEXT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS carried_from_report_id TEXT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS reopened_at TEXT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS reopened_by TEXT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS expected_bank BIGINT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS actual_bank BIGINT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS bank_variance BIGINT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS closed_by_id TEXT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS reconcile_draft TEXT;
ALTER TABLE business_days ADD COLUMN IF NOT EXISTS reconcile_revision BIGINT NOT NULL DEFAULT 0;
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS spice_level BIGINT NOT NULL DEFAULT 0;
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS upsell_item_id TEXT;
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS upsell_discount_percent BIGINT NOT NULL DEFAULT 20;
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS requires_preparation BIGINT NOT NULL DEFAULT 1;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS requires_preparation BIGINT NOT NULL DEFAULT 1;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS picked_up_at TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS picked_up_by TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS served_at TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS served_by TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS stock_item_id TEXT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS stock_units_per_sale BIGINT NOT NULL DEFAULT 1;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS stock_deducted BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS session_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS guest_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS approved_at TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS approved_by TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_category TEXT;
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS fulfillment_kind TEXT;
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS fulfilled_at TEXT;
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS order_item_id TEXT;
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS fulfilled_quantity BIGINT;
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS tracking_mode TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS sale_mode TEXT NOT NULL DEFAULT 'both';
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS created_at TEXT;
ALTER TABLE waste_log ADD COLUMN IF NOT EXISTS item_name_snapshot TEXT;
ALTER TABLE waste_log ADD COLUMN IF NOT EXISTS sku_snapshot TEXT;
ALTER TABLE waste_log ADD COLUMN IF NOT EXISTS unit_snapshot TEXT;
ALTER TABLE waste_log ADD COLUMN IF NOT EXISTS logged_by_id TEXT;
ALTER TABLE waste_log ADD COLUMN IF NOT EXISTS entered_quantity DOUBLE PRECISION;
ALTER TABLE waste_log ADD COLUMN IF NOT EXISTS sale_unit TEXT;
ALTER TABLE waste_log ADD COLUMN IF NOT EXISTS pack_size_snapshot BIGINT;
ALTER TABLE po_items ADD COLUMN IF NOT EXISTS pack_size_snapshot BIGINT;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'pin';
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS source_ref TEXT;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS break_started_at TEXT;

-- ============================================== INVARIANT TRIGGERS (PL/pgSQL)
CREATE OR REPLACE FUNCTION rms_trg_z_report_one_close() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM z_reports WHERE business_date = NEW.business_date AND superseded_at IS NULL) THEN
    RAISE EXCEPTION 'This business day already has a saved Z Report';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS z_report_one_close ON z_reports;
CREATE TRIGGER z_report_one_close BEFORE INSERT ON z_reports
  FOR EACH ROW EXECUTE FUNCTION rms_trg_z_report_one_close();

CREATE OR REPLACE FUNCTION rms_trg_closed_day_manual_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM business_days WHERE business_date = NEW.business_date AND status = 'closed')
     OR EXISTS (SELECT 1 FROM z_reports WHERE business_date = NEW.business_date AND superseded_at IS NULL) THEN
    RAISE EXCEPTION 'This business day is closed';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS closed_day_manual_insert ON day_book_entries;
CREATE TRIGGER closed_day_manual_insert BEFORE INSERT ON day_book_entries
  FOR EACH ROW EXECUTE FUNCTION rms_trg_closed_day_manual_insert();

CREATE OR REPLACE FUNCTION rms_trg_closed_day_manual_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM business_days WHERE business_date = OLD.business_date AND status = 'closed')
     OR EXISTS (SELECT 1 FROM z_reports WHERE business_date = OLD.business_date AND superseded_at IS NULL) THEN
    RAISE EXCEPTION 'This business day is closed';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS closed_day_manual_update ON day_book_entries;
CREATE TRIGGER closed_day_manual_update BEFORE UPDATE ON day_book_entries
  FOR EACH ROW EXECUTE FUNCTION rms_trg_closed_day_manual_update();

CREATE OR REPLACE FUNCTION rms_trg_closed_day_payment_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  resolved_date TEXT;
BEGIN
  IF NEW.status = 'captured' THEN
    resolved_date := COALESCE(
      NEW.business_date,
      (SELECT business_date FROM orders WHERE id = NEW.order_id),
      substr(NEW.created_at, 1, 10)
    );
    IF EXISTS (SELECT 1 FROM z_reports WHERE business_date = resolved_date AND superseded_at IS NULL) THEN
      RAISE EXCEPTION 'This business day is closed';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS closed_day_payment_insert ON payments;
CREATE TRIGGER closed_day_payment_insert BEFORE INSERT ON payments
  FOR EACH ROW EXECUTE FUNCTION rms_trg_closed_day_payment_insert();

CREATE OR REPLACE FUNCTION rms_trg_closed_day_payment_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  resolved_date TEXT;
BEGIN
  IF NEW.status = 'captured' AND OLD.status IS DISTINCT FROM 'captured' THEN
    resolved_date := COALESCE(
      NEW.business_date,
      (SELECT business_date FROM orders WHERE id = NEW.order_id),
      substr(NEW.created_at, 1, 10)
    );
    IF EXISTS (SELECT 1 FROM z_reports WHERE business_date = resolved_date AND superseded_at IS NULL) THEN
      RAISE EXCEPTION 'This business day is closed';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS closed_day_payment_capture ON payments;
CREATE TRIGGER closed_day_payment_capture BEFORE UPDATE OF status ON payments
  FOR EACH ROW EXECUTE FUNCTION rms_trg_closed_day_payment_capture();

CREATE OR REPLACE FUNCTION rms_trg_inventory_item_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF btrim(COALESCE(NEW.name, '')) = '' THEN
    RAISE EXCEPTION 'Item Name is required';
  END IF;
  IF btrim(COALESCE(NEW.sku, '')) = '' THEN
    RAISE EXCEPTION 'SKU / Item Code is required';
  END IF;
  IF EXISTS (SELECT 1 FROM inventory_items WHERE upper(btrim(sku)) = upper(btrim(NEW.sku))) THEN
    RAISE EXCEPTION 'SKU / Item Code already exists';
  END IF;
  IF NEW.created_at IS NULL OR btrim(NEW.created_at) = '' THEN
    NEW.created_at := ${POSTGRES_UTC_NOW_DEFAULT};
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS inventory_item_insert_validation ON inventory_items;
CREATE TRIGGER inventory_item_insert_validation BEFORE INSERT ON inventory_items
  FOR EACH ROW EXECUTE FUNCTION rms_trg_inventory_item_insert();

CREATE OR REPLACE FUNCTION rms_trg_inventory_item_sku_unique() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF upper(btrim(COALESCE(NEW.sku, ''))) <> upper(btrim(COALESCE(OLD.sku, ''))) THEN
    IF btrim(COALESCE(NEW.sku, '')) = '' THEN
      RAISE EXCEPTION 'SKU / Item Code is required';
    END IF;
    IF EXISTS (SELECT 1 FROM inventory_items WHERE id <> OLD.id AND upper(btrim(sku)) = upper(btrim(NEW.sku))) THEN
      RAISE EXCEPTION 'SKU / Item Code already exists';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS inventory_item_sku_unique ON inventory_items;
CREATE TRIGGER inventory_item_sku_unique BEFORE UPDATE OF sku ON inventory_items
  FOR EACH ROW EXECUTE FUNCTION rms_trg_inventory_item_sku_unique();
`;
