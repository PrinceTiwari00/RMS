/** Test setup drives the same two public kitchen actions as staff. */
import { kitchenDisplay, changeKitchenPreparation } from "@/server/kitchen-display";
import { getOrder } from "@/server/orders";
import { get, all } from "@/db/client";
import { loadUser } from "@/server/identity";
import { metrics } from "@/server/kitchen";
import type { SessionUser } from "@/types";
export { metrics };
export function markReady(lineId: string, actor: SessionUser | null) {
  const row=get<{order_id:string}>("SELECT order_id FROM order_items WHERE id=?",lineId);
  if(!row)throw new Error("Kitchen line not found");
  const order=getOrder(row.order_id)!;
  const line=order.items.find(item=>item.id===lineId)!;
  if(line.isVoid||!line.sentAt||!["sent","closed"].includes(order.status))throw new Error("This dish is not on an active kitchen ticket");
  if(!line.requiresPreparation||line.kdsStatus==="READY")return;
  const cook=actor??all<{id:string}>("SELECT id FROM employees").map(row=>loadUser(row.id)!).find(user=>user.permissions.includes("kds.ready"))!;
  let card=kitchenDisplay().active.find(card=>card.items.some(item=>item.id===lineId))!;
  if(card.status==="received")card=changeKitchenPreparation(card.id,"start",card.revision,cook).preparation;
  changeKitchenPreparation(card.id,"ready",card.revision,cook);
}
export function getAllStationsBoard(){return {stations:[{tickets:[...kitchenDisplay().active,...kitchenDisplay().ready]}]};}
export function getStationView(station:string){return {tickets:[...kitchenDisplay().active,...kitchenDisplay().ready].map(card=>({lines:getOrder(card.orderId)!.activeItems.filter(line=>line.requiresPreparation&&line.station===station&&!line.servedAt&&!line.pickedUpAt)}))};}
