import { createHash } from "node:crypto";
import { all, get, run, tx, uuid } from "@/db/client";
import { can } from "@/domain/permissions";
import { nowStamp } from "@/domain/time";
import { audit } from "@/server/audit";
import { emitEvent } from "@/server/events";
import { notifyStaff } from "@/server/notifications";
import { badRequest, conflict, forbidden, notFound } from "@/server/router";
import type { SessionUser } from "@/types";
import type { KitchenDisplay, KitchenPreparation, KitchenPreparationStatus } from "@/types/kitchen-display";

interface Line {
  id: string; order_id: string; name_snapshot: string; quantity: number; note: string;
  kds_status: string; created_at: string; sent_at: string; ready_at: string | null;
  check_number: number | null; table_label: string | null; guest_name: string; order_note: string;
  table_id: string | null; session_id: string | null;
  variations: string[];
}
interface PreparationRow {
  id: string; order_id: string; batch_number: number; status: KitchenPreparationStatus;
  revision: number; content_key: string; received_at: string; started_at: string | null; ready_at: string | null;
}
interface Snapshot { lines: Map<string, Line>; preparations: PreparationRow[]; members: Map<string, Line[]> }

function eligibleLines(): Line[] {
  const lines = all<Omit<Line,"variations">>(`SELECT i.id,i.order_id,i.name_snapshot,i.quantity,i.note,i.kds_status,i.created_at,i.sent_at,i.ready_at,
    o.check_number,o.guest_name,o.note AS order_note,o.table_id,o.session_id,t.label AS table_label
    FROM order_items i JOIN orders o ON o.id=i.order_id LEFT JOIN tables t ON t.id=o.table_id
    WHERE o.status IN ('sent','closed') AND i.requires_preparation=1 AND i.is_void=0 AND i.sent_at IS NOT NULL AND i.served_at IS NULL
    ORDER BY i.sent_at,i.created_at,i.id`);
  const variations = new Map<string,string[]>();
  for (const modifier of all<{order_item_id:string;group_name:string;name_snapshot:string}>(`SELECT m.order_item_id,m.group_name,m.name_snapshot FROM order_item_modifiers m
    JOIN order_items i ON i.id=m.order_item_id JOIN orders o ON o.id=i.order_id
    WHERE o.status IN ('sent','closed') AND i.requires_preparation=1 AND i.is_void=0 AND i.sent_at IS NOT NULL AND i.served_at IS NULL ORDER BY m.rowid`)) {
    const names = variations.get(modifier.order_item_id) ?? [];
    names.push(`${modifier.group_name}: ${modifier.name_snapshot}`); variations.set(modifier.order_item_id,names);
  }
  return lines.map(line=>({...line,variations:variations.get(line.id)??[]}));
}
function contentKey(lines: Line[]) {
  return createHash("sha256").update(JSON.stringify(lines.map(line=>({id:line.id,name:line.name_snapshot,quantity:line.quantity,note:line.note,variations:line.variations})).sort((a,b)=>a.id.localeCompare(b.id)))).digest("hex");
}
function readyStamp(lines: Line[]): string | null {
  return lines.map(line=>line.ready_at).filter((stamp):stamp is string=>Boolean(stamp)).sort().at(-1)??null;
}

