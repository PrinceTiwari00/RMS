import { beforeAll, describe, expect, it, vi } from "vitest";
import { all, get, migrate, run, scalar } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { requiresPreparationByDefault } from "@/domain/preparation";
import { createMenuItem, getMenuItem, updateMenuItem } from "@/server/menu";
import { createStaffOrder, addLines, sendToKitchen, approveOrder, getOrder, removeLine, updateLine, cancelOrder } from "@/server/orders";
import { kitchenDisplay, changeKitchenPreparation } from "@/server/kitchen-display";
import { serviceBoard, handoffDish } from "@/server/service";
import { loadUser } from "@/server/identity";
import { notificationFeed } from "@/server/notifications";
import { metrics } from "@/server/kitchen";
import { closeCheck } from "@/server/checkout";
import { estimatePrepTime } from "@/server/customer";
import { dispatch, routeTable } from "@/server/router";
import { NAV } from "@/domain/navigation";
import { permissionsFor } from "@/domain/permissions";
import "@/server/routes";
import type { SessionUser } from "@/types";
let manager:SessionUser,cook:SessionUser,server:SessionUser,food:string,drink:string;
beforeAll(()=>{
 seedIfEmpty();migrate();const user=(role:string)=>loadUser(get<{id:string}>("SELECT e.id FROM employees e JOIN roles r ON r.id=e.role_id WHERE r.name=?",role)!.id)!;
 manager=user("manager");cook=user("cook");server=user("server");
 food=createMenuItem({name:"Routing fried rice",price:25000,requiresPreparation:true}).id;
 drink=createMenuItem({name:"Routing bottled water",price:5000,requiresPreparation:false,course:"drink"}).id;
});
function order(items:{menuItemId:string;quantity?:number}[]){const ticket=createStaffOrder({channel:"takeout",guests:1,guestName:"Routing test"},manager);addLines(ticket.id,items,manager);return sendToKitchen(ticket.id,manager);}
const cards=(id:string)=>{const board=kitchenDisplay();return [...board.active,...board.ready].filter(card=>card.orderId===id);};
const alerts=(id:string,kind:string)=>Number(scalar("SELECT COUNT(*) FROM staff_notifications WHERE order_id=? AND kind=?",id,kind));
describe("food and direct-serve routing",()=>{
 it("rejects invalid menu edits before they can affect order prices or routing",()=>{
  const original=getMenuItem(food)!;
  for(const patch of [{name:" "},{price:-1},{price:NaN},{price:Infinity},{price:Number.MAX_SAFE_INTEGER+1},{requiresPreparation:"yes" as unknown as boolean}])expect(()=>updateMenuItem(food,patch)).toThrow();
  expect(getMenuItem(food)).toEqual(original);
  expect(()=>createMenuItem({name:"Unsafe price",price:Number.MAX_SAFE_INTEGER+1})).toThrow(/Price/);
 });
 it("does not show cooking time for direct items and measures food countdown in restaurant time",()=>{
  // Keep the test on the fixture's currently-open business day. A fixed historical
  // date can overlap a seeded closed day and make order creation fail before timing is tested.
  vi.useFakeTimers();
  try{
   const direct=order([{menuItemId:drink}]);expect(estimatePrepTime(direct)).toEqual({totalSeconds:0,remainingSeconds:0});
   const meal=order([{menuItemId:food}]),initial=estimatePrepTime(meal);
   vi.advanceTimersByTime(300000);expect(estimatePrepTime(meal).remainingSeconds).toBe(initial.remainingSeconds-300);
  }finally{vi.useRealTimers();}
 });
 it.each(["Mineral Water","Bottled Water 500ml","Cold Drink","Coca-Cola","Canned Juice","Packaged Drink"])("defaults known sealed product %s to direct serve",name=>expect(requiresPreparationByDefault(name)).toBe(false));
 it.each(["Masala Tea","Fresh Lemonade","Lassi","Chicken Burger","Unknown Product"])("keeps prepared or uncertain product %s in kitchen until configured",name=>expect(requiresPreparationByDefault(name)).toBe(true));
 it("does not send a draft to kitchen or server pickup",()=>{const ticket=createStaffOrder({channel:"takeout"},manager);addLines(ticket.id,[{menuItemId:drink},{menuItemId:food}],manager);expect(cards(ticket.id)).toHaveLength(0);expect(serviceBoard().dishes.filter(line=>line.orderId===ticket.id)).toHaveLength(0);cancelOrder(ticket.id,"Draft not needed",manager);});
 it("sends a drinks-only order directly to servers without creating kitchen work",()=>{
  const before=metrics().activeTickets,ticket=order([{menuItemId:drink,quantity:3}]);
  expect(cards(ticket.id)).toHaveLength(0);expect(metrics().activeTickets).toBe(before);
  expect(ticket.activeItems[0]).toMatchObject({requiresPreparation:false,kdsStatus:"READY",quantity:3});expect(ticket.activeItems[0].readyAt).toBeTruthy();
  expect(serviceBoard().dishes.find(line=>line.orderId===ticket.id)?.quantity).toBe(3);
  expect(alerts(ticket.id,"kitchen_order")).toBe(0);expect(alerts(ticket.id,"dish_ready")).toBe(1);
  approveOrder(ticket.id,manager);expect(alerts(ticket.id,"dish_ready")).toBe(1);
 });
 it("keeps a mixed order on one bill with only food in the kitchen",()=>{
  const ticket=order([{menuItemId:food,quantity:2},{menuItemId:drink,quantity:4}]);
  const card=cards(ticket.id)[0];expect(card.items.map(item=>item.name)).toEqual(["Routing fried rice"]);
  expect(serviceBoard().dishes.filter(line=>line.orderId===ticket.id).map(line=>line.name)).toEqual(["Routing bottled water"]);
  expect(getOrder(ticket.id)?.allReady).toBe(false);
  const cooking=changeKitchenPreparation(card.id,"start",card.revision,cook).preparation;
  const ready=changeKitchenPreparation(card.id,"ready",cooking.revision,cook).preparation;
  expect(ready.items).toHaveLength(1);expect(serviceBoard().dishes.filter(line=>line.orderId===ticket.id)).toHaveLength(2);
  expect(getOrder(ticket.id)?.allReady).toBe(true);expect(getOrder(ticket.id)?.activeItems).toHaveLength(2);
  expect(changeKitchenPreparation(card.id,"ready",cooking.revision,cook).changed).toBe(false);
  expect(alerts(ticket.id,"dish_ready")).toBe(2);
  const bottle=getOrder(ticket.id)!.activeItems.find(line=>!line.requiresPreparation)!;
  handoffDish(bottle.id,"collect",server);handoffDish(bottle.id,"serve",server);
  expect(getOrder(ticket.id)?.activeItems.find(line=>line.id===bottle.id)?.servedAt).toBeTruthy();
  const final=getOrder(ticket.id)!;closeCheck(ticket.id,{tenders:[{method:"cash",amount:final.total}]},manager);
  expect(Number(scalar("SELECT COUNT(*) FROM payments WHERE order_id=?",ticket.id))).toBe(1);
  expect(getOrder(ticket.id)?.activeItems).toHaveLength(2);
 });
 it("routes additional rounds and pending approval without bypassing confirmation",()=>{
  const ticket=order([{menuItemId:food}]);const first=cards(ticket.id)[0];
  const cooking=changeKitchenPreparation(first.id,"start",first.revision,cook).preparation;
  addLines(ticket.id,[{menuItemId:drink,quantity:2}],manager);expect(cards(ticket.id)).toHaveLength(1);expect(cards(ticket.id)[0].items).toHaveLength(1);
  addLines(ticket.id,[{menuItemId:food,note:"Second round"},{menuItemId:drink,holdForApproval:true}],manager);
  expect(cards(ticket.id)).toHaveLength(2);
  const held=getOrder(ticket.id)!.activeItems.find(line=>line.kdsStatus==='HOLD'&&!line.requiresPreparation)!;
  expect(held.sentAt).toBeNull();expect(serviceBoard().dishes.some(line=>line.id===held.id)).toBe(false);
  approveOrder(ticket.id,manager);expect(getOrder(ticket.id)?.activeItems.find(line=>line.id===held.id)?.kdsStatus).toBe("READY");
  changeKitchenPreparation(first.id,"ready",cooking.revision,cook);
  expect(cards(ticket.id).find(card=>card.id===first.id)?.status).toBe("ready");
  const drinksOnly=order([{menuItemId:drink}]);addLines(drinksOnly.id,[{menuItemId:food}],manager);expect(cards(drinksOnly.id)).toHaveLength(1);
 });
 it("snapshots configuration so menu edits do not reroute existing lines",()=>{
  const item=createMenuItem({name:"Configurable ready item",price:100,requiresPreparation:false});const first=order([{menuItemId:item.id}]);
  updateMenuItem(item.id,{requiresPreparation:true});expect(getMenuItem(item.id)?.requiresPreparation).toBe(true);
  expect(getOrder(first.id)?.activeItems[0].requiresPreparation).toBe(false);expect(cards(first.id)).toHaveLength(0);
  const next=order([{menuItemId:item.id}]);expect(cards(next.id)[0].items).toHaveLength(1);
 });
 it("updates quantities safely and removes cancelled food and drinks",()=>{
  const ticket=order([{menuItemId:food},{menuItemId:drink}]),card=cards(ticket.id)[0];
  const line=ticket.activeItems.find(line=>line.requiresPreparation)!,bottle=ticket.activeItems.find(line=>!line.requiresPreparation)!;
  updateLine(ticket.id,line.id,{quantity:3},manager);expect(cards(ticket.id)[0].items[0].quantity).toBe(3);
  expect(()=>changeKitchenPreparation(card.id,"start",card.revision,cook)).toThrow(/changed/);
  const fresh=cards(ticket.id)[0],cooking=changeKitchenPreparation(fresh.id,"start",fresh.revision,cook).preparation;
  changeKitchenPreparation(fresh.id,"ready",cooking.revision,cook);
  expect(()=>updateLine(ticket.id,line.id,{quantity:4},manager)).toThrow(/Add another line/);
  updateLine(ticket.id,bottle.id,{quantity:5},manager);expect(serviceBoard().dishes.find(item=>item.id===bottle.id)?.quantity).toBe(5);
  removeLine(ticket.id,line.id,"Food cancelled",manager,manager);expect(cards(ticket.id)).toHaveLength(0);
  removeLine(ticket.id,bottle.id,"Drink cancelled",manager,manager);expect(serviceBoard().dishes.some(item=>item.orderId===ticket.id)).toBe(false);
 });
 it("retains snapshots and financial history across migration, and never reclassifies an explicit setting",()=>{
  const before=all("SELECT * FROM payments ORDER BY rowid");updateMenuItem(drink,{requiresPreparation:true});migrate();migrate();
  expect(getMenuItem(drink)?.requiresPreparation).toBe(true);expect(all("SELECT * FROM payments ORDER BY rowid")).toEqual(before);updateMenuItem(drink,{requiresPreparation:false});
  expect(all("PRAGMA foreign_key_check")).toEqual([]);expect(get<{integrity_check:string}>("PRAGMA integrity_check")?.integrity_check).toBe("ok");
 });
 it("retires all exclusive Back of House URLs and capabilities without granting access",async()=>{
  expect(NAV.find(group=>group.label==='Back of house')!.items.map(item=>item.href)).toEqual(['/kitchen']);
  expect(permissionsFor('cook')).toEqual(['kds.view','kds.ready']);
  for(const [method,url] of [['GET','kds/all'],['GET','kds/grill'],['GET','kds-expo/board'],['GET','prep'],['POST','kds/lines/example/ready'],['POST','kds/orders/example/bump'],['POST','prep/example']]){
    expect((await dispatch({method,segments:url.split('/'),query:new URLSearchParams(),body:{},user:manager})).kind).toBe('no-match');
  }
  expect(routeTable().some(route=>/^\/(kds|kds-expo|prep)(\/|$)/.test(route.pattern))).toBe(false);
 });
});
