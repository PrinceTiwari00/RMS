import { get, run, tx } from "@/db/client";
import { businessDateNow, nowStamp } from "@/domain/time";

/** Additive demo setup: retain historical ingredients and all customer activity. */
export function configureDemoSellableStock() {
  return tx(() => {
    if (get("SELECT value FROM settings WHERE key='sellable_stock_demo_version'")) return { configured: false };
    const items = [
      { id: "stock-water-bottle", sku: "SELL-WATER-1L", name: "Mineral water 1L bottle", unit: "bottle", stock: 120, cost: 2500, pack: 12, menu: "Mineral Water 1L" },
      { id: "stock-cola-can", sku: "SELL-COLA-330", name: "Soft drink 330ml can", unit: "can", stock: 144, cost: 6000, pack: 24, menu: "Soft Drink" },
      { id: "stock-lager-bottle", sku: "SELL-LAGER-330", name: "Nepal lager 330ml bottle", unit: "bottle", stock: 96, cost: 28000, pack: 24, menu: "Nepal Lager" },
    ];
    for (const item of items) {
      run(`INSERT INTO inventory_items (id,sku,name,category,unit,current_stock,unit_cost,storage_location,avg_daily_usage,max_daily_usage,par_level,pack_size,low_stock_threshold,tracking_mode)
        VALUES (?,?,?,'Bottled and canned drinks',?,?,?,'Bar cooler',12,24,?,?,?,'sellable')`, item.id,item.sku,item.name,item.unit,item.stock,item.cost,item.stock,item.pack,item.pack);
      run(`INSERT INTO inventory_transactions (id,inventory_item_id,delta,reason,reference_id,actor,created_at,business_date) VALUES (?,?,?,'opening','sellable-stock-setup','Demo configuration',?,?)`, `opening-${item.id}`,item.id,item.stock,nowStamp(),businessDateNow());
      const menu = get<{ id: string }>("SELECT id FROM menu_items WHERE name=?", item.menu);
      if (menu) {
        run("INSERT INTO menu_stock_links (menu_item_id,inventory_item_id,units_per_sale,sale_unit) VALUES (?,?,1,'piece')", menu.id,item.id);
        run("UPDATE menu_items SET cost=? WHERE id=?", item.cost,menu.id);
      }
    }
    const water = get<{ id: string; category_id: string; station: string }>("SELECT * FROM menu_items WHERE name='Mineral Water 1L'");
    if (water) {
      run(`INSERT INTO menu_items (id,category_id,name,description,price,cost,course,station,prep_minutes,emoji,sort_order)
        VALUES ('menu-water-packet',?,'Mineral Water 1L — packet of 12','12 sealed 1L bottles; shares stock with individual bottles',66000,30000,'drink',?,1,'💧',999)`, water.category_id, water.station);
      run("INSERT INTO menu_stock_links (menu_item_id,inventory_item_id,units_per_sale,sale_unit) VALUES ('menu-water-packet','stock-water-bottle',12,'packet')");
    }
    run("INSERT INTO settings (key,value,updated_at) VALUES ('sellable_stock_demo_version','1',?)", nowStamp());
    return { configured: true, sellableItems: items.length };
  });
}
