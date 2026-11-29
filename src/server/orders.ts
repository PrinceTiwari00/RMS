/**
 * Order service — ticket lifecycle and price-at-time snapshots.
 *
 * Every line locks the menu price and each modifier adjustment at the moment it
 * is rung in, so a later price change can never rewrite history. Totals for a
 * live ticket are always derived (lines + discounts + current tax settings);
 * the stored money columns are the frozen snapshot written when the check closes.
 */
import { notifyKitchenOrder } from "@/server/notifications";
import { all, get, run, tx, uuid } from "@/db/client";
import { badRequest, conflict, forbidden, notFound } from "@/server/router";
import { can } from "@/domain/permissions";
import { verifyManagerPin } from "@/server/staff";
import { getSettings, stationName } from "@/server/settings";
import { validateModifierSelection } from "@/server/menu";
import { assertStock, stockLink, whole, deductSellableStock, resizePostedStock } from "@/server/sellable-stock";
import { audit } from "@/server/audit";
import { priceOrder, resolveDiscount } from "@/domain/pricing";
import { canBump, initialKdsStatus, urgency } from "@/domain/kds";
import { businessDateNow, elapsedMinutes, nowStamp } from "@/domain/time";
import { emitEvent } from "@/server/events";
import type { Course, KdsStatus } from "@/domain/kds";
import type { OrderLine, OrderSnapshot, SessionUser, Tender } from "@/types";

export const ORDER_STATUSES = ["open", "sent", "closed", "voided"] as const;
export const ORDER_CHANNELS = ["dine_in", "takeout", "delivery", "qr"] as const;

interface OrderRow {
  id: string;
  check_number: number | null;
  table_id: string | null;
  terminal_id: string | null;
  server_id: string | null;
  status: string;
  channel: string;
  guests: number;
  subtotal: number;
  discount: number;
  vat: number;
  service_charge: number;
  tip: number;
  total: number;
  qr_token: string | null;
  session_id: string | null;
  guest_id: string | null;
  approval_status: string | null;
  approved_at: string | null;
  approved_by: string | null;
  guest_name: string;
  note: string;
  business_date: string | null;
  created_at: string;
  sent_at: string | null;
  fired_at: string | null;
  closed_at: string | null;
  table_label: string | null;
  server_name: string | null;
}

interface LineRow {
  requires_preparation: number;
  stock_item_id: string | null;
  stock_units_per_sale: number;
  stock_deducted: number;
  id: string;
  order_id: string;
  menu_item_id: string | null;
  name_snapshot: string;
  quantity: number;
  price_at_time: number;
  course: string;
  station: string;
  seat: number;
  note: string;
  kds_status: string;
  is_void: number;
  void_reason: string | null;
  created_at: string;
  sent_at: string | null;
  ready_at: string | null;
  bumped_at: string | null;
  picked_up_at: string | null;
  picked_up_by: string | null;
  served_at: string | null;
  served_by: string | null;
}

interface LineModifierRow {
  id: string;
  order_item_id: string;
  modifier_id: string | null;
  group_name: string;
  name_snapshot: string;
  price_at_time: number;
}

const ORDER_SELECT = `
  SELECT o.*, t.label AS table_label, e.name AS server_name
    FROM orders o
    LEFT JOIN tables t ON t.id = o.table_id
    LEFT JOIN employees e ON e.id = o.server_id`;

export function nextCheckNumber(): number {
  const row = get<{ next: number }>("SELECT COALESCE(MAX(check_number), 1000) + 1 AS next FROM orders");
  return Number(row?.next ?? 1001);
}

function loadLines(orderId: string): OrderLine[] {
  const rows = all<LineRow>("SELECT * FROM order_items WHERE order_id = ? ORDER BY created_at, rowid", orderId);
  const modifiers = all<LineModifierRow>("SELECT * FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)", orderId);
  const byLine = new Map<string, LineModifierRow[]>();
  for (const modifier of modifiers) {
    const list = byLine.get(modifier.order_item_id) ?? [];
    list.push(modifier);
    byLine.set(modifier.order_item_id, list);
  }
  return rows.map((row) => mapLine(row, byLine.get(row.id) ?? []));
}

