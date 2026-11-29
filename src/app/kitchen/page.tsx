"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { toast } from "@/components/ui";
import { KitchenNavigation } from "@/components/KitchenNavigation";
import { mergeKitchenDisplay, type KitchenPatch } from "@/domain/kitchen-display";
import type { KitchenDisplay, KitchenPreparation } from "@/types/kitchen-display";

const labels = { received: "Order Received", cooking: "Cooking", ready: "Ready to Serve" };
const colors = {
  received: "border-amber-400 bg-amber-400 text-slate-950",
  cooking: "border-sky-400 bg-sky-400 text-slate-950",
  ready: "border-emerald-400 bg-emerald-400 text-slate-950",
};
const clock = (stamp: string) => stamp.slice(11, 16);

export default function KitchenPage() {
  const { user, loading, allowed, signOut, error: sessionError } = useStore();
  const router = useRouter();
  const canView = Boolean(user?.id) && allowed("kds.view");
  const canUpdate = canView && allowed("kds.ready");
  const { data, error, reload } = usePoll<KitchenDisplay>(canView ? "kitchen/board" : null, { interval: 2000, enabled: canView });
  const connected = useLiveEvents(event => {
    if (["order.created", "order.approved", "order.updated", "kds.updated"].includes(event.type)) void reload();
  }, { enabled: canView });
  const [patches, setPatches] = useState<Record<string, KitchenPatch>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const [signingOut, setSigningOut] = useState(false);
  const logoutLock = useRef(false);

  async function logout() {
    if (logoutLock.current) return;
    logoutLock.current = true;
    setSigningOut(true);
    try { await signOut(); }
    finally { logoutLock.current = false; setSigningOut(false); }
  }

  useEffect(() => { if (!loading && !user?.id) router.replace("/login"); }, [loading, user?.id, router]);
  useEffect(() => {
    if (!data) return;
    setPatches(previous => {
      const current = new Map([...data.active, ...data.ready].map(card => [card.id, card]));
      const remaining = Object.fromEntries(Object.entries(previous).filter(([id, patch]) => {
        const card = current.get(id);
        return card ? card.revision < patch.preparation.revision : data.serverTime <= patch.serverTime;
      }));
      return Object.keys(remaining).length === Object.keys(previous).length ? previous : remaining;
    });
  }, [data]);

  async function update(card: KitchenPreparation) {
    if (!canUpdate || inFlight.current.has(card.id)) return;
    inFlight.current.add(card.id);
    setBusy(new Set(inFlight.current));
    try {
      const result = await api.post<KitchenPatch>(`kitchen/preparations/${card.id}/${card.status === "received" ? "start" : "ready"}`, { revision: card.revision });
      setPatches(previous => ({ ...previous, [card.id]: result }));
    } catch (caught) {
      toast(errorMessage(caught), "late");
    } finally {
      inFlight.current.delete(card.id);
      setBusy(new Set(inFlight.current));
      void reload();
    }
  }

  if (loading || !user?.id) return <main className="grid min-h-dvh place-items-center bg-slate-950 text-xl text-white">Loading kitchen…</main>;
  if (!canView) return <main className="grid min-h-dvh place-items-center bg-slate-950 p-8 text-xl text-white">Kitchen access is required.</main>;
  const board = mergeKitchenDisplay(data, patches);

  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
    {user.role === "manager" && <KitchenNavigation />}
    <main className="flex min-h-dvh min-w-0 flex-1 flex-col bg-slate-950 text-white lg:h-dvh lg:overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-700 px-5 py-4">
        <h1 className="text-3xl font-bold">Kitchen</h1>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-4">
        <p className="flex items-center gap-2 text-sm text-slate-200" role="status">
          <span className={`size-3 rounded-full ${error ? "bg-red-400" : connected ? "bg-emerald-400" : "bg-amber-400"}`} />
          {error ? "Connection interrupted. Retrying automatically." : connected ? "Live orders" : "Checking orders every 2 seconds"}
        </p>
        <button type="button" onClick={() => void logout()} disabled={signingOut} className="min-h-11 rounded-lg border border-slate-500 px-4 py-2 text-base font-bold hover:bg-slate-800 focus-visible:outline-4 focus-visible:outline-white disabled:opacity-50">{signingOut ? "Logging out…" : "Logout"}</button>
        </div>
      </header>
      {sessionError && <p role="alert" className="border-b border-red-500 px-5 py-3 text-red-200">{sessionError}</p>}
      {!canUpdate && <p className="bg-amber-400 px-5 py-3 text-lg font-semibold text-slate-950">View only — kitchen preparation permission is required to update orders.</p>}
      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(260px,22%)]">
        <section aria-label="Active preparation" className="min-h-0 overflow-y-auto p-4 lg:p-5">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-xl font-semibold">To prepare</h2>
            <p className="text-sm text-slate-300">Oldest first · Scroll to see all orders</p>
          </div>
          {!data && !error && <p className="p-6 text-xl">Loading orders…</p>}
          {data && !board.active.length && <p className="rounded-xl border border-slate-700 p-8 text-xl text-slate-200">No orders waiting to be prepared.</p>}
          <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {board.active.map(card => <OrderCard key={card.id} card={card} disabled={!canUpdate || busy.has(card.id) || Boolean(error)} busy={busy.has(card.id)} onAction={() => void update(card)} />)}
          </div>
        </section>
        <section aria-label="Ready to Serve" className="min-h-0 overflow-y-auto border-t border-slate-700 bg-slate-900 p-4 lg:border-t-0 lg:border-l lg:p-5">
          <h2 className="mb-4 text-xl font-bold text-emerald-300">Ready to Serve</h2>
          {data && !board.ready.length && <p className="text-slate-300">Ready orders appear here for server pickup.</p>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
            {board.ready.map(card => <OrderCard key={card.id} card={card} disabled busy={false} />)}
          </div>
        </section>
      </div>
    </main>
    </div>
  );
}

