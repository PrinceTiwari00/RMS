"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { api, errorMessage } from "@/lib/api";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { Button, Card, Chip, Empty, Icon, Spinner, toast } from "@/components/ui";
import { formatClock } from "@/domain/time";
import type { ServiceBoard, ServiceDish } from "@/types";

export default function FoodPickupPage() {
  const { allowed, user, refresh } = useStore();
  const canServe = allowed("pos.serve");
  const { data, error, reload } = usePoll<ServiceBoard>(canServe ? "service" : null, { interval: 3000, enabled: canServe });
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const lock = useRef(false);
  useLiveEvents((event) => { if (["kds.updated", "order.updated"].includes(event.type)) void reload(); }, { enabled: canServe });

  async function act(dish: ServiceDish, action: "collect" | "serve" | "return") {
    if (lock.current) return;
    lock.current = true;
    setBusy(dish.id);
    setActionError(null);
    try {
      await api.post(`service/lines/${dish.id}/${action}`, {});
      toast(action === "collect" ? `Collected ${dish.name} for ${dish.tableLabel}` : action === "serve" ? `${dish.name} marked served` : "Dish returned to the pass", "ok");
      await reload();
      await refresh();
    } catch (caught) { setActionError(errorMessage(caught)); }
    finally { lock.current = false; setBusy(null); }
  }

  if (!canServe) return <div className="page"><Card><Empty title="Food pickup access required" hint="Sign in as a server, bartender, shift lead or manager." icon="lock" /></Card></div>;
  const ready = (data?.dishes ?? []).filter((dish) => !dish.pickedUpAt).sort((a, b) => Number(b.serverId === user?.id) - Number(a.serverId === user?.id));
  const collected = (data?.dishes ?? []).filter((dish) => dish.pickedUpAt);
  const manager = allowed("reports.zreport") || allowed("admin.users");

  return <div className="mx-auto max-w-[1400px] space-y-5 p-4 sm:p-6 xl:p-8">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div><p className="mb-2 text-xs font-bold uppercase tracking-widest text-brand-700">Kitchen → Server → Guest</p><h1 className="text-3xl font-extrabold tracking-tight">Food pickup</h1><p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-soft">Food appears after the cook marks it ready. Direct-serve drinks and packaged items appear as soon as the order is confirmed. Collect the listed items, then deliver them to the destination shown.</p></div>
      <div className="flex items-center gap-2"><Chip tone="brand">Refreshes every 3s</Chip><Button onClick={() => void reload()}><Icon name="refresh" className="size-4" />Refresh</Button></div>
    </header>
    <div className="grid gap-3 rounded-2xl bg-brand-900 p-5 text-white sm:grid-cols-3">
      <Step number="1" title="Ready to serve" detail="Food after cooking; direct-serve items immediately." />
      <Step number="2" title="Server: collect" detail="Check the table and dish, take the plates, then tap Collect." />
      <Step number="3" title="Server: mark Served" detail="After handing the food to the guest, tap Mark served." />
    </div>
    {(error || actionError) && <div role="alert" className="rounded-xl border border-amber-200 bg-warn-soft p-4 text-sm"><strong>{error ? "Live updates interrupted. " : "Handoff not saved. "}</strong>{actionError || error}<Button className="ml-3" onClick={() => void reload()}>Retry list</Button></div>}
    {!data && !error && <div className="flex items-center gap-3 p-5 text-sm text-ink-soft"><Spinner />Checking the kitchen pass…</div>}
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card title="Ready for pickup" subtitle="Direct-serve items are ready immediately; other courses may still be cooking." icon="expo" action={<Chip tone="ok">{ready.reduce((sum, dish) => sum + dish.quantity, 0)} dishes</Chip>}>
        {!ready.length ? <Empty title={data ? "No dishes waiting for pickup" : "Waiting for kitchen data"} hint="Confirmed direct-serve items and prepared food appear here." icon="kitchen" /> : <div className="space-y-3">{ready.map((dish) => <Dish key={dish.id} dish={dish} mine={dish.serverId === user?.id}>
          <Button variant="primary" className="w-full" disabled={Boolean(busy) || Boolean(error)} onClick={() => void act(dish, "collect")}><Icon name="check" className="size-4" />{busy === dish.id ? "Saving…" : `Collect ${dish.quantity} × ${dish.name}`}</Button>
        </Dish>)}</div>}
      </Card>
      <Card title="Collected · take to the table" subtitle="Mark served only after the guest receives the food." icon="table" action={<Chip tone="info">{collected.reduce((sum, dish) => sum + dish.quantity, 0)} dishes</Chip>}>
        {!collected.length ? <Empty title="Nothing being delivered" hint="Dishes you collect move here until you mark them served." icon="table" /> : <div className="space-y-3">{collected.map((dish) => {
          const canComplete = dish.pickedUpBy === user?.id || manager;
          return <Dish key={dish.id} dish={dish} mine={dish.serverId === user?.id}>
            <p className="mb-3 text-xs font-semibold text-ink-soft">Collected by {dish.collectorName} at {formatClock(dish.pickedUpAt)}</p>
            <Button variant="primary" className="w-full" disabled={Boolean(busy) || !canComplete || Boolean(error)} onClick={() => void act(dish, "serve")}>{busy === dish.id ? "Saving…" : "Mark served at table"}</Button>
            {canComplete && <button type="button" className="mt-3 w-full py-1 text-xs font-bold text-ink-soft underline disabled:opacity-40" disabled={Boolean(busy) || Boolean(error)} onClick={() => void act(dish, "return")}>Returned the plates? Put back on the pass</button>}
          </Dish>;
        })}</div>}
      </Card>
    </div>
    <p className="text-xs leading-relaxed text-ink-faint">Marking a dish served keeps its ticket open for payment. Partial courses can be served separately. {data && `Last kitchen snapshot: ${formatClock(data.now)}.`} {allowed("pos.open") && <Link href="/pos" className="font-bold text-brand-700 underline">Return to POS</Link>}</p>
  </div>;
}