function mapLine(row: LineRow, modifiers: LineModifierRow[]): OrderLine {
  const lineModifiers = modifiers.map((modifier) => ({
    id: modifier.id,
    modifierId: modifier.modifier_id,
    groupName: modifier.group_name,
    name: modifier.name_snapshot,
    price: modifier.price_at_time,
  }));
  const modifierTotal = lineModifiers.reduce((total, modifier) => total + modifier.price, 0);
  const effectiveUnitPrice = row.price_at_time + modifierTotal;
  const isVoid = Boolean(row.is_void);
  const minutesElapsed = elapsedMinutes(row.sent_at ?? row.created_at);
  return {
    id: row.id,
    orderId: row.order_id,
    menuItemId: row.menu_item_id,
    name: row.name_snapshot,
    quantity: row.quantity,
    unitPrice: row.price_at_time,
    effectiveUnitPrice,
    lineTotal: isVoid ? 0 : effectiveUnitPrice * row.quantity,
    course: row.course as Course,
    station: row.station,
    stationName: stationName(row.station),
    seat: row.seat,
    note: row.note,
    kdsStatus: row.kds_status as KdsStatus,
    requiresPreparation: Boolean(row.requires_preparation),
    urgency: urgency(row.kds_status as KdsStatus, row.course, minutesElapsed),
    isVoid,
    voidReason: row.void_reason,
    createdAt: row.created_at,
    sentAt: row.sent_at,
    readyAt: row.ready_at,
    bumpedAt: row.bumped_at,
    pickedUpAt: row.picked_up_at ?? null,
    pickedUpBy: row.picked_up_by ?? null,
    servedAt: row.served_at ?? null,
    servedBy: row.served_by ?? null,
    minutesElapsed,
    modifiers: lineModifiers,
  };
}

function loadTenders(orderId: string): Tender[] {
  return all<{ id: string; method: string; payment_category: "cash" | "bank" | null; amount: number; tip: number; label: string; auth_code: string | null; last4: string | null; status: string; created_at: string }>(
    "SELECT * FROM payments WHERE order_id = ? ORDER BY created_at,rowid",
    orderId,
  ).map((row) => ({
    id: row.id,
    method: row.method as Tender["method"],
    paymentCategory: row.payment_category,
    amount: row.amount,
    tip: row.tip,
    label: row.label,
    authCode: row.auth_code,
    last4: row.last4,
    status: row.status,
    createdAt: row.created_at,
  }));
}

function loadDiscounts(orderId: string): OrderSnapshot["discounts"] {
  return all<{ id: string; kind: string; value: number; amount: number; reason: string; approved_by: string | null; created_at: string; actor: string | null }>(
    `SELECT d.*, e.name AS actor FROM order_discounts d LEFT JOIN employees e ON e.id = d.approved_by
      WHERE d.order_id = ? ORDER BY d.created_at`,
    orderId,
  ).map((row) => ({
    id: row.id,
    kind: row.kind as "amount" | "percent",
    value: row.value,
    amount: row.amount,
    reason: row.reason,
    approvedBy: row.actor ?? "—",
    createdAt: row.created_at,
  }));
}

export function buildSnapshot(row: OrderRow): OrderSnapshot {
  const items = loadLines(row.id);
  const activeItems = items.filter((line) => !line.isVoid);
  const discountRows = loadDiscounts(row.id);
  const discountTotal = discountRows.reduce((total, entry) => total + entry.amount, 0);
  const settings = getSettings();
  const pricing = priceOrder(
    items.map((line) => ({
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      modifiers: line.modifiers.map((modifier) => ({ price: modifier.price })),
      isVoid: line.isVoid,
    })),
    discountTotal,
    { vatRate: settings.vatRate, vatInclusive: settings.vatInclusive, serviceChargeRate: settings.serviceChargeRate },
  );
  const tip = row.status === "closed" ? row.tip : loadTenders(row.id).reduce((total, tender) => total + tender.tip, 0);
  const statuses = activeItems.map((line) => line.kdsStatus);
  const oldest = activeItems
    .filter((line) => line.kdsStatus !== "READY")
    .reduce((max, line) => Math.max(max, line.minutesElapsed), 0);

  return {
    id: row.id,
    checkNumber: row.check_number,
    tableId: row.table_id,
    tableLabel: row.table_label ?? (row.channel === "takeout" ? "Takeout" : row.channel === "qr" ? "QR order" : "—"),
    terminalId: row.terminal_id,
    serverId: row.server_id,
    serverName: row.server_name ?? "—",
    status: row.status as OrderSnapshot["status"],
    channel: row.channel as OrderSnapshot["channel"],
    guests: row.guests,
    qrToken: row.qr_token,
    sessionId: row.session_id ?? null,
    guestId: row.guest_id ?? null,
    approvalStatus: row.approval_status === "pending_staff" ? "pending_staff" : "approved",
    approvedAt: row.approved_at ?? null,
    approvedBy: row.approved_by ?? null,
    guestName: row.guest_name,
    note: row.note,
    businessDate: row.business_date,
    createdAt: row.created_at,
    sentAt: row.sent_at,
    firedAt: row.fired_at,
    closedAt: row.closed_at,
    items,
    activeItems,
    subtotal: pricing.subtotal,
    discount: pricing.discount,
    taxable: pricing.taxable,
    vat: pricing.vat,
    serviceCharge: pricing.serviceCharge,
    tip,
    total: pricing.total,
    grandTotal: pricing.total + tip,
    itemCount: pricing.itemCount,
    allReady: activeItems.length > 0 && activeItems.every((line) => line.kdsStatus === "READY"),
    canBump: canBump(statuses),
    hasHold: activeItems.some((line) => line.kdsStatus === "HOLD"),
    minutesOpen: elapsedMinutes(row.created_at),
    oldestItemMinutes: oldest,
    tenders: loadTenders(row.id),
    discounts: discountRows,
  };
}

