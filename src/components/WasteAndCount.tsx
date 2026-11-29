"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorMessage, qs } from "@/lib/api";
import { usePoll, useStore } from "@/lib/store";
import { Button, Card, Field, TextInput, toast } from "@/components/ui";
import { formatClock, formatDay } from "@/domain/time";
import { availableWasteItems } from "@/domain/waste";
import type { WasteEntry } from "@/types";
import type { WasteCursor, WasteItem, WasteResult, WasteSectionData } from "@/types/waste";

export function WasteAndCount({ onChanged }: { onChanged: () => void }) {
  const { allowed } = useStore();
  const authorized = allowed("admin.waste");
  const { data, error, reload } = usePoll<WasteSectionData>(authorized ? "inventory/waste" : null, { interval: 5000, enabled: authorized });
  const [stockChanges, setStockChanges] = useState<Record<string, WasteResult>>({});
  const [older, setOlder] = useState<WasteEntry[]>([]);
  const [cursor, setCursor] = useState<WasteCursor | null | undefined>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const olderInFlight = useRef(false);
  useEffect(() => {
    if (!data) return;
    // Retain rows already seen when new entries shift the first history page.
    setOlder(previous => [...new Map([...previous, ...data.entries].map(entry => [entry.id, entry])).values()]);
  }, [data]);
  if (!authorized) return null;
  if (!data) return <Card title="Waste & Count"><p role="status">{error ?? "Loading waste and available stock…"}</p></Card>;

  const items = availableWasteItems(data, stockChanges);
  const records = new Map([...older, ...data.entries].map(entry => [entry.id, entry]));
  const entries = [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.sequence - a.sequence);
  const next = cursor === undefined ? data.nextCursor : cursor;

  async function loadOlder() {
    if (!next || olderInFlight.current) return;
    olderInFlight.current = true; setLoadingOlder(true);
    try {
      const result = await api.get<WasteSectionData>(`inventory/waste${qs({ beforeAt: next.createdAt, beforeSequence: next.sequence })}`);
      setOlder(previous => [...previous, ...result.entries]);
      setCursor(result.nextCursor);
    } catch (caught) { toast(errorMessage(caught), "late"); }
    finally { olderInFlight.current = false; setLoadingOlder(false); }
  }

  return <section aria-label="Waste & Count" className="grid items-start gap-4 lg:grid-cols-[minmax(280px,1fr)_minmax(0,1.4fr)]">
    <Card title="Waste & Count">
      {error && <p role="alert" className="mb-3 text-sm text-late">{error}</p>}
      <WasteForm items={items} onStale={() => void reload()} onSaved={result => {
        setStockChanges(previous => ({ ...previous, [result.item.id]: result }));
        setOlder(previous => [...previous, result.entry]);
        onChanged(); void reload();
      }} />
    </Card>
    <Card title="Waste Log">
      {!entries.length && <p className="text-sm text-ink-faint">No waste recorded.</p>}
      <ul className="max-h-[36rem] divide-y divide-rule overflow-y-auto">
        {entries.map(entry => <li key={entry.id} className="py-3 first:pt-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><p className="font-semibold text-ink">{entry.itemName}</p><p className="text-xs text-ink-faint">{entry.sku}</p></div>
            <div className="text-right text-sm"><p className="font-bold text-ink">{entry.enteredQuantity} {entry.saleUnit === "packet" ? "packs" : entry.saleUnit === "piece" ? "pieces" : entry.unit}</p>
              <p className="text-xs text-ink-faint">{entry.quantity} {entry.unit} deducted{entry.saleUnit === "packet" ? ` · ${entry.packSizeSnapshot} pieces/pack` : ""}</p>
            </div>
          </div>
          {entry.notes && <p className="mt-2 text-sm whitespace-pre-wrap break-words text-ink-soft">{entry.notes}</p>}
          <p className="mt-2 text-xs text-ink-faint"><time dateTime={entry.createdAt.replace(" ", "T")}>{formatDay(entry.createdAt)} · {formatClock(entry.createdAt)}</time> · {entry.loggedBy || "system"}</p>
        </li>)}
      </ul>
      {next && <Button variant="ghost" className="mt-3" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? "Loading…" : "Load older entries"}</Button>}
    </Card>
  </section>;
}

