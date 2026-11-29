import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { all, db, get, resetConnection, run, scalar, uuid } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createInventoryItem, getInventoryItem, getInventoryItems, adjustStock, deductForOrder, updateInventoryItem, createCount, applyCount, logWaste } from "@/server/inventory";
import { removeStockLink, setStockLink, whole } from "@/server/sellable-stock";
import { addLine, addLines, cancelOrder, createStaffOrder, getOrder, removeLine, updateLine } from "@/server/orders";
import { createMenuItem, getMenu } from "@/server/menu";
import { closeCheck } from "@/server/checkout";
import { getStaff, signInWithPin } from "@/server/staff";
import { fulfillWaterRequest } from "@/server/water-service";
import { createServiceRequest, ensureActiveSession, getFulfilledTableRequests } from "@/server/engagement";
import { guestView, guestVisitState, resolveToken } from "@/server/customer";
import { getTables } from "@/server/floor";
import type { SessionUser } from "@/types";

process.env.RMS_DB_PATH = ":memory:";
let manager: SessionUser;
beforeAll(() => { seedIfEmpty(); manager = signInWithPin("1357", false).user; });
afterAll(() => resetConnection());

function setup(stock = 120) {
  const created = createInventoryItem({ name: "Test bottled stock", sku: uuid() }, manager);
  updateInventoryItem(created.id, { packSize: 12, unitCost: 2500, unit: "bottle" }, manager);
  if (stock) adjustStock(created.id, stock, "restock", manager);
  const item = getInventoryItem(created.id)!;
  const piece = createMenuItem({ name: "Test single bottle", price: 6000, course: "drink", station: "bar" });
  const packet = createMenuItem({ name: "Test packet of 12", price: 66000, course: "drink", station: "bar" });
  setStockLink(item.id, piece.id, "piece", manager);
  setStockLink(item.id, packet.id, "packet", manager);
  return { item, piece, packet };
}
const ticket = () => createStaffOrder({ guests: 1, channel: "takeout" }, manager);

