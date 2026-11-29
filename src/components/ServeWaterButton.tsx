"use client";

import { useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useStore } from "@/lib/store";
import { Button, Modal, toast } from "@/components/ui";
import { formatMoney } from "@/domain/money";
import type { ServiceRequestInfo } from "@/types";

export function ServeWaterButton({ request, onDone }: { request: ServiceRequestInfo; onDone: () => void }) {
  const { state, allowed, refresh } = useStore();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"complimentary" | "menu_item">("complimentary");
  const [quantity, setQuantity] = useState("1");
  const [menuItemId, setMenuItemId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const drinks = (state?.menu ?? []).filter((item) => item.isAvailable && item.course === "drink" && !item.groups.some((group) => group.isRequired));
  const selected = drinks.find((item) => item.id === menuItemId);
  if (!allowed("pos.serve")) return <span className="text-xs text-ink-faint">A server must record water delivery</span>;

  async function fulfill() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await api.post(`floor/requests/${request.id}/fulfill-water`, { kind, quantity: Number(quantity), menuItemId: kind === "menu_item" ? menuItemId : undefined });
      setOpen(false);
      toast(kind === "menu_item" ? "Water added to the ticket and marked served" : "Complimentary water marked served · no charge", "ok");
      onDone();
      await refresh();
    } catch (caught) { setError(errorMessage(caught)); }
    finally { lock.current = false; setBusy(false); }
  }

  return <>
    <Button variant="primary" size="sm" onClick={() => { setKind("complimentary"); setQuantity("1"); setMenuItemId(drinks.find((item) => /water/i.test(item.name))?.id ?? ""); setError(null); setOpen(true); }}>Serve water</Button>
    <Modal open={open} onClose={() => { if (!busy) setOpen(false); }} title={`Water delivered · ${request.tableLabel}`} subtitle="Record what the guest actually received" width="max-w-md">
      <p className="mb-4 text-sm leading-relaxed text-ink-soft">Confirm only after delivering the water. Choose whether it was complimentary or a priced drink from the menu.</p>
      <label className="mb-3 flex items-start gap-3 rounded-xl border border-rule p-3"><input className="mt-1" type="radio" name={`water-kind-${request.id}`} checked={kind === "complimentary"} disabled={busy} onChange={() => setKind("complimentary")} /><span><span className="block text-sm font-bold">Complimentary drinking water</span><span className="mt-1 block text-xs text-ink-faint">Records service delivery. Nothing is added to the bill.</span></span></label>
      <label className="mb-4 flex items-start gap-3 rounded-xl border border-rule p-3"><input className="mt-1" type="radio" name={`water-kind-${request.id}`} checked={kind === "menu_item"} disabled={busy || !allowed("pos.open")} onChange={() => setKind("menu_item")} /><span><span className="block text-sm font-bold">Bottled water / menu drink</span><span className="mt-1 block text-xs text-ink-faint">Adds the selected item at its menu price and marks it served.</span></span></label>
      {kind === "menu_item" && <label className="mb-4 block"><span className="label">Item delivered</span><select className="field" disabled={busy} value={menuItemId} onChange={(event) => setMenuItemId(event.target.value)}><option value="">Select a menu drink</option>{drinks.map((item) => <option key={item.id} value={item.id}>{item.name} · {formatMoney(item.price)}</option>)}</select></label>}
      <label className="mb-4 block"><span className="label">Quantity {kind === "complimentary" ? "(portions served)" : "(menu units)"}</span><input className="field" type="number" min={1} max={100} step={1} value={quantity} disabled={busy} onChange={(event) => setQuantity(event.target.value)} /></label>
      {kind === "menu_item" && selected && <p className="mb-4 rounded-lg bg-brand-50 p-3 text-sm font-bold text-brand-800">Add {quantity || "0"} × {selected.name}: {formatMoney(selected.price * (Number(quantity) || 0))} before applicable tax/service charge.</p>}
      {error && <p role="alert" className="mb-4 text-sm font-semibold text-late">{error}</p>}
      <div className="flex gap-2"><Button className="flex-1" disabled={busy} onClick={() => setOpen(false)}>Back</Button><Button variant="primary" className="flex-1" disabled={busy || !Number.isInteger(Number(quantity)) || Number(quantity) < 1 || Number(quantity) > 100 || (kind === "menu_item" && !selected)} onClick={() => void fulfill()}>{busy ? "Saving…" : kind === "menu_item" ? "Add to bill & mark served" : "Mark served · no charge"}</Button></div>
    </Modal>
  </>;
}
