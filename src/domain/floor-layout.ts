export const FLOOR_WIDTH = 1240;
export const FLOOR_HEIGHT = 820;
export interface FloorGeometry { x:number; y:number; w:number; h:number; rotation:number }
/** Storage stays in percentages; only the drag workspace uses pixel coordinates. */
export function canvasGeometry(table:FloorGeometry):FloorGeometry {
  const w=Math.max(56,table.w*FLOOR_WIDTH/100),h=Math.max(44,table.h*FLOOR_HEIGHT/100);
  return {x:Math.max(0,Math.min(FLOOR_WIDTH-w,table.x*FLOOR_WIDTH/100)),y:Math.max(0,Math.min(FLOOR_HEIGHT-h,table.y*FLOOR_HEIGHT/100)),w,h,rotation:table.rotation};
}
export function storedGeometry(geometry:FloorGeometry):FloorGeometry {
  const percent=(value:number,size:number)=>Math.round(value/size*1000000)/10000;
  return {x:percent(geometry.x,FLOOR_WIDTH),y:percent(geometry.y,FLOOR_HEIGHT),w:percent(geometry.w,FLOOR_WIDTH),h:percent(geometry.h,FLOOR_HEIGHT),rotation:geometry.rotation};
}
export function hasFloorPlacement(table:FloorGeometry):boolean {
  return table.w>0&&table.h>0&&table.x>=0&&table.y>=0&&table.x+table.w<=100.01&&table.y+table.h<=100.01;
}
