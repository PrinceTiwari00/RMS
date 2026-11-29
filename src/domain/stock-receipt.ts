export const STOCK_SALE_MODES = ["piece", "packed", "both"] as const;
export type StockSaleMode = typeof STOCK_SALE_MODES[number];

export function allowsStockSale(mode: StockSaleMode, unit: string): boolean {
  return unit === "piece" ? mode === "piece" || mode === "both"
    : unit === "packet" && (mode === "packed" || mode === "both");
}

function quantity(value: unknown, label: string, minimum = 0): number {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) {
    throw new Error(`${label} must be a whole number of ${minimum} or more`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new Error(`${label} must be a whole number of ${minimum} or more`);
  return parsed;
}

/** All receipts add whole pieces to one balance, including any loose remainder. */
export function stockReceipt(input: { saleMode: unknown; packets?: unknown; pieces?: unknown; packSize?: unknown }) {
  if (!STOCK_SALE_MODES.includes(input.saleMode as StockSaleMode)) throw new Error("Choose Piece Only, Packed Only or Both");
  const saleMode = input.saleMode as StockSaleMode;
  const packets = quantity(input.packets === undefined ? 0 : input.packets, "Packs");
  const pieces = quantity(input.pieces === undefined ? 0 : input.pieces, "Pieces");
  if (saleMode === "piece" && packets) throw new Error("Piece Only stock must be added as individual pieces");
  if (saleMode === "packed" && pieces) throw new Error("Packed Only stock must be added as complete packs");
  const packSize = saleMode === "piece" ? null : quantity(input.packSize, "Pieces per pack", 1);
  const piecesAdded = packets * (packSize ?? 1) + pieces;
  if (!Number.isSafeInteger(piecesAdded) || piecesAdded < 1) throw new Error("Stock added must be at least one piece and within the supported quantity limit");
  return { saleMode, packets, pieces, packSize, piecesAdded };
}
