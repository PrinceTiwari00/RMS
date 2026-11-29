"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorMessage, qs } from "@/lib/api";
import { usePoll, useStore } from "@/lib/store";
import { Button, Card, Field, TextInput, toast } from "@/components/ui";
import { adjustmentItems, adjustmentPreview, adjustmentReason } from "@/domain/stock-adjustment";
import { formatClock, formatDay } from "@/domain/time";
import type { AdjustmentCursor, AdjustmentItem, AdjustmentResult, AdjustmentSection, StockAdjustment } from "@/types/stock-adjustment";

const signed = (value: number) => `${value > 0 ? "+" : ""}${value}`;

export function StockAdjustmentPanel({ onChanged }: { onChanged: () => void }) {
  const { allowed } = useStore();
  const authorized = allowed("admin.inventory");
  const { data, error, reload } = usePoll<AdjustmentSection>(authorized ? "inventory/adjustments" : null, { interval: 5000, enabled: authorized });
  const [changes, setChanges] = useState<Record<string, AdjustmentResult>>({});
  const [history, setHistory] = useState<StockAdjustment[]>([]);
  const [cursor, setCursor] = useState<AdjustmentCursor | null | undefined>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingRef = useRef(false);
  useEffect(() => {
    if (data) setHistory(previous => [...new Map([...previous, ...data.entries].map(entry => [entry.id, entry])).values()]);
  }, [data]);
  if (!authorized) return null;
  if (!data) return <Card title="Manual Stock Adjustment"><p role="status">{error ?? "Loading stock and adjustment history…"}</p></Card>;
  const entries = [...new Map([...history, ...data.entries].map(entry => [entry.id, entry])).values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.sequence - a.sequence);
  const next = cursor === undefined ? data.nextCursor : cursor;

  async function loadOlder() {
    if (!next || loadingRef.current) return;
    loadingRef.current = true; setLoadingOlder(true);
    try {
      const result = await api.get<AdjustmentSection>(`inventory/adjustments${qs({ beforeAt: next.createdAt, beforeSequence: next.sequence })}`);
      setHistory(previous => [...previous, ...result.entries]); setCursor(result.nextCursor);
    } catch (caught) { toast(errorMessage(caught), "late"); }
    finally { loadingRef.current = false; setLoadingOlder(false); }
  }

  return <section aria-label="Manual Stock Adjustment" className="grid items-start gap-4 lg:grid-cols-[minmax(280px,1fr)_minmax(0,1.4fr)]">
    <Card title="Manual Stock Adjustment">
      {error && <p role="alert" className="mb-3 text-sm text-late">{error}</p>}
      <StockAdjustmentForm items={adjustmentItems(data, changes)} onStale={() => void reload()} onSaved={result => {
        setChanges(previous => ({ ...previous, [result.item.id]: result }));
        setHistory(previous => [...previous, result.adjustment]);
        onChanged(); void reload();
      }} />
    </Card>
    <Card title="Stock Adjustment History">
      {!entries.length && <p className="text-sm text-ink-faint">No manual adjustments recorded.</p>}
      <div className="max-h-[36rem] divide-y divide-rule overflow-y-auto">
        {entries.map(entry => <details key={entry.id} className="py-3 first:pt-0">
          <summary className="cursor-pointer text-sm text-ink">
            <span className="font-bold">{entry.itemName}</span><span className="ml-2 text-xs text-ink-faint">{entry.sku}</span>
            <span className="mt-1 block font-semibold">{entry.previousQuantity} → {entry.newQuantity} pieces <span className="ml-2 text-ink-soft">({signed(entry.difference)})</span></span>
            <span className="mt-1 block text-xs text-ink-faint">{formatDay(entry.createdAt)} · {formatClock(entry.createdAt)} · {entry.actorName}</span>
          </summary>
          <div className="mt-3 space-y-2 rounded-lg bg-paper-sunken p-3 text-sm text-ink-soft">
            <p className="whitespace-pre-wrap break-words"><strong>Reason:</strong> {entry.reason}</p>
            <p>Available: {entry.previousQuantity} → {entry.newQuantity} pieces · Difference: {signed(entry.difference)} pieces</p>
            <p>Entered: {entry.enteredQuantity} {entry.saleUnit === "packet" ? `packs · ${entry.packSizeSnapshot} pieces/pack` : "pieces"}</p>
            <p>On hand: {entry.previousStock} → {entry.newStock} pieces · Reserved: {entry.reservedPieces} pieces</p>
            <p>Recorded: <time dateTime={entry.createdAt.replace(" ", "T")}>{entry.createdAt}</time></p>
            <p className="break-all text-xs">Item ID: {entry.inventoryItemId}<br />Administrator ID: {entry.actorId}</p>
          </div>
        </details>)}
      </div>
      {next && <Button variant="ghost" className="mt-3" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? "Loading…" : "Load older adjustments"}</Button>}
    </Card>
  </section>;
}