export function getOrder(orderId: string): OrderSnapshot | null {
  const row = get<OrderRow>(`${ORDER_SELECT} WHERE o.id = ?`, orderId);
  return row ? buildSnapshot(row) : null;
}

export function requireOrder(orderId: string): OrderSnapshot {
  const order = getOrder(orderId);
  if (!order) throw notFound("Ticket not found");
  return order;
}

/** Every ticket that is not yet closed, newest first. */
export function getActiveOrders(): OrderSnapshot[] {
  const rows = all<OrderRow>(`${ORDER_SELECT} WHERE o.status IN ('open','sent') ORDER BY o.created_at DESC`);
  return rows.map(buildSnapshot);
}

export function getClosedOrders(businessDate: string, limit = 100): OrderSnapshot[] {
  const rows = all<OrderRow>(
    `${ORDER_SELECT} WHERE o.status = 'closed' AND o.business_date = ? ORDER BY o.closed_at DESC LIMIT ?`,
    businessDate,
    limit,
  );
  return rows.map(buildSnapshot);
}

export interface CreateOrderInput {
  tableId?: string | null;
  guests?: number;
  channel?: string;
  serverId?: string | null;
  terminalId?: string | null;
  guestName?: string;
  note?: string;
  qrToken?: string | null;
  sessionId?: string | null;
  guestId?: string | null;
  approvalStatus?: "pending_staff" | "approved";
}

