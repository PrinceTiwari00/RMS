"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { ServeWaterButton } from "@/components/ServeWaterButton";
import { VisitApprovalQueue } from "@/components/VisitApprovalQueue";
import { api, errorMessage } from "@/lib/api";
import { Button, Card, Chip, Empty, Icon, Spinner, toast, type IconName, type Tone } from "@/components/ui";
import { formatMoney } from "@/domain/money";
import { formatClock, formatDay } from "@/domain/time";
import { isActiveOrder, searchTickets, serviceStage, SERVICE_STAGES, type ServiceStage } from "@/domain/service";
import type { OperationsOverview } from "@/types";

const stageTone: Record<ServiceStage, Tone> = { approval: "warn", draft: "neutral", kitchen: "info", ready: "ok", collected: "info", served: "neutral" };

export default function OverviewPage() {
  const { state, allowed, refresh } = useStore();
  const { data, error, pending, reload } = usePoll<OperationsOverview>("overview", { interval: 10000 });
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState<ServiceStage | "all">("all");
  const [busy, setBusy] = useState<string | null>(null);
  useLiveEvents(() => void reload(), { enabled: Boolean(state?.tenant) });

  const orders = useMemo(() => (data?.activeOrders ?? []).filter(isActiveOrder), [data?.activeOrders]);
  const visible = useMemo(() => searchTickets(orders, search)
    .filter((order) => stage === "all" || serviceStage(order) === stage)
    .sort((a, b) => b.minutesOpen - a.minutesOpen), [orders, search, stage]);

  if (!state) return null;
  if (!data) return (
    <div className="mx-auto max-w-xl p-8">
      {error ? <Card title="Service overview is unavailable" icon="alert">
        <p className="mb-4 text-sm text-ink-soft" role="alert">{error}</p>
        <Button onClick={() => void reload()}>Try again</Button>
      </Card> : <div className="flex items-center gap-3 text-sm text-ink-soft"><Spinner />Loading service overview…</div>}
    </div>
  );

  const metrics = data.metrics;
  const unsent = orders.filter((order) => serviceStage(order) === "draft" && order.activeItems.length > 0);
  const approvals = orders.filter((order) => serviceStage(order) === "approval");
  const available = data.tables.filter((table) => table.status === "available");
  const openValue = orders.reduce((sum, order) => sum + order.total, 0);
  const setup = [
    { label: "Menu ready", detail: "At least one available dish with a price", done: state.menu.some((item) => item.isAvailable && item.price > 0), href: "/admin/menu", permission: "admin.menu" as const },
    { label: "Tables configured", detail: "Seating for dine-in service", done: data.tables.length > 0, href: "/admin/floorplan", permission: "admin.floorplan" as const },
    { label: "Team configured", detail: "Staff accounts beyond the administrator", done: state.staff.some((member) => member.role !== "manager" && member.isActive), href: "/admin/users", permission: "admin.users" as const },
    { label: "Business details", detail: "Restaurant name and address for receipts", done: Boolean(state.restaurant.name && state.restaurant.address), href: "/admin/settings", permission: "admin.settings" as const },
  ].filter((item) => allowed(item.permission));
  const setupDone = setup.filter((item) => item.done).length;

  async function action(id: string, path: string, body: object = {}) {
    if (busy) return;
    setBusy(id);
    try {
      await api.post(path, body);
      await reload();
      toast("Service updated", "ok");
      if (id === "open-day") await refresh();
    } catch (caught) { toast(errorMessage(caught), "late"); }
    finally { setBusy(null); }
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 p-4 sm:p-6 xl:p-8">
      <section className="py-1">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div>
            <p className="mb-2 text-xs font-semibold text-brand-600">Daily operations · {formatDay(data.businessDate)}</p>
            <h1 className="text-3xl font-bold tracking-tight text-ink sm:text-4xl">Service overview</h1>
            <p className="mt-2 max-w-xl text-base leading-relaxed text-ink-soft">Your floor, kitchen, and tickets. Everything you need for a smooth service.</p>
          </div>
          <div className="rounded-2xl border border-rule bg-paper-raised px-5 py-4 shadow-sm">
            <p className="text-caption font-medium text-ink-faint">Business day</p>
            <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-ink"><span className={`size-2 rounded-full ${data.businessDay?.status === "open" ? "bg-ok" : "bg-warn"}`} />
              {data.businessDay?.status === "open" ? "Open for service" : data.businessDay?.status === "closed" ? "Day reconciled" : "Opening required"}
            </p>
            <p className="mt-1 text-caption text-ink-faint">Updated {formatClock(data.now)} · refreshes every 10s</p>
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-2.5">
          {allowed("pos.open") && <Link href="/pos?new=1" className="btn btn-primary"><Icon name="plus" className="size-[18px]" />New ticket</Link>}
          {allowed("host.seat") && <Link href="/floor" className="btn btn-ghost bg-paper-raised"><Icon name="floor" className="size-[18px]" />Manage floor</Link>}
          {allowed("kds.view") && <Link href="/kitchen" className="btn btn-ghost bg-paper-raised"><Icon name="kitchen" className="size-[18px]" />Kitchen display</Link>}
          {allowed("reports.zreport") && <Link href="/admin/zreport" className="btn btn-ghost bg-paper-raised"><Icon name="report" className="size-[18px]" />Reconcile day</Link>}
        </div>
      </section>

      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-warn-soft p-4 text-sm text-ink">
        <span><strong>Updates interrupted.</strong> Showing the last successful snapshot. {error}</span>
        <Button onClick={() => void reload()}>Reconnect</Button>
      </div>}

      <VisitApprovalQueue />
      <div className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-4">
        <Metric label="Closed ticket sales" value={formatMoney(metrics.netSalesToday)} detail={`${metrics.checksToday} closed checks · business day`} icon="cash" />
        <Metric label="Open ticket value" value={formatMoney(openValue)} detail={`${orders.length} active tickets · not settled sales`} icon="receipt" />
        <Metric label="Tables in use" value={`${metrics.occupiedTables} / ${data.tables.length}`} detail={`${available.length} available · ${metrics.dirtyTables} to clean`} icon="floor" />
        <Metric label="Dishes ready for pickup" value={String(metrics.readyForPickup ?? 0)} detail={`${metrics.pendingKds} pending kitchen items`} icon="expo" />
      </div>

      <div className="grid items-start gap-6 2xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <Card title="Needs attention" subtitle="A working queue for the next action, across your restaurant." icon="alert">
            <div className="grid gap-3 sm:grid-cols-2">
              <Attention label="QR orders to approve" count={approvals.length} detail="Review guest selections before sending" icon="qr" href={allowed("pos.open") ? "/pos" : undefined} tone="warn" />
              <Attention label="Dishes ready for pickup" count={metrics.readyForPickup ?? 0} detail="Collect from the pass, then mark served at the table" icon="expo" href={allowed("pos.serve") ? "/service" : undefined} tone="ok" />
              <Attention label="Unsent tickets" count={unsent.length} detail="Items entered but not sent to the kitchen" icon="pos" href={allowed("pos.open") ? "/pos" : undefined} tone="warn" />
              <Attention label="Late kitchen tickets" count={metrics.lateKds} detail="Check timing and let waiting guests know" icon="clock" href={allowed("kds.view") ? "/kitchen" : undefined} tone="late" />
            </div>
            {data.serviceRequests.length > 0 && <div className="mt-4 space-y-2 border-t border-rule pt-4">
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-faint">Guest requests</p>
              {data.serviceRequests.slice(0, 5).map((request) => <div key={request.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-paper p-3">
                <div><p className="text-sm font-bold">{request.tableLabel} · {request.requestType.replaceAll("_", " ")}</p><p className="mt-1 text-xs text-ink-soft">{request.note || request.guestName || "Guest needs assistance"} · {Math.floor(request.elapsedSeconds / 60)}m waiting</p></div>
                {request.requestType === "water" ? <ServeWaterButton request={request} onDone={() => void reload()} /> : allowed("host.seat") && <Button disabled={Boolean(busy)} onClick={() => void action(request.id, `floor/requests/${request.id}/${request.status === "open" ? "acknowledge" : "resolve"}`)}>{busy === request.id ? "Saving…" : request.status === "open" ? "Acknowledge" : "Resolve"}</Button>}
              </div>)}
              {data.serviceRequests.length > 5 && allowed("host.seat") && <Link href="/floor" className="text-sm font-bold text-brand-700">View all {data.serviceRequests.length} requests →</Link>}
            </div>}
          </Card>

          <Card title="Live tickets" subtitle="Oldest tickets first. Open a ticket to continue the order." icon="receipt" action={<Chip tone="brand">{orders.length} active</Chip>}>
            <label className="relative mb-4 block"><span className="sr-only">Search active tickets</span><Icon name="search" className="absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-ink-faint" /><input className="field !pl-10" placeholder="Search table, check number, guest or server" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <div className="mb-4 flex flex-wrap gap-1.5" aria-label="Filter tickets">
              {(["all", "approval", "draft", "kitchen", "ready", "collected", "served"] as const).map((value) => <button type="button" key={value} aria-pressed={stage === value} onClick={() => setStage(value)} className={`min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${stage === value ? "border-brand-500 bg-brand-50 text-brand-700" : "border-rule text-ink-soft hover:bg-paper"}`}>{value === "all" ? "All tickets" : SERVICE_STAGES[value]}</button>)}
            </div>
            {!visible.length ? <Empty title={orders.length ? "No matching tickets" : "No active tickets"} hint={orders.length ? "Change the search or status filter." : "Start a ticket when your first guests arrive."} icon="receipt" /> :
              <div className="overflow-x-auto"><table className="w-full text-left text-sm">
                <thead><tr className="border-b border-rule text-xs uppercase tracking-wide text-ink-faint"><th className="pb-3 pr-4 font-bold">Ticket</th><th className="pb-3 pr-4 font-bold">Progress</th><th className="pb-3 pr-4 font-bold">Open</th><th className="pb-3 text-right font-bold">Total</th></tr></thead>
                <tbody>{visible.map((order) => <tr key={order.id} className="border-b border-rule/60 last:border-0 hover:bg-paper/70">
                  <td className="py-3.5 pr-3"><Link href={allowed("pos.open") ? `/pos?order=${encodeURIComponent(order.id)}` : allowed("kds.view") ? "/kitchen" : "/overview"} className="block font-bold text-brand-700 hover:underline">{order.tableLabel || order.guestName || "Walk-in"}<span className="ml-2 font-normal text-ink-faint">#{order.checkNumber}</span></Link><p className="mt-1 text-xs text-ink-faint">{order.channel.replaceAll("_", " ")} · {order.serverName || "Unassigned"}</p></td>
                  <td className="py-3.5 pr-3"><Chip tone={stageTone[serviceStage(order)]}>{SERVICE_STAGES[serviceStage(order)]}</Chip></td>
                  <td className="whitespace-nowrap py-3.5 pr-3 text-xs font-semibold text-ink-soft">{order.minutesOpen}m</td>
                  <td className="whitespace-nowrap py-3.5 text-right font-bold">{formatMoney(order.total)}</td>
                </tr>)}</tbody>
              </table></div>}
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Kitchen workload" subtitle="Pending items by station" icon="kitchen">
            <div className="space-y-4">{data.kds.byStation.map((entry) => <div key={entry.station.id}>
              <div className="mb-1.5 flex items-center justify-between text-sm"><span className="flex items-center gap-2 font-semibold"><span className="size-2 rounded-full" style={{ background: entry.station.color }} />{entry.station.name}</span><span className="font-bold">{entry.pending} <span className="font-normal text-ink-faint">pending</span></span></div>
              <div className="h-1.5 overflow-hidden rounded-full bg-paper-sunken"><div className="h-full rounded-full" style={{ width: `${Math.min(100, entry.pending / Math.max(1, ...data.kds.byStation.map((station) => station.pending)) * 100)}%`, background: entry.station.color }} /></div>
              <p className="mt-1 text-xs text-ink-faint">{entry.hold} on hold · {entry.ready} ready{entry.pending > 0 ? ` · oldest ${entry.oldestMinutes}m` : ""}</p>
            </div>)}</div>
          </Card>

          <Card title="Service essentials" icon="check">
            <div className="space-y-3">
              <Essential label="Staff clocked in" value={String(metrics.staffClockedIn)} href={allowed("admin.timeclock") ? "/admin/timeclock" : undefined} />
              <Essential label="Water requests served today" value={String(metrics.waterRequestsServed ?? 0)} />
              <Essential label="Low-stock items" value={String(metrics.lowStock)} href={allowed("admin.inventory") ? "/admin/inventory" : undefined} />
              <Essential label="Unavailable dishes" value={String(state.menu.filter((item) => !item.isAvailable).length)} href={allowed("admin.menu") ? "/admin/menu" : undefined} />
            </div>
          </Card>

          {setup.length > 0 && <Card title="Restaurant setup" subtitle={`${setupDone} of ${setup.length} basics configured`} icon="settings">
            <p className="mb-4 text-xs leading-relaxed text-ink-faint">Configuration checks only. Test your tax settings, receipts and equipment before live service.</p>
            <div className="space-y-3">{setup.map((item) => <Link key={item.label} href={item.href} className="flex items-start gap-2.5 rounded-lg p-1 hover:bg-paper"><span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full ${item.done ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"}`}><Icon name={item.done ? "check" : "arrow-right"} className="size-3" /></span><span><span className="block text-xs font-bold">{item.label}</span><span className="mt-0.5 block text-xs text-ink-faint">{item.detail}</span></span></Link>)}</div>
            {!data.businessDay && allowed("reports.zreport") && <Button variant="primary" className="mt-4 w-full" disabled={Boolean(busy)} onClick={() => void action("open-day", "reports/day/open", { date: data.businessDate })}>{busy === "open-day" ? "Opening…" : "Open business day"}</Button>}
          </Card>}
        </div>
      </div>
      <p className="text-xs text-ink-faint">{pending ? "Refreshing service data…" : "Payments, ticket totals and stock come from this restaurant’s records."} {state.demoMode && "You are viewing sample restaurant data."}</p>
    </div>
  );
}

function Metric({ label, value, detail, icon }: { label: string; value: string; detail: string; icon: IconName }) {
  return <div className="card p-5 sm:p-6"><div className="mb-4 flex items-center justify-between gap-3"><p className="text-sm font-medium text-ink-soft">{label}</p><span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Icon name={icon} className="size-5" /></span></div><p className="tnum break-words text-3xl font-bold tracking-tight text-ink">{value}</p><p className="mt-2 text-xs leading-relaxed text-ink-faint">{detail}</p></div>;
}

function Attention({ label, count, detail, icon, href, tone }: { label: string; count: number; detail: string; icon: IconName; href?: string; tone: Tone }) {
  const content = <><div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-xs font-bold"><Icon name={icon} className="size-4 text-ink-faint" />{label}</span><Chip tone={count > 0 ? tone : "neutral"}>{count}</Chip></div><p className="mt-2 text-xs leading-relaxed text-ink-faint">{detail}</p></>;
  return href ? <Link href={href} className="rounded-2xl border border-rule bg-paper/40 p-4 transition-colors hover:border-brand-300 hover:bg-brand-50/60">{content}</Link> : <div className="rounded-2xl border border-rule bg-paper/40 p-4">{content}</div>;
}

function Essential({ label, value, href }: { label: string; value: string; href?: string }) {
  const content = <><span className="text-xs text-ink-soft">{label}</span><span className="flex items-center gap-2 text-sm font-bold">{value}{href && <Icon name="chevronRight" className="size-3 text-ink-faint" />}</span></>;
  return href ? <Link href={href} className="flex items-center justify-between rounded-lg p-1 hover:bg-paper">{content}</Link> : <div className="flex items-center justify-between p-1">{content}</div>;
}
