import { badRequest, created, route } from "@/server/router";
import { required, q } from "@/server/coerce";
import { setAvailableStock, stockAdjustmentSection } from "@/server/stock-adjustments";
import { adjustmentNumber } from "@/domain/stock-adjustment";

route("GET", "inventory/adjustments", "admin.inventory", ({ user, query }) => {
  const createdAt = q(query, "beforeAt");
  let sequence = 0;
  if (createdAt) {
    try { sequence = adjustmentNumber(query.get("beforeSequence"), "History cursor"); }
    catch { throw badRequest("Invalid adjustment history cursor"); }
    if (!sequence) throw badRequest("Invalid adjustment history cursor");
  }
  return stockAdjustmentSection(user, createdAt ? { createdAt, sequence } : undefined);
});
route("POST", "inventory/adjustments", "admin.inventory", ({ user, body }) => created(setAvailableStock(required(body, "inventoryItemId", "An inventory item"), body, user)));
// The previous manual endpoint follows the same required-reason, absolute-quantity rules.
route("POST", "inventory/items/:id/adjust", "admin.inventory", ({ user, body, params }) => setAvailableStock(params.id, body, user));