export function WasteForm({ items, onSaved, onStale }: { items: WasteItem[]; onSaved: (result: WasteResult) => void; onStale: () => void }) {
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [chosenUnit, setChosenUnit] = useState("piece");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const submitting = useRef(false);
  const retry = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const available = items.filter(item => item.availablePieces > 0);
  const item = available.find(item => item.id === itemId);
  const unit = item?.saleMode === "packed" ? "packet" : item?.saleMode === "piece" ? "piece" : chosenUnit;
  const multiplier = unit === "packet" ? item?.packSize ?? 0 : 1;
  const qty = Number(quantity), base = qty * multiplier;
  const valid = Boolean(item) && Number.isSafeInteger(qty) && qty > 0 && Number.isSafeInteger(multiplier) && multiplier > 0 && Number.isSafeInteger(base) && base > 0;
  const exceeds = Boolean(item && base > item.availablePieces);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    if (!item || !valid) { setError("Choose an in-stock item and enter a positive whole quantity."); return; }
    if (exceeds) { setError(`Only ${item.availablePieces} pieces available. Reduce the waste quantity.`); return; }
    const details = { inventoryItemId: item.id, quantity: qty, unit, notes: notes.trim(), ...(unit === "packet" ? { packSize: multiplier } : {}) };
    const fingerprint = JSON.stringify(details);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, requestId: crypto.randomUUID() };
    submitting.current = true; setBusy(true); setError(null); setSuccess(null);
    try {
      const result = await api.post<WasteResult>("inventory/waste", { ...details, requestId: retry.current.requestId });
      const message = `Waste saved. ${result.item.availablePieces} pieces available; ${result.item.currentStock} pieces in stock.`;
      setSuccess(message); toast(message, "ok");
      setQuantity(""); setNotes(""); retry.current = null;
      onSaved(result);
    } catch (caught) { setError(errorMessage(caught)); onStale(); }
    finally { submitting.current = false; setBusy(false); }
  }

  return <form onSubmit={event => void save(event)} className="flex flex-col gap-3">
    <Field label="Item"><select className="field" value={item?.id ?? ""} onChange={event => { setItemId(event.target.value); setError(null); }} disabled={busy} required>
      <option value="">{available.length ? "Choose an item" : "No stock available for waste"}</option>
      {available.map(entry => <option key={entry.id} value={entry.id}>{entry.name} · {entry.sku}</option>)}
    </select></Field>
    {item && <p className="text-sm font-semibold text-ink">Available: {item.availablePieces} pieces{unit === "packet" ? ` · 1 pack = ${item.packSize} pieces` : ""}</p>}
    <div className="grid grid-cols-2 gap-3">
      <Field label="Quantity"><TextInput value={quantity} onChange={setQuantity} type="number" min={1} step="1" placeholder="0" disabled={busy} inputMode="numeric" /></Field>
      <Field label="Unit">{item?.saleMode === "both" ? <select className="field" value={chosenUnit} onChange={event => setChosenUnit(event.target.value)} disabled={busy}><option value="piece">Pieces</option><option value="packet">Packs</option></select> : <p className="field">{unit === "packet" ? "Packs" : "Pieces"}</p>}</Field>
    </div>
    <Field label="Damage note (optional)"><TextInput value={notes} onChange={setNotes} maxLength={280} disabled={busy} placeholder="e.g. Broken packaging" /></Field>
    {quantity && !valid && <p className="text-sm text-late">Enter a positive whole quantity.</p>}
    {item && valid && <p className={`text-sm ${exceeds ? "text-late" : "text-ink-soft"}`}>{exceeds ? `Only ${item.availablePieces} pieces available.` : `${base} pieces will be deducted · ${item.availablePieces - base} pieces remaining available`}</p>}
    {error && <p role="alert" className="text-sm text-late">{error}</p>}
    {success && <p role="status" className="text-sm font-semibold text-ok">{success}</p>}
    <Button type="submit" variant="primary" disabled={busy || !valid || exceeds}>{busy ? "Saving…" : "Save Waste"}</Button>
  </form>;
}