function Step({ number, title, detail }: { number: string; title: string; detail: string }) {
  return <div className="flex items-start gap-3"><span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-white/30 text-xs font-bold">{number}</span><div><p className="text-sm font-bold">{title}</p><p className="mt-1 text-xs leading-relaxed text-brand-100">{detail}</p></div></div>;
}

function Dish({ dish, mine, children }: { dish: ServiceDish; mine: boolean; children: React.ReactNode }) {
  const destination = dish.channel === "dine_in" || dish.channel === "qr" ? dish.tableLabel : `${dish.channel === "delivery" ? "Delivery" : "Takeaway"} · ${dish.guestName || `#${dish.checkNumber}`}`;
  return <article id={`dish-${dish.id}`} className="rounded-xl border border-rule bg-paper p-4">
    <div className="mb-3 flex flex-wrap items-start justify-between gap-2"><div><p className="text-xl font-extrabold text-brand-800">{destination}</p><p className="mt-1 text-xs text-ink-faint">Ticket #{dish.checkNumber} · {dish.stationName}</p></div>{mine && <Chip tone="brand">Your table</Chip>}</div>
    <p className="text-base font-extrabold">{dish.quantity} × {dish.name}</p>
    {!dish.requiresPreparation && <p className="mt-1 text-sm font-bold text-brand-700">Direct serve · no kitchen preparation needed</p>}
    {dish.modifiers.length > 0 && <p className="mt-1 text-xs text-ink-soft">{dish.modifiers.map((modifier) => modifier.name).join(", ")}</p>}
    {dish.note && <p className="mt-2 rounded-lg bg-warn-soft p-2 text-sm font-semibold">Kitchen note: {dish.note}</p>}
    <p className="mb-4 mt-2 text-xs text-ink-soft">Assigned server: {dish.serverName || "Unassigned"}{dish.seat > 0 ? ` · Seat ${dish.seat}` : ""} · Ready {formatClock(dish.readyAt)}</p>
    {children}
  </article>;
}