export function createOrder(input: CreateOrderInput, actor?: SessionUser | null): OrderSnapshot {
  if (get<{ status: string }>("SELECT status FROM business_days WHERE business_date = ?", businessDateNow())?.status === "closed") {
    throw conflict("The business day is closed. New tickets must use the next open business day.");
  }
  const channel = (ORDER_CHANNELS as readonly string[]).includes(input.channel ?? "") ? (input.channel as string) : "dine_in";
  const guests = Math.max(1, Math.round(Number(input.guests ?? 1)));
  const id = uuid();
  const approvalStatus = input.approvalStatus === "pending_staff" ? "pending_staff" : "approved";
  run(
    `INSERT INTO orders (id, check_number, table_id, terminal_id, server_id, status, channel, guests,
       qr_token, session_id, guest_id, approval_status, guest_name, note, business_date, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    nextCheckNumber(),
    input.tableId ?? null,
    input.terminalId ?? "term-pos-1",
    input.serverId ?? actor?.id ?? null,
    channel,
    guests,
    input.qrToken ?? null,
    input.sessionId ?? (input.tableId ? get<{ id: string }>("SELECT id FROM table_sessions WHERE table_id=? AND status='active' ORDER BY opened_at DESC LIMIT 1", input.tableId)?.id : null) ?? null,
    input.guestId ?? null,
    approvalStatus,
    input.guestName ?? "",
    input.note ?? "",
    businessDateNow(),
    nowStamp(),
  );
  const created = requireOrder(id);
  emitEvent("order.created", { orderId: id, tableId: created.tableId, sessionId: created.sessionId });
  return created;
}

export interface AddLineInput {
  menuItemId: string;
  quantity?: number;
  /** option ids from modifier groups */
  modifiers?: string[];
  note?: string;
  seat?: number;
  holdForApproval?: boolean;
}

/** Cancel an unpaid ticket while retaining its record and any kitchen voids. */
export function cancelOrder(orderId: string, reason: string, actor: SessionUser, managerPin?: string): OrderSnapshot {
  if (!can(actor.permissions, "pos.open")) throw forbidden("missing permission: pos.open");
  const explanation = String(reason ?? "").trim();
  if (explanation.length < 3 || explanation.length > 280) throw badRequest("Enter a cancellation reason between 3 and 280 characters");
  const result = tx(() => {
    const order = requireOrder(orderId);
    if (order.status === "closed" || order.tenders.length) throw conflict("This ticket has a payment. Use the payment/refund workflow instead of cancellation.");
    if (order.status === "voided") return order;
    const sent = Boolean(order.sentAt || order.items.some((line) => line.sentAt));
    let approver: SessionUser | null = null;
    if (sent) {
      const settings = getSettings();
      approver = can(actor.permissions, "admin.users") || (!settings.managerPinForVoid && can(actor.permissions, "pos.void"))
        ? actor : verifyManagerPin(managerPin ?? "");
    }
    const stamp = nowStamp();
    for (const line of order.activeItems) {
      resizePostedStock(line.id, 0, actor);
      if (line.sentAt) {
        run("INSERT INTO voids (id,order_id,order_item_id,item_name,amount,reason,voided_by,created_at,business_date) VALUES (?,?,?,?,?,?,?,?,?)", uuid(), order.id, line.id, line.name, line.lineTotal, explanation, approver?.id ?? actor.id, stamp, order.businessDate ?? businessDateNow());
      }
    }
    run("UPDATE order_items SET is_void=1,void_reason=?,kds_status='READY' WHERE order_id=? AND is_void=0", explanation, order.id);
    run("UPDATE orders SET status='voided',closed_at=? WHERE id=? AND status IN ('open','sent')", stamp, order.id);
    if (order.tableId && !get("SELECT id FROM orders WHERE table_id=? AND status IN ('open','sent')", order.tableId)) {
      run("UPDATE tables SET status=?,guests=0,server_id=NULL,seated_at=NULL WHERE id=?", sent ? "dirty" : "available", order.tableId);
      run("UPDATE table_sessions SET status='closed',closed_at=? WHERE table_id=? AND status='active'", stamp, order.tableId);
      run("UPDATE service_requests SET status='resolved',resolved_at=COALESCE(resolved_at,?) WHERE table_id=? AND status!='resolved'", stamp, order.tableId);
    }
    audit(actor, "pos.cancel", "order", order.id, `Ticket #${order.checkNumber ?? ""}: ${explanation}${approver ? `; approved by ${approver.name}` : ""}`);
    return requireOrder(orderId);
  });
  emitEvent("order.updated", { orderId, tableId: result.tableId });
  emitEvent("kds.updated", { orderId, tableId: result.tableId });
  emitEvent("floor.updated", { tableId: result.tableId });
  emitEvent("session.updated", { tableId: result.tableId });
  return result;
}

/** Staff POS creation owns seating and the ticket in one atomic operation. */
export function createStaffOrder(input: CreateOrderInput, actor: SessionUser): OrderSnapshot {
  const guests = Number(input.guests ?? 1);
  if (!Number.isInteger(guests) || guests < 1) throw badRequest("Guests must be a positive whole number");
  const channel = input.channel ?? "dine_in";
  if (!["dine_in", "takeout", "delivery"].includes(channel)) throw badRequest("Choose dine-in, takeaway or delivery");
  if (input.tableId && channel !== "dine_in") throw badRequest("Only dine-in tickets can occupy a table");
  const created = tx(() => {
    if (input.tableId) {
      const table = get<{ label: string; status: string; capacity: number }>("SELECT label, status, capacity FROM tables WHERE id = ?", input.tableId);
      if (!table) throw notFound("Table not found");
      if (table.status !== "available" && table.status !== "seated") throw conflict(`Table ${table.label} is ${table.status}. Choose an available table.`);
      if (get("SELECT id FROM orders WHERE table_id = ? AND status IN ('open','sent')", input.tableId)) throw conflict(`Table ${table.label} already has an active ticket. Open that ticket instead.`);
      if (guests > table.capacity) throw badRequest(`Table ${table.label} seats ${table.capacity}; choose a larger table for ${guests} guests`);
      run("UPDATE tables SET status = 'seated', guests = ?, server_id = ?, seated_at = COALESCE(seated_at, ?) WHERE id = ?", guests, input.serverId ?? actor.id, nowStamp(), input.tableId);
    }
    return createOrder({ ...input, guests, channel }, actor);
  });
  if (created.tableId) emitEvent("floor.updated", { tableId: created.tableId });
  return created;
}