export function StockAdjustmentForm({ items, initialItemId = "", onSaved, onStale }: { items: AdjustmentItem[]; initialItemId?: string; onSaved: (result: AdjustmentResult) => void; onStale: () => void }) {
  const [itemId, setItemId] = useState(initialItemId);
  const [quantity, setQuantity] = useState("");
  const [chosenUnit, setChosenUnit] = useState("piece");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const submitting = useRef(false);
  const retry = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const item = items.find(entry => entry.id === itemId);
  const unit = item?.saleMode === "packed" ? "packet" : item?.saleMode === "piece" ? "piece" : chosenUnit;
  let preview: ReturnType<typeof adjustmentPreview> | null = null, quantityError: string | null = null, reasonValid = false;
  try { if (item && quantity !== "") preview = adjustmentPreview(item, quantity, unit); }
  catch (caught) { quantityError = errorMessage(caught); }
  try { adjustmentReason(reason); reasonValid = true; } catch { /* Written reason is required before saving. */ }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    if (!item || !preview) { setError("Select an item and enter a valid new quantity."); return; }
    let explanation: string;
    try { explanation = adjustmentReason(reason); } catch (caught) { setError(errorMessage(caught)); return; }
    if (!preview.difference) { setError("New quantity is the same as the current available quantity."); return; }
    const details = { inventoryItemId: item.id, quantity: preview.enteredQuantity, unit, reason: explanation, expectedStock: item.currentStock, expectedAvailable: item.availablePieces, ...(unit === "packet" ? { packSize: item.packSize } : {}) };
    const fingerprint = JSON.stringify(details);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, requestId: crypto.randomUUID() };
    submitting.current = true; setBusy(true); setError(null); setSuccess(null);
    try {
      const result = await api.post<AdjustmentResult>("inventory/adjustments", { ...details, requestId: retry.current.requestId });
      const message = `Adjustment saved: ${result.adjustment.previousQuantity} → ${result.adjustment.newQuantity} pieces (${signed(result.adjustment.difference)}).`;
      setSuccess(message); toast(message, "ok");
      setQuantity(""); setReason(""); retry.current = null;
      onSaved(result);
    } catch (caught) { setError(errorMessage(caught)); onStale(); }
    finally { submitting.current = false; setBusy(false); }
  }

  return <form onSubmit={event => void save(event)} className="flex flex-col gap-3">
    <Field label="Item"><select className="field" value={itemId} onChange={event => { setItemId(event.target.value); setError(null); }} disabled={busy} required>
      <option value="">Choose an inventory item</option>
      {items.map(entry => <option key={entry.id} value={entry.id}>{entry.name} · {entry.sku}{entry.isActive ? "" : " · Inactive"}</option>)}
    </select></Field>
    {item && <div className="text-sm text-ink"><p className="font-semibold">Current available: {item.availablePieces} pieces</p>{item.reservedPieces > 0 && <p className="mt-1 text-xs text-ink-faint">{item.reservedPieces} pieces reserved by open orders · {item.currentStock} pieces on hand</p>}</div>}
    <div className="grid grid-cols-2 gap-3">
      <Field label="New quantity"><TextInput value={quantity} onChange={setQuantity} type="number" min={0} step="1" placeholder="New available total" disabled={busy} inputMode="numeric" /></Field>
      <Field label="Unit">{item?.saleMode === "both" ? <select className="field" value={chosenUnit} onChange={event => setChosenUnit(event.target.value)} disabled={busy}><option value="piece">Pieces</option><option value="packet">Packs</option></select> : <p className="field">{unit === "packet" ? "Packs" : "Pieces"}</p>}</Field>
    </div>
    {item && unit === "packet" && <p className="text-xs text-ink-faint">1 pack = {item.packSize} pieces</p>}
    <Field label="Reason (required)"><textarea className="field min-h-20" value={reason} onChange={event => setReason(event.target.value)} required maxLength={1000} disabled={busy} placeholder="e.g. Physical stock count correction" /></Field>
    {quantityError && <p className="text-sm text-late">{quantityError}</p>}
    {preview && item && <p className="rounded-lg bg-paper-sunken p-3 text-sm font-semibold text-ink">Available: {item.availablePieces} → {preview.newQuantity} pieces · Adjustment: {signed(preview.difference)} pieces</p>}
    {error && <p role="alert" className="text-sm text-late">{error}</p>}
    {success && <p role="status" className="text-sm font-semibold text-ok">{success}</p>}
    <Button type="submit" variant="primary" disabled={busy || !preview?.difference || !reasonValid}>{busy ? "Saving…" : "Save Adjustment"}</Button>
  </form>;
}