/** Kitchen-owned batches are derived from confirmed line timestamps; financial order state is untouched. */
function synchronize(): Snapshot {
  const lines = new Map(eligibleLines().map(line=>[line.id,line]));
  const preparations = all<PreparationRow>("SELECT * FROM kitchen_preparations ORDER BY received_at,batch_number,id");
  const assigned = new Set<string>();
  const members = new Map<string,Line[]>();
  for (const row of all<{order_item_id:string;preparation_id:string}>("SELECT * FROM kitchen_preparation_items")) {
    assigned.add(row.order_item_id);
    const line=lines.get(row.order_item_id);
    if(line){const list=members.get(row.preparation_id)??[];list.push(line);members.set(row.preparation_id,list);}
  }
  const incoming = new Map<string,Line[]>();
  for(const line of lines.values())if(!assigned.has(line.id)){
    const key=`${line.order_id}:${line.kds_status==="READY"?"ready":"received"}`;
    const list=incoming.get(key)??[];list.push(line);incoming.set(key,list);
  }
  for(const group of incoming.values()){
    const orderId=group[0].order_id,alreadyReady=group.every(line=>line.kds_status==="READY");
    // A cooking/ready batch never silently acquires a later round of items.
    let preparation=!alreadyReady?preparations.find(row=>row.order_id===orderId&&row.status==="received"&&members.has(row.id)):undefined;
    if(!preparation){
      const receivedAt=group.map(line=>line.sent_at>line.created_at?line.sent_at:line.created_at).sort()[0];
      preparation={id:uuid(),order_id:orderId,batch_number:Math.max(0,...preparations.filter(row=>row.order_id===orderId).map(row=>row.batch_number))+1,
        status:alreadyReady?"ready":"received",revision:0,content_key:contentKey(group),received_at:receivedAt,started_at:null,ready_at:alreadyReady?readyStamp(group):null};
      run("INSERT INTO kitchen_preparations (id,order_id,batch_number,status,revision,content_key,received_at,started_at,ready_at) VALUES (?,?,?,?,?,?,?,?,?)",
        preparation.id,orderId,preparation.batch_number,preparation.status,0,preparation.content_key,receivedAt,null,preparation.ready_at);
      preparations.push(preparation);members.set(preparation.id,[]);
      audit(null,"kitchen.receive","kitchen_preparation",preparation.id,JSON.stringify({orderId,batch:preparation.batch_number,status:preparation.status,receivedAt}));
    }
    for(const line of group){run("INSERT INTO kitchen_preparation_items (order_item_id,preparation_id) VALUES (?,?)",line.id,preparation.id);members.get(preparation.id)!.push(line);}
  }
  for(const preparation of preparations){
    const items=members.get(preparation.id)??[];if(!items.length)continue;
    const key=contentKey(items),allReady=items.every(line=>line.kds_status==="READY");
    const status=allReady?"ready":preparation.status==="ready"?"received":preparation.status;
    if(key!==preparation.content_key||status!==preparation.status){
      const startedAt=status==="received"&&preparation.status==="ready"?null:preparation.started_at;
      const readyAt=status==="ready"?readyStamp(items):null;
      audit(null,"kitchen.sync","kitchen_preparation",preparation.id,JSON.stringify({from:preparation.status,to:status,previousReadyAt:preparation.ready_at,revision:preparation.revision+1}));
      run("UPDATE kitchen_preparations SET content_key=?,status=?,revision=revision+1,started_at=?,ready_at=? WHERE id=?",key,status,startedAt,readyAt,preparation.id);
      Object.assign(preparation,{content_key:key,status,revision:preparation.revision+1,started_at:startedAt,ready_at:readyAt});
    }
  }
  return {lines,preparations,members};
}
function card(row: PreparationRow, items: Line[]): KitchenPreparation {
  const order=items[0];
  return {id:row.id,orderId:row.order_id,orderNumber:order.check_number,destination:order.table_label||order.guest_name||"Takeaway",note:order.order_note,
    batchNumber:row.batch_number,status:row.status,revision:row.revision,receivedAt:row.received_at,startedAt:row.started_at,readyAt:row.ready_at,
    items:items.map(item=>({id:item.id,name:item.name_snapshot,quantity:item.quantity,variations:item.variations,note:item.note}))};
}
export function kitchenDisplay(): KitchenDisplay {
  return tx(()=>{
    const snapshot=synchronize();
    const cards=snapshot.preparations.filter(row=>snapshot.members.has(row.id)).map(row=>card(row,snapshot.members.get(row.id)!));
    cards.sort((a,b)=>a.receivedAt.localeCompare(b.receivedAt)||a.batchNumber-b.batchNumber||a.id.localeCompare(b.id));
    return {active:cards.filter(row=>row.status!=="ready"),ready:cards.filter(row=>row.status==="ready"),serverTime:Date.now()};
  });
}