describe("sellable inventory shared by packets and pieces", () => {
  it("excludes cooking ingredients and posts added pieces to the ledger", () => {
    const { item } = setup();
    expect(getInventoryItems().every(row => row.trackingMode === "sellable")).toBe(true);
    expect(getInventoryItems().some(row => /rice|chicken/i.test(row.name))).toBe(false);
    expect(Number(scalar("SELECT SUM(delta) FROM inventory_transactions WHERE inventory_item_id=?", item.id))).toBe(120);
    expect(item.fullPackets).toBe(10);
    expect(item.loosePieces).toBe(0);
    expect(() => updateInventoryItem(item.id, { unit: "kg" }, manager)).toThrow(/countable unit/);
    expect(() => adjustStock(item.id, 1.5, "restock", manager)).toThrow(/whole/);
    expect(() => updateInventoryItem(item.id, { packSize: 0 }, manager)).toThrow(/whole/);
  });

  it("reserves a packet plus two singles, then settles 14 pieces exactly once", () => {
    const { item, piece, packet } = setup();
    let order = ticket();
    order = addLines(order.id, [{ menuItemId: packet.id }, { menuItemId: piece.id, quantity: 2 }], manager);
    expect(getInventoryItem(item.id)).toMatchObject({ currentStock: 120, reservedPieces: 14, availablePieces: 106 });
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager);
    expect(getInventoryItem(item.id)).toMatchObject({ currentStock: 106, reservedPieces: 0, fullPackets: 8, loosePieces: 10 });
    expect(deductForOrder(order.id, manager).rows).toBe(0);
    expect(Number(scalar("SELECT SUM(delta) FROM inventory_transactions WHERE inventory_item_id=? AND reason='sale'", item.id))).toBe(-14);
    expect(() => closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager)).toThrow(/closed/);
  });

  it("prevents shared-stock overselling across tickets, edits and atomic batches", () => {
    const { item, piece, packet } = setup(13);
    const one = addLine(ticket().id, { menuItemId: packet.id }, manager);
    const two = ticket();
    expect(() => addLine(two.id, { menuItemId: piece.id, quantity: 2 }, manager)).toThrow(/only 1 pieces/);
    expect(() => addLines(two.id, [{ menuItemId: piece.id }, { menuItemId: piece.id }], manager)).toThrow(/only 0 pieces/);
    expect(getOrder(two.id)!.items).toHaveLength(0);
    expect(() => updateLine(one.id, one.items[0].id, { quantity: 2 })).toThrow(/only 13 pieces/);
    expect(() => adjustStock(item.id, -2, "correction", manager)).toThrow(/reserved/);
    expect(() => logWaste({ inventoryItemId: item.id, quantity: 2, reason: "dropped" }, manager)).toThrow(/reserved/);
    expect(() => adjustStock(item.id, -0.5, "correction", manager)).toThrow(/whole/);
    cancelOrder(one.id, "Opened by mistake", manager);
    expect(getInventoryItem(item.id)!.availablePieces).toBe(13);
    const three = addLine(two.id, { menuItemId: packet.id }, manager);
    removeLine(three.id, three.items[0].id, "Wrong item", manager);
    expect(getInventoryItem(item.id)!.reservedPieces).toBe(0);
  });

  it("freezes the selling conversion and leaves ingredient stock untouched", () => {
    const { item, packet } = setup();
    const ingredients = all("SELECT id,current_stock FROM inventory_items WHERE tracking_mode='legacy' ORDER BY id");
    const order = addLine(ticket().id, { menuItemId: packet.id }, manager);
    expect(() => updateInventoryItem(item.id, { packSize: 6 }, manager)).toThrow(/Remove packet menu links/);
    removeStockLink(item.id, packet.id, manager);
    updateInventoryItem(item.id, { packSize: 6 }, manager);
    setStockLink(item.id, packet.id, "packet", manager);
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager);
    expect(getInventoryItem(item.id)!.currentStock).toBe(108);
    expect(all("SELECT id,current_stock FROM inventory_items WHERE tracking_mode='legacy' ORDER BY id")).toEqual(ingredients);
    expect(getMenu().find(row => row.id === packet.id)!.stockUnitsPerSale).toBe(6);
  });

  it("makes sold-out packet options unavailable while allowing remaining singles", () => {
    const { item, piece, packet } = setup(11);
    expect(getMenu().find(row => row.id === packet.id)!.isAvailable).toBe(false);
    expect(getMenu({ onlyAvailable: true }).some(row => row.id === packet.id)).toBe(false);
    expect(getMenu().find(row => row.id === piece.id)!.stockAvailableSales).toBe(11);
    const order = addLine(ticket().id, { menuItemId: piece.id, quantity: 11 }, manager);
    expect(getMenu().find(row => row.id === piece.id)!.isAvailable).toBe(false);
    cancelOrder(order.id, "Wrong ticket", manager);
    expect(getMenu().find(row => row.id === piece.id)!.isAvailable).toBe(true);
    expect(getInventoryItem(item.id)!.currentStock).toBe(11);
  });

  it("rolls payment and all stock changes back when a deduction fails", () => {
    const { item, piece } = setup();
    const order = addLine(ticket().id, { menuItemId: piece.id, quantity: 2 }, manager);
    db().exec("CREATE TEMP TRIGGER fail_stock_sale BEFORE INSERT ON inventory_transactions WHEN NEW.reason='sale' BEGIN SELECT RAISE(ABORT,'sale ledger failure'); END");
    try { expect(() => closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager)).toThrow(/sale ledger failure/); }
    finally { db().exec("DROP TRIGGER fail_stock_sale"); }
    expect(getOrder(order.id)!.status).toBe("open");
    expect(getOrder(order.id)!.tenders).toHaveLength(0);
    expect(getInventoryItem(item.id)!.currentStock).toBe(120);
    cancelOrder(order.id, "Test complete", manager);
  });

  it("rejects stale counts and accepts an unchanged count with zero variance", () => {
    const { item } = setup(12);
    const count = createCount({ inventoryItemId: item.id, counted: 11 }, manager);
    adjustStock(item.id, 12, "restock", manager);
    expect(() => applyCount(count.id, manager)).toThrow(/Stock changed/);
    const same = createCount({ inventoryItemId: item.id, counted: 24 }, manager);
    expect(applyCount(same.id, manager).applied).toBe(true);
    expect(() => applyCount(same.id, manager)).toThrow(/already/);
    expect(() => whole(1.1, "Pieces")).toThrow(/whole/);
  });
});