function OrderCard({ card, disabled, busy, onAction }: { card: KitchenPreparation; disabled: boolean; busy: boolean; onAction?: () => void }) {
  return (
    <article aria-label={`Order ${card.orderNumber ?? "—"}, ${labels[card.status]}`} className={`overflow-hidden rounded-xl border-2 ${colors[card.status].split(" ")[0]} bg-slate-900`}>
      <div className={`px-4 py-2 text-lg font-bold ${colors[card.status]}`}>{labels[card.status]}</div>
      <div className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="text-3xl font-bold">#{card.orderNumber ?? "—"}</h3>
          <time dateTime={card.receivedAt.replace(" ", "T")} className="text-lg tabular-nums text-slate-200">{clock(card.receivedAt)}</time>
        </div>
        <p className="mt-1 text-lg font-semibold">{card.destination}</p>
        {card.batchNumber > 1 && <p className="mt-1 font-semibold text-amber-200">New items · Round {card.batchNumber}</p>}
        <ul className="my-4 space-y-4">
          {card.items.map(item => <li key={item.id}>
            <p className="flex gap-3 text-2xl font-bold leading-snug"><span className="shrink-0 text-amber-200">{item.quantity}×</span><span className="min-w-0 break-words">{item.name}</span></p>
            {item.variations.map((variation, index) => <p key={index} className="mt-1 text-lg text-slate-200">{variation}</p>)}
            {item.note && <p className="mt-2 rounded bg-amber-100 px-3 py-2 text-lg font-semibold whitespace-pre-wrap text-slate-950">{item.note}</p>}
          </li>)}
        </ul>
        {card.note && <p className="mb-4 rounded border border-amber-300 p-3 text-lg whitespace-pre-wrap text-amber-100">{card.note}</p>}
        {card.status !== "ready" && <button type="button" disabled={disabled} aria-busy={busy} onClick={onAction} className={`min-h-16 w-full rounded-lg px-3 py-4 text-xl font-extrabold touch-manipulation focus-visible:outline-4 focus-visible:outline-offset-4 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50 ${colors[card.status]}`}>
          {busy ? "SAVING…" : card.status === "received" ? "START COOKING" : "ORDER READY"}
        </button>}
        {card.status === "ready" && card.readyAt && <p className="text-lg text-emerald-200">Ready at {clock(card.readyAt)}</p>}
      </div>
    </article>
  );
}