export function changeKitchenPreparation(id:string, action:"start"|"ready", revision:number, actor:SessionUser) {
  if(!can(actor.permissions,"kds.view")||!can(actor.permissions,"kds.ready"))throw forbidden("Kitchen preparation permission is required");
  if(!Number.isSafeInteger(revision)||revision<0)throw badRequest("Refresh the kitchen display before updating this order");
  if(!["start","ready"].includes(action))throw badRequest("Choose Start Cooking or Order Ready");
  const result=tx(()=>{
    const snapshot=synchronize(),preparation=snapshot.preparations.find(row=>row.id===id),items=snapshot.members.get(id)??[];
    if(!preparation)throw notFound("Kitchen order not found");
    if(!items.length)throw conflict("This order was cancelled or collected; the kitchen display will refresh");
    const target=action==="start"?"cooking":"ready";
    if(preparation.status===target)return {preparation:card(preparation,items),serverTime:Date.now(),changed:false};
    if(preparation.revision!==revision)throw conflict("This order changed on another screen. Review the updated card and try again");
    if((action==="start"&&preparation.status!=="received")||(action==="ready"&&preparation.status!=="cooking"))throw conflict(action==="ready"?"Start Cooking before marking this order ready":"This order is already ready to serve");
    const stamp=nowStamp();
    const updated=run("UPDATE kitchen_preparations SET status=?,revision=revision+1,started_at=CASE WHEN ?='cooking' THEN ? ELSE started_at END,ready_at=CASE WHEN ?='ready' THEN ? ELSE NULL END WHERE id=? AND revision=? AND status=?",
      target,target,stamp,target,stamp,id,revision,preparation.status).changes;
    if(!updated)throw conflict("This order was updated on another kitchen screen");
    if(action==="start"){
      run("UPDATE order_items SET kds_status='PENDING' WHERE id IN (SELECT order_item_id FROM kitchen_preparation_items WHERE preparation_id=?) AND requires_preparation=1 AND is_void=0 AND served_at IS NULL AND sent_at IS NOT NULL AND kds_status='HOLD'",id);
    }else{
      run("UPDATE order_items SET kds_status='READY',ready_at=COALESCE(ready_at,?) WHERE id IN (SELECT order_item_id FROM kitchen_preparation_items WHERE preparation_id=?) AND requires_preparation=1 AND is_void=0 AND served_at IS NULL AND sent_at IS NOT NULL",stamp,id);
      notifyStaff({kind:"dish_ready",title:`Order #${items[0].check_number??"—"} ready to serve`,message:`${items[0].table_label||items[0].guest_name||"Takeaway"} · Collect ${items.reduce((sum,item)=>sum+item.quantity,0)} item(s) from the kitchen: ${items.map(item=>`${item.quantity} × ${item.name_snapshot}`).join(", ")}`,
        orderId:preparation.order_id,tableId:items[0].table_id,key:`kitchen-ready:${id}:${revision+1}`});
    }
    audit(actor,`kitchen.${action}`,"kitchen_preparation",id,JSON.stringify({orderId:preparation.order_id,from:preparation.status,to:target,revision:revision+1,at:stamp}));
    Object.assign(preparation,{status:target,revision:revision+1,started_at:action==="start"?stamp:preparation.started_at,ready_at:action==="ready"?stamp:null});
    return {preparation:card(preparation,items),serverTime:Date.now(),changed:true};
  });
  if(result.changed){
    const order=get<{table_id:string|null;session_id:string|null}>("SELECT table_id,session_id FROM orders WHERE id=?",result.preparation.orderId);
    emitEvent("kds.updated",{orderId:result.preparation.orderId,tableId:order?.table_id,sessionId:order?.session_id});
    emitEvent("order.updated",{orderId:result.preparation.orderId,tableId:order?.table_id,sessionId:order?.session_id});
  }
  return result;
}
