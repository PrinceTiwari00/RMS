import { beforeAll, describe, expect, it } from "vitest";
import { all, get, db, scalar } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { createSection, createTable, updateSection, updateTableLayout, deleteSection, deleteTable, saveLayout, getSections } from "@/server/floor";
import { createQrToken, getQrTokens } from "@/server/customer";
import { createStaffOrder } from "@/server/orders";
import { loadUser } from "@/server/identity";
import { dispatch } from "@/server/router";
import "@/server/routes/floor";
import type { SessionUser } from "@/types";
let admin:SessionUser, cook:SessionUser;
beforeAll(()=>{seedIfEmpty();admin=loadUser(get<{id:string}>("SELECT e.id FROM employees e JOIN roles r ON r.id=e.role_id WHERE r.name='manager'")!.id)!;cook={...admin,permissions:["kds.view","kds.ready"]};});
describe("safe floor builder",()=>{
 it("requires an explicit existing section and rejects invalid table inputs",()=>{
  const section=createSection({name:"Test patio"});
  expect(()=>createTable({label:"No section"})).toThrow(/Choose a section/);
  expect(()=>createTable({label:"Missing",sectionId:"missing"})).toThrow(/no longer exists/);
  for(const patch of [{label:" "},{capacity:0},{capacity:-2},{capacity:2.5},{capacity:NaN},{shape:"invalid"},{x:NaN},{x:-1},{y:821},{w:0},{rotation:Infinity}])expect(()=>createTable({label:"Invalid",sectionId:section.id,...patch})).toThrow();
  expect(()=>createTable({label:"Outside floor",sectionId:section.id,x:95,w:12})).toThrow(/boundaries/);
 });
 it("trims labels, protects case-insensitive uniqueness and retains normalized floor positions",()=>{
  const a=createSection({name:"  Floor A  "}),b=createSection({name:"Floor B"});
  const table=createTable({label:"  Audit 51  ",sectionId:a.id,capacity:6,x:50,y:40});
  expect(table).toMatchObject({label:"Audit 51",sectionId:a.id,x:50,y:40,capacity:6});
  expect(()=>createTable({label:"audit 51",sectionId:b.id})).toThrow(/already exists/);
  updateTableLayout(table.id,{sectionId:b.id,x:85,y:60,capacity:8});
  expect(get<{section_id:string;x:number;y:number;capacity:number}>("SELECT * FROM tables WHERE id=?",table.id)).toMatchObject({section_id:b.id,x:85,y:60,capacity:8});
  const other=createTable({label:"Audit 52",sectionId:b.id});
  expect(()=>updateTableLayout(other.id,{label:" AUDIT 51 "})).toThrow(/already exists/);
  expect(()=>updateTableLayout(other.id,{label:" "})).toThrow(/required/);
  expect(()=>updateTableLayout(other.id,{sectionId:"missing"})).toThrow(/no longer exists/);
 });
 it("renames and deletes only empty sections without changing any orders",()=>{
  const section=createSection({name:"Empty section"},admin);
  expect(updateSection(section.id,{name:"  Renamed section "},admin).name).toBe("Renamed section");
  expect(()=>updateSection(section.id,{name:" "},admin)).toThrow(/required/);
  const table=createTable({label:"Section safety",sectionId:section.id});
  const order=createStaffOrder({tableId:table.id,guests:1},admin);
  expect(()=>deleteSection(section.id,admin)).toThrow(/Move the 1 table/);
  expect(()=>deleteTable(table.id)).toThrow(/live ticket/);
  expect(get("SELECT id FROM orders WHERE id=?",order.id)).toBeTruthy();
  const target=createSection({name:"Reassigned"});updateTableLayout(table.id,{sectionId:target.id});
  deleteSection(section.id,admin);expect(getSections().some(row=>row.id===section.id)).toBe(false);
  expect(get("SELECT id FROM orders WHERE id=?",order.id)).toBeTruthy();
  expect(()=>deleteSection(section.id,admin)).toThrow(/not found/);
 });
 it("rolls back a layout batch and a failed deletion audit atomically",()=>{
  const section=createSection({name:"Atomic section"});const table=createTable({label:"Atomic table",sectionId:section.id,x:20});
  expect(()=>saveLayout([{id:table.id,x:55},{id:"missing",x:30}])).toThrow();
  expect(get<{x:number}>("SELECT x FROM tables WHERE id=?",table.id)?.x).toBe(20);
  const empty=createSection({name:"Audit failure"});
  db().exec("CREATE TEMP TRIGGER fail_section_audit BEFORE INSERT ON audit_log WHEN NEW.action='floor.section.delete' BEGIN SELECT RAISE(ABORT,'forced audit failure'); END");
  try{expect(()=>deleteSection(empty.id,admin)).toThrow(/forced audit failure/);}finally{db().exec("DROP TRIGGER fail_section_audit");}
  expect(get("SELECT id FROM sections WHERE id=?",empty.id)).toBeTruthy();
 });
 it("generates at most one active QR token per table on repeated generation",()=>{
  const section=createSection({name:"QR section"}),table=createTable({label:"QR new table",sectionId:section.id});
  const first=createQrToken(table.id,admin);expect(createQrToken(table.id,admin).token).toBe(first.token);
  expect(getQrTokens().filter(row=>row.tableId===table.id&&row.isActive)).toHaveLength(1);
 });
 it("rejects direct floor mutations from a kitchen user or expired session",async()=>{
  const section=createSection({name:"Permission section"});
  for(const user of [cook,null])for(const [method,url,body] of [["POST","floor/tables",{label:"Forbidden",sectionId:section.id}],["DELETE",`floor/sections/${section.id}`,{}]] as const){
    const result=await dispatch({method,segments:url.split("/"),query:new URLSearchParams(),body,user});expect(result.kind).not.toBe("no-match");if(result.kind!=='no-match')expect(result.response.status).toBe(user?403:401);
  }
  expect(Number(scalar("SELECT COUNT(*) FROM tables WHERE label='Forbidden'"))).toBe(0);
  expect(all("PRAGMA foreign_key_check")).toEqual([]);
 });
});
