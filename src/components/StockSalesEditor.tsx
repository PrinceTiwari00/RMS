"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useStore } from "@/lib/store";
import { api, errorMessage } from "@/lib/api";
import { Button, Field, TextInput, toast } from "@/components/ui";
import { formatMoney } from "@/domain/money";
import { allowsStockSale, stockReceipt, type StockSaleMode } from "@/domain/stock-receipt";
import type { InventoryItem } from "@/types";

export function StockSalesEditor({ item, links, onChanged }: {
  item: InventoryItem;
  links: { menuItemId: string; itemName: string; quantityRequired: number; price?: number; saleUnit?: string }[];
  onChanged: () => Promise<void>;
}) {
  const { state, refresh } = useStore();
  const menu = state?.menu ?? [];
  const [menuItemId, setMenuItemId] = useState("");
  const [saleUnit, setSaleUnit] = useState("piece");
  const [packets, setPackets] = useState("0");
  const [pieces, setPieces] = useState("0");
  const [saleMode, setSaleMode] = useState<StockSaleMode>(item.saleMode);
  const [packSize, setPackSize] = useState(String(item.packSize));
  const [receiptError, setReceiptError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    setSaleMode(item.saleMode);
    setPackSize(String(item.packSize));
    setSaleUnit(item.saleMode === "packed" ? "packet" : "piece");
  }, [item.id, item.saleMode, item.packSize]);
  const perform = async (action: () => Promise<unknown>, message: string, onError?: (message: string) => void) => {
    if (submitting.current) return false;
    submitting.current = true;
    setBusy(true);
    try { await action(); await onChanged(); await refresh(); toast(message, "ok"); return true; }
    catch (error) { const message = errorMessage(error); onError?.(message); toast(message, "late"); return false; }
    finally { submitting.current = false; setBusy(false); }
  };
  const input = { saleMode, packets: saleMode === "piece" ? 0 : packets, pieces: saleMode === "packed" ? 0 : pieces, packSize };
  let preview: ReturnType<typeof stockReceipt> | null = null;
  let validation = "";
  try {
    preview = stockReceipt(input);
    if (!Number.isSafeInteger(item.currentStock + preview.piecesAdded)) throw new Error("Resulting stock exceeds the supported quantity limit");
  } catch (error) { validation = errorMessage(error); preview = null; }
  const added = preview?.piecesAdded ?? 0;
  const conversion = saleMode === "piece" ? item.packSize : Number(packSize);
  const after = item.availablePieces + added;
  async function addStock() {
    if (!preview) { setReceiptError(validation); return; }
    setReceiptError("");
    const saved = await perform(() => api.post(`inventory/items/${item.id}/receive`, input), "Stock added", setReceiptError);
    if (saved) { setPackets("0"); setPieces("0"); }
  }
  return <div className="space-y-4 rounded-xl border border-rule bg-paper p-3">
    <div>
      <p className="label">Add Stock</p>
      <div role="group" aria-label="Sale mode" className="mb-3 grid grid-cols-1 gap-1 rounded-lg bg-paper-sunken p-1 sm:grid-cols-3">
        {([{ value: "piece", label: "Piece Only" }, { value: "packed", label: "Packed Only" }, { value: "both", label: "Both (Piece & Packed)" }] as const).map(mode => (
          <button key={mode.value} type="button" aria-pressed={saleMode === mode.value} disabled={busy}
            onClick={() => { setSaleMode(mode.value); setReceiptError(""); }}
            className={`rounded-md px-3 py-2.5 text-sm font-semibold ${saleMode === mode.value ? "bg-ink text-white" : "text-ink-soft hover:bg-rule"}`}>{mode.label}</button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {saleMode !== "piece" && <Field label="Pieces per pack"><TextInput type="number" min="1" step="1" value={packSize} disabled={busy} onChange={value => { setPackSize(value); setReceiptError(""); }} /></Field>}
        {saleMode !== "piece" && <Field label="Packs to add"><TextInput type="number" min="0" step="1" value={packets} disabled={busy} onChange={value => { setPackets(value); setReceiptError(""); }} /></Field>}
        {saleMode !== "packed" && <Field label={saleMode === "both" ? "Loose pieces to add" : "Pieces to add"}><TextInput type="number" min="0" step="1" value={pieces} disabled={busy} onChange={value => { setPieces(value); setReceiptError(""); }} /></Field>}
      </div>
      <dl aria-live="polite" className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-paper-sunken p-3 text-sm">
        <div><dt className="text-xs text-ink-soft">Available before</dt><dd className="font-semibold">{item.availablePieces} pieces</dd></div>
        <div><dt className="text-xs text-ink-soft">Adding</dt><dd className="font-semibold">{added} pieces</dd></div>
        <div><dt className="text-xs text-ink-soft">Available after</dt><dd className="font-semibold">{after} pieces</dd></div>
      </dl>
      {saleMode !== "piece" && Number.isSafeInteger(conversion) && conversion > 0 && <p className="mt-2 text-xs text-ink-soft">1 pack = {conversion} pieces. After addition: {Math.floor(after / conversion)} packs + {after % conversion} pieces.</p>}
      {item.reservedPieces > 0 && <p className="mt-2 text-xs text-ink-soft">On hand: {item.currentStock} pieces; {item.reservedPieces} reserved.</p>}
      {receiptError && <p role="alert" className="mt-2 text-sm text-late">{receiptError}</p>}
      <Button className="mt-3" variant="primary" size="sm" disabled={busy} onClick={() => void addStock()}>{busy ? "Saving…" : "Add Stock"}</Button>
    </div>
    <div>
      <p className="label">Menu selling options</p>
      <p className="mb-2 text-xs text-ink-soft">Link separate menu entries for a single piece and a full packet. Set each selling price in <Link href="/admin/menu" className="underline">Menu</Link>. Food cooked to order needs no stock link.</p>
      <div className="space-y-1">
        {links.map(link => <div key={link.menuItemId} className="flex items-center justify-between gap-2 rounded-lg bg-paper-sunken p-2 text-xs">
          <span><b>{link.itemName}</b> · {link.quantityRequired} piece{link.quantityRequired === 1 ? "" : "s"} per sale {link.price !== undefined && `· ${formatMoney(link.price)}`} {!allowsStockSale(item.saleMode, link.saleUnit ?? "piece") && " · Disabled by sale mode"}</span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => perform(() => api.del(`inventory/items/${item.id}/menu-links/${link.menuItemId}`), "Menu link removed")}>Remove</Button>
        </div>)}
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <Field label="Menu entry"><select className="field" value={menuItemId} onChange={event => setMenuItemId(event.target.value)}><option value="">Choose menu entry</option>{menu.filter(entry => !entry.stockItemId || entry.stockItemId === item.id).map(entry => <option key={entry.id} value={entry.id}>{entry.name} · {formatMoney(entry.price)}</option>)}</select></Field>
        <Field label="Sell as"><select className="field" value={saleUnit} onChange={event => setSaleUnit(event.target.value)}>{item.saleMode !== "packed" && <option value="piece">Single piece (1)</option>}{item.saleMode !== "piece" && <option value="packet">Packet ({item.packSize} pieces)</option>}</select></Field>
      </div>
      <Button size="sm" className="mt-2" disabled={busy || !menuItemId} onClick={() => perform(async () => { await api.post(`inventory/items/${item.id}/menu-links`, { menuItemId, saleUnit }); setMenuItemId(""); }, "Selling option linked")}>Link selling option</Button>
    </div>
  </div>;
}