describe("water delivered by a server", () => {
  function request() {
    const table = getTables().find(row => row.status === "available" && !row.orderId)!;
    const token = resolveToken(table.label)!.token;
    const session = ensureActiveSession(table.id, token);
    const order = createStaffOrder({ tableId: table.id, guests: 1, sessionId: session.id }, manager);
    const help = createServiceRequest({ tableId: table.id, sessionId: session.id, requestType: "water" });
    return { table, token, session, order, help };
  }
  it("records complimentary water without billing or consuming bottle stock", async () => {
    const visit = request();
    const before = getInventoryItem("stock-water-bottle")!.currentStock;
    const result = fulfillWaterRequest(visit.help.id, { kind: "complimentary", quantity: 2 }, manager);
    expect(result.fulfillmentKind).toBe("complimentary");
    expect(result.fulfilledQuantity).toBe(2);
    expect(getOrder(visit.order.id)!.items).toHaveLength(0);
    expect(getInventoryItem("stock-water-bottle")!.currentStock).toBe(before);
    expect((await guestView(visit.token)).fulfilledRequests).toHaveLength(1);
    fulfillWaterRequest(visit.help.id, { kind: "complimentary", quantity: 2 }, manager);
    expect(getFulfilledTableRequests(visit.table.id, visit.session.id)).toHaveLength(1);
    expect(() => fulfillWaterRequest(visit.help.id, { kind: "complimentary", quantity: 3 }, manager)).toThrow(/different selection/);
  });
  it("deducts delivered bottles once, marks served and does not deduct again on payment", async () => {
    const visit = request();
    const item = getMenu().find(row => row.name === "Mineral Water 1L")!;
    const before = getInventoryItem("stock-water-bottle")!.currentStock;
    const input = { kind: "menu_item", menuItemId: item.id, quantity: 2 };
    const result = fulfillWaterRequest(visit.help.id, input, manager);
    fulfillWaterRequest(visit.help.id, input, manager);
    const order = getOrder(visit.order.id)!;
    expect(order.activeItems).toHaveLength(1);
    expect(order.activeItems[0]).toMatchObject({ quantity: 2, unitPrice: item.price, kdsStatus: "READY", servedBy: manager.id });
    expect(order.activeItems[0].servedAt).toBeTruthy();
    expect(result.orderItemId).toBe(order.activeItems[0].id);
    expect(getInventoryItem("stock-water-bottle")!.reservedPieces).toBe(0);
    expect(getInventoryItem("stock-water-bottle")!.currentStock).toBe(before - 2);
    closeCheck(order.id, { tenders: [{ method: "cash", amount: order.total }] }, manager);
    expect(getInventoryItem("stock-water-bottle")!.currentStock).toBe(before - 2);
    expect((await guestView(visit.token, "", order.id)).fulfilledRequests?.[0].servedItemName).toBe(item.name);
  });
  it("keeps an unpaid visit open when the guest has requested the bill", () => {
    const visit = request();
    run("UPDATE tables SET status='billed' WHERE id=?", visit.table.id);
    expect(guestVisitState(visit.token, visit.order.id).orderingAllowed).toBe(true);
  });
  it("rejects invalid quantities, missing permissions, ended visits and non-water requests", () => {
    const visit = request();
    expect(() => fulfillWaterRequest(visit.help.id, { kind: "complimentary", quantity: 0 }, manager)).toThrow(/whole quantity/);
    expect(() => fulfillWaterRequest(visit.help.id, { kind: "complimentary", quantity: 1 }, { ...manager, permissions: [] })).toThrow(/pos.serve/);
    const napkins = createServiceRequest({ tableId: visit.table.id, sessionId: visit.session.id, requestType: "napkins" });
    expect(() => fulfillWaterRequest(napkins.id, { kind: "complimentary", quantity: 1 }, manager)).toThrow(/water requests only/);
    run("UPDATE table_sessions SET status='closed' WHERE id=?", visit.session.id);
    expect(() => fulfillWaterRequest(visit.help.id, { kind: "complimentary", quantity: 1 }, manager)).toThrow(/session has ended/);
  });
});
