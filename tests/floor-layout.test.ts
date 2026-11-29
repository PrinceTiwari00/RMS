import { expect, it } from "vitest";
import { canvasGeometry, storedGeometry, hasFloorPlacement } from "@/domain/floor-layout";
it("maps stored floor percentages to builder pixels and back without moving tables",()=>{
 const original={x:6,y:8,w:11,h:15,rotation:45};
 const canvas=canvasGeometry(original);expect(canvas).toMatchObject({x:74.4,y:65.6,w:136.4,h:123,rotation:45});
 expect(storedGeometry(canvas)).toEqual(original);
 expect(storedGeometry({x:620,y:410,w:124,h:82,rotation:90})).toEqual({x:50,y:50,w:10,h:10,rotation:90});
});
it("keeps malformed historical placements accessible without changing database coordinates",()=>{
 const unplaced={x:82,y:25,w:0,h:0,rotation:0},outside={x:100,y:100,w:90,h:90,rotation:0};
 expect(hasFloorPlacement(unplaced)).toBe(false);expect(hasFloorPlacement(outside)).toBe(false);
 expect(hasFloorPlacement({x:6,y:8,w:11,h:15,rotation:0})).toBe(true);
 const workspace=canvasGeometry(outside);expect(workspace.x+workspace.w).toBeLessThanOrEqual(1240);expect(workspace.y+workspace.h).toBeLessThanOrEqual(820);
 expect(outside.x).toBe(100);
});