/** A failed item must roll back the entire submitted batch and its modifiers. */
export function addLines(orderId: string, lines: AddLineInput[], actor?: SessionUser | null): OrderSnapshot {
  if (!lines.length || lines.length > 100) throw badRequest("Submit between 1 and 100 ticket lines");
  return tx(() => {
    let order = requireOrder(orderId);
    const before = new Set(order.items.map(line => line.id));
    for (const line of lines) order = addLine(orderId, line, actor);
    if (order.status === "sent") notifyKitchenOrder(order, order.activeItems.filter(line => !before.has(line.id) && line.kdsStatus !== "HOLD"), order.items.at(-1)!.id);
    return order;
  });
}

export function addLine(orderId: string, input: AddLineInput, actor?: SessionUser | null): OrderSnapshot {
  const order = requireOrder(orderId);
  if (order.status === "closed" || order.status === "voided") throw badRequest("That ticket is no longer active");

  const item = get<{ id: string; name: string; price: number; course: string; station: string; category_id: string | null; is_available: number; requires_preparation: number }>(
    "SELECT id, name, price, course, station, category_id, is_available, requires_preparation FROM menu_items WHERE id = ?",
    input.menuItemId,
  );
  if (!item) throw notFound("Menu item not found");
  if (!item.is_available) throw badRequest(`${item.name} is 86'd — it is not available right now`);

  const quantity = whole(Number(input.quantity ?? 1), "Sale quantity", 1);
  if (!Number.isFinite(quantity)) throw badRequest("Quantity must be a positive number");

  const resolved = validateModifierSelection(item.id, input.modifiers ?? []);
  // Category routing is snapshotted onto the new line. Later configuration
  // changes therefore cannot move food that is already on a station screen.
  const routedStation = getSettings().kdsRouting[item.category_id ?? ""] || item.station;
  const lineId = uuid();
  const stamp = nowStamp();

  tx(() => {
    const initialKds = input.holdForApproval ? "HOLD" : "PENDING";
    const stock = stockLink(item.id);
    assertStock(stock?.inventory_item_id ?? null, stock?.units_per_sale ?? 1, quantity, "", stock?.sale_unit);
    const lineSentAt = input.holdForApproval ? null : order.sentAt ?? null;
    run(
      `INSERT INTO order_items (id, order_id, menu_item_id, name_snapshot, quantity, price_at_time, course,
         station, seat, note, kds_status, is_void, created_at, sent_at, requires_preparation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      lineId,
      orderId,
      item.id,
      item.name,
      quantity,
      item.price, // price locked at time of sale
      item.course,
      routedStation,
      Math.max(0, Math.round(Number(input.seat ?? 0))),
      String(input.note ?? "").slice(0, 280),
      initialKds,
      stamp,
      lineSentAt,
      item.requires_preparation,
    );
    run("UPDATE order_items SET stock_item_id = ?, stock_units_per_sale = ? WHERE id = ?", stock?.inventory_item_id ?? null, stock?.units_per_sale ?? 1, lineId);
    if (order.status === "sent" && !input.holdForApproval) deductSellableStock(orderId, actor ?? null, [lineId]);
    for (const modifier of resolved) {
      run(
        `INSERT INTO order_item_modifiers (id, order_item_id, modifier_id, group_name, name_snapshot, price_at_time)
         VALUES (?, ?, ?, ?, ?, ?)`,
        uuid(),
        lineId,
        modifier.id,
        modifier.groupName,
        modifier.name,
        modifier.price,
      );
    }
    if (input.holdForApproval) {
      run("UPDATE orders SET approval_status = 'pending_staff' WHERE id = ?", orderId);
    } else if (order.sentAt) {
      // A line added to a ticket that is already on the pass routes immediately
      // (entrees wait for the next fire so the table still lands together).
      run("UPDATE order_items SET kds_status = ?, ready_at = ? WHERE id = ?", item.requires_preparation ? initialKdsStatus(item.course) : "READY", item.requires_preparation ? null : stamp, lineId);
    }
  });
  void actor;
  const updated = requireOrder(orderId);
  emitEvent("order.updated", { orderId, tableId: updated.tableId, sessionId: updated.sessionId, station: routedStation });
  return updated;
}

export function updateLine(
  orderId: string,
  lineId: string,
  patch: { quantity?: number; note?: string; seat?: number; modifiers?: string[] },
  actor: SessionUser | null = null,
): OrderSnapshot {
  const line = get<LineRow>("SELECT * FROM order_items WHERE id = ? AND order_id = ?", lineId, orderId);
  if (!line) throw notFound("Ticket line not found");
  if (line.is_void) throw badRequest("A voided line cannot be edited");
  const order = requireOrder(orderId);
  if (order.status === "closed" || order.status === "voided") throw badRequest("That ticket is no longer active");
  if (line.sent_at && patch.modifiers) throw badRequest("Modifiers are locked once the item has gone to the kitchen");

  const quantity = patch.quantity !== undefined ? whole(Number(patch.quantity), "Sale quantity", 1) : line.quantity;
  if (quantity !== line.quantity && (line.picked_up_at || line.served_at)) throw badRequest("This item has already been collected. Add another line for additional items");
  if (quantity > line.quantity && line.requires_preparation && line.kds_status === "READY") throw badRequest("This food is already ready. Add another line so the extra quantity reaches the kitchen");
  tx(() => {
    if (line.stock_deducted) resizePostedStock(lineId, quantity, actor);
    else assertStock(line.stock_item_id, line.stock_units_per_sale, quantity, lineId);
    run(
      "UPDATE order_items SET quantity = ?, note = ?, seat = ? WHERE id = ?",
      quantity,
      patch.note !== undefined ? String(patch.note).slice(0, 280) : line.note,
      patch.seat !== undefined ? Math.max(0, Math.round(Number(patch.seat))) : line.seat,
      lineId,
    );
    if (patch.modifiers && line.menu_item_id) {
      const resolved = validateModifierSelection(line.menu_item_id, patch.modifiers);
      run("DELETE FROM order_item_modifiers WHERE order_item_id = ?", lineId);
      for (const modifier of resolved) {
        run(
          `INSERT INTO order_item_modifiers (id, order_item_id, modifier_id, group_name, name_snapshot, price_at_time)
           VALUES (?, ?, ?, ?, ?, ?)`,
          uuid(),
          lineId,
          modifier.id,
          modifier.groupName,
          modifier.name,
          modifier.price,
        );
      }
    }
  });
  return requireOrder(orderId);
}

/**
 * Remove a line. Before the ticket reaches the kitchen the row is deleted;
 * after that it becomes an audited void so the kitchen is told to stop and the
 * Z-report can account for the lost sale.
 */
export function removeLine(orderId: string, lineId: string, reason: string, actor: SessionUser | null, approver: SessionUser | null = null): OrderSnapshot {
  const line = get<LineRow>("SELECT * FROM order_items WHERE id = ? AND order_id = ?", lineId, orderId);
  if (!line) throw notFound("Ticket line not found");
  const order = requireOrder(orderId);
  if (order.status === "closed" || order.status === "voided") throw badRequest("That ticket is no longer active");
  if (line.is_void) return order;

  if (!line.sent_at) {
    tx(() => {
      resizePostedStock(lineId, 0, actor ?? null);
      run("DELETE FROM order_item_modifiers WHERE order_item_id = ?", lineId);
      run("DELETE FROM order_items WHERE id = ?", lineId);
    });
    return requireOrder(orderId);
  }

  const amount = lineTotalOf(lineId);
  tx(() => {
    resizePostedStock(lineId, 0, actor ?? null);
    run("UPDATE order_items SET is_void = 1, void_reason = ?, kds_status = 'READY' WHERE id = ?", reason || "Removed by staff", lineId);
    run(
      `INSERT INTO voids (id, order_id, order_item_id, item_name, amount, reason, voided_by, created_at, business_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uuid(),
      orderId,
      lineId,
      line.name_snapshot,
      amount,
      reason || "Removed by staff",
      approver?.id ?? actor?.id ?? null,
      nowStamp(),
      order.businessDate ?? businessDateNow(),
    );
  });
  audit(
    actor,
    "pos.void",
    "order_item",
    lineId,
    `${line.name_snapshot} × ${line.quantity} — ${reason || "no reason given"}${approver ? ` · approved by ${approver.name}` : ""}`,
  );
  return requireOrder(orderId);
}

export function lineTotalOf(lineId: string): number {
  const line = get<LineRow>("SELECT * FROM order_items WHERE id = ?", lineId);
  if (!line || line.is_void) return 0;
  const modifierTotal = Number(
    get<{ total: number }>("SELECT COALESCE(SUM(price_at_time), 0) AS total FROM order_item_modifiers WHERE order_item_id = ?", lineId)?.total ?? 0,
  );
  return (line.price_at_time + modifierTotal) * line.quantity;
}

/** Send the ticket to the kitchen: appetizers/drinks release, entrees hold (QR tickets fire all stations immediately). */
export function sendToKitchen(orderId: string, actor: SessionUser | null, options: { fireAllCourses?: boolean } = {}): OrderSnapshot {
  const order = requireOrder(orderId);
  if (order.status !== "open") throw badRequest("Only an open ticket can be sent to the kitchen");
  if (!order.activeItems.length) throw badRequest("An empty ticket cannot be sent to the kitchen");

  const fireAll = options.fireAllCourses ?? order.channel === "qr";
  const stamp = nowStamp();
  tx(() => {
    const changed = run(
      "UPDATE orders SET status = 'sent', sent_at = ?, approval_status = 'approved', approved_at = COALESCE(approved_at, ?), approved_by = COALESCE(approved_by, ?) WHERE id = ? AND status = 'open'",
      stamp,
      stamp,
      actor?.id ?? null,
      orderId,
    ).changes;
    if (!changed) throw badRequest("That ticket has already been sent");
    deductSellableStock(orderId, actor);
    for (const line of order.activeItems) {
      const nextKds = !line.requiresPreparation ? "READY" : fireAll ? "PENDING" : initialKdsStatus(line.course);
      run(
        "UPDATE order_items SET kds_status = ?, sent_at = COALESCE(sent_at, ?), ready_at = ? WHERE id = ? AND kds_status IN ('PENDING','HOLD') AND sent_at IS NULL",
        nextKds,
        stamp,
        line.requiresPreparation ? null : stamp,
        line.id,
      );
    }
    notifyKitchenOrder(order, order.activeItems, "initial");
    // Any line added before the send but already stamped keeps its status.
    run("UPDATE order_items SET sent_at = COALESCE(sent_at, ?) WHERE order_id = ?", stamp, orderId);
    if (order.tableId) {
      run(
        "UPDATE tables SET status = CASE WHEN status IN ('available','seated') THEN 'ordered' ELSE status END, seated_at = COALESCE(seated_at, ?) WHERE id = ?",
        stamp,
        order.tableId,
      );
    }
    audit(actor, "pos.send", "order", orderId, `${order.activeItems.length} line(s) to the kitchen`);
  });
  const updated = requireOrder(orderId);
  emitEvent("order.approved", { orderId, tableId: updated.tableId, sessionId: updated.sessionId });
  emitEvent("kds.updated", { orderId, tableId: updated.tableId });
  emitEvent("floor.updated", { tableId: updated.tableId });
  return updated;
}

/**
 * Staff Console approval for incoming QR / pending-staff orders.
 * Handles both initial approval (open -> sent) and follow-up QR rounds on an already-sent ticket.
 */
export function approveOrder(orderId: string, actor: SessionUser | null): OrderSnapshot {
  const order = requireOrder(orderId);
  if (order.status === "closed" || order.status === "voided") {
    throw badRequest("This order can no longer be sent to the kitchen");
  }
  if (order.status === "open") {
    return sendToKitchen(orderId, actor, { fireAllCourses: true });
  }
  const stamp = nowStamp();
  tx(() => {
    run(
      "UPDATE orders SET approval_status = 'approved', approved_at = ?, approved_by = ? WHERE id = ?",
      stamp,
      actor?.id ?? null,
      orderId,
    );
    run(
      "UPDATE order_items SET kds_status = CASE WHEN requires_preparation=1 THEN 'PENDING' ELSE 'READY' END, sent_at = COALESCE(sent_at, ?), ready_at = CASE WHEN requires_preparation=0 THEN ? ELSE ready_at END WHERE order_id = ? AND kds_status = 'HOLD'",
      stamp,
      stamp,
      orderId,
    );
    deductSellableStock(orderId, actor);
    notifyKitchenOrder(order, order.activeItems.filter(line => line.kdsStatus === "HOLD"), `approval:${order.items.at(-1)?.id}`);
    audit(actor, "pos.approve", "order", orderId, `QR ticket #${order.checkNumber ?? ""} sent to kitchen`);
  });
  const updated = requireOrder(orderId);
  emitEvent("order.approved", { orderId, tableId: updated.tableId, sessionId: updated.sessionId });
  emitEvent("kds.updated", { orderId, tableId: updated.tableId });
  emitEvent("floor.updated", { tableId: updated.tableId });
  return updated;
}

/** Fire the held entrees so the whole table lands together. */
export function fireEntrees(orderId: string, actor: SessionUser | null): OrderSnapshot {
  const order = requireOrder(orderId);
  if (order.status !== "sent") throw badRequest("Send the ticket to the kitchen before firing");
  const held = order.activeItems.filter((line) => line.kdsStatus === "HOLD");
  if (!held.length) throw badRequest("Nothing is on hold for this ticket");
  tx(() => {
    run("UPDATE order_items SET kds_status = 'PENDING' WHERE order_id = ? AND kds_status = 'HOLD'", orderId);
    run("UPDATE orders SET fired_at = COALESCE(fired_at, ?) WHERE id = ?", nowStamp(), orderId);
  });
  audit(actor, "pos.fire", "order", orderId, `${held.length} entree line(s) fired`);
  return requireOrder(orderId);
}

export interface DiscountInput {
  kind: "amount" | "percent";
  /** paisa for an amount discount, whole percent for a percent discount */
  value: number;
  reason: string;
  lineId?: string | null;
}

export function applyDiscount(orderId: string, input: DiscountInput, actor: SessionUser | null, approver: SessionUser | null = null): OrderSnapshot {
  const order = requireOrder(orderId);
  if (order.status === "closed" || order.status === "voided") throw badRequest("That ticket is no longer active");
  const base = input.lineId ? lineTotalOf(input.lineId) : order.subtotal;
  const amount = resolveDiscount(base, input.kind, input.value);
  if (amount <= 0) throw badRequest("Discount must be greater than zero");
  const reason = String(input.reason ?? "").trim() || "Not specified";

  const id = uuid();
  run(
    `INSERT INTO order_discounts (id, order_id, order_item_id, kind, value, amount, reason, approved_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    orderId,
    input.lineId ?? null,
    input.kind,
    input.kind === "percent" ? Math.round(input.value * 100) : amount,
    amount,
    reason,
    approver?.id ?? actor?.id ?? null,
    nowStamp(),
  );
  audit(
    actor,
    "pos.discount",
    "order",
    orderId,
    `${input.kind} ${input.kind === "percent" ? `${input.value}%` : `${amount / 100}`} — ${reason}${approver ? ` · approved by ${approver.name}` : ""}`,
  );
  return requireOrder(orderId);
}

export function removeDiscount(orderId: string, discountId: string, actor: SessionUser | null): OrderSnapshot {
  const changed = run("DELETE FROM order_discounts WHERE id = ? AND order_id = ?", discountId, orderId).changes;
  if (!changed) throw notFound("Discount not found");
  audit(actor, "pos.discount.remove", "order", orderId, discountId);
  return requireOrder(orderId);
}

export function updateOrderMeta(
  orderId: string,
  patch: { guests?: number; note?: string; guestName?: string; channel?: string },
): OrderSnapshot {
  const row = get<OrderRow>(`${ORDER_SELECT} WHERE o.id = ?`, orderId);
  if (!row) throw notFound("Ticket not found");
  if (row.status === "closed" || row.status === "voided") throw badRequest("That ticket is no longer active");
  run(
    "UPDATE orders SET guests = ?, note = ?, guest_name = ?, channel = ? WHERE id = ?",
    patch.guests !== undefined ? Math.max(1, Math.round(Number(patch.guests))) : row.guests,
    patch.note !== undefined ? String(patch.note).slice(0, 280) : row.note,
    patch.guestName !== undefined ? String(patch.guestName).slice(0, 120) : row.guest_name,
    patch.channel && (ORDER_CHANNELS as readonly string[]).includes(patch.channel) ? patch.channel : row.channel,
    orderId,
  );
  return requireOrder(orderId);
}

/** Move a ticket to another table (both must allow it). */
export function transferOrder(orderId: string, toTableId: string, actor: SessionUser | null): OrderSnapshot {
  const order = requireOrder(orderId);
  if (order.status === "closed" || order.status === "voided") throw badRequest("A closed or cancelled ticket cannot be moved");
  const target = get<{ id: string; status: string; label: string }>("SELECT id, status, label FROM tables WHERE id = ?", toTableId);
  if (!target) throw notFound("Target table not found");
  if (target.status !== "available") throw badRequest(`Table ${target.label} is ${target.status}`);
  const source = order.tableId ? get<{ id: string; status: string }>("SELECT id, status FROM tables WHERE id = ?", order.tableId) : null;

  tx(() => {
    run("UPDATE orders SET table_id = ? WHERE id = ?", toTableId, orderId);
    if (source) run("UPDATE tables SET status = 'available', guests = 0, server_id = NULL, seated_at = NULL WHERE id = ?", source.id);
    run(
      "UPDATE tables SET status = ?, guests = ?, server_id = ?, seated_at = COALESCE(seated_at, ?) WHERE id = ?",
      order.status === "sent" ? "ordered" : "seated",
      order.guests,
      order.serverId,
      nowStamp(),
      toTableId,
    );
  });
  audit(actor, "floor.transfer", "order", orderId, `moved to table ${target.label}`);
  return requireOrder(orderId);
}
