import { afterEach, describe, expect, it, vi } from "vitest";
import { all, get, resetConnection, run } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { businessDateNow, nowStamp } from "@/domain/time";
import { buildMetrics } from "@/server/state";
import { executiveReport } from "@/server/reports";
import { prepareDemoOpeningDay } from "@/db/demo-opening";
import { setAvailableStock } from "@/server/stock-adjustments";
import { getInventoryItem } from "@/server/inventory";
import { loadUser } from "@/server/identity";
import { errorResponse } from "@/server/router";
import { DatabaseSync } from "node:sqlite";

process.env.RMS_DB_PATH=":memory:";
afterEach(()=>{resetConnection();vi.useRealTimers();vi.restoreAllMocks();delete process.env.RMS_ALLOW_RESET;});
describe("audit regression cases",()=>{
 it("seeds history before the current business day during overnight service",()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-11-28T01:00:00+05:45"));
  seedIfEmpty();
  expect(get<{status:string}>("SELECT status FROM business_days WHERE business_date=?",businessDateNow())?.status).toBe("open");
  expect(all("SELECT business_date FROM business_days GROUP BY business_date HAVING COUNT(*)>1")).toEqual([]);
  expect(all("PRAGMA foreign_key_check")).toEqual([]);
 });
 it("resets explicitly authorized demo activity after a manual adjustment without leaving stale request results",()=>{
  seedIfEmpty();
  const user=loadUser(get<{id:string}>("SELECT e.id FROM employees e JOIN roles r ON r.id=e.role_id WHERE r.name='manager'")!.id)!;
  const item=get<{id:string;current_stock:number}>("SELECT id,current_stock FROM inventory_items WHERE tracking_mode='sellable' LIMIT 1")!;
  setAvailableStock(item.id,{quantity:10,unit:"piece",reason:"Physical count correction",expectedStock:item.current_stock,expectedAvailable:getInventoryItem(item.id)!.availablePieces,requestId:"audit-manual-reset"},user);
  process.env.RMS_ALLOW_RESET="1";
  prepareDemoOpeningDay();
  expect(all("SELECT * FROM inventory_adjustments")).toEqual([]);
  expect(all("SELECT * FROM order_requests")).toEqual([]);
  expect(all("PRAGMA foreign_key_check")).toEqual([]);
 });
 it("returns a generic logged 500 for native SQLite errors and keeps domain validation readable",async()=>{
  const database=new DatabaseSync(":memory:");let failure:unknown;
  try{database.prepare("SELECT * FROM private_missing_table").get();}catch(error){failure=error;}finally{database.close();}
  const log=vi.spyOn(console,"error").mockImplementation(()=>{});
  const response=errorResponse(failure);
  expect(response.status).toBe(500);expect(await response.json()).toEqual({error:"Internal server error"});expect(log).toHaveBeenCalled();
  const validation=errorResponse(new Error("Insufficient stock"));expect(validation.status).toBe(400);expect(await validation.json()).toEqual({error:"Insufficient stock"});
 });
 it("keeps live waste and consumption cost in paisa, using the recorded business date overnight",()=>{
  seedIfEmpty();
  const item=get<{id:string}>("SELECT id FROM inventory_items WHERE tracking_mode='sellable' LIMIT 1")!;
  run("UPDATE inventory_items SET unit_cost=2500 WHERE id=?",item.id);
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-02T01:00:00+05:45"));
  const date=businessDateNow(),stamp=nowStamp();
  run("INSERT INTO waste_log(id,inventory_item_id,quantity,reason,notes,logged_by,created_at,business_date) VALUES('audit-waste',?,2,'other','','Audit',?,?)",item.id,stamp,date);
  run("INSERT INTO inventory_transactions(id,inventory_item_id,delta,reason,actor,created_at,business_date) VALUES('audit-sale',?,-3,'sale','Audit',?,?)",item.id,stamp,date);
  expect(buildMetrics().wasteToday).toBe(5000);
  expect(executiveReport(date,date).kpis.foodCost).toBe(7500);
 });
});
