"use client";

/**
 * Screen 2 — POS Ordering Dashboard.
 *
 * Three columns, as a server actually works them: categories down the left, the
 * menu grid in the middle, the live ticket on the right. Nothing leaves the
 * right-hand column until "Send" is pressed, so a mistap can still be corrected
 * before the kitchen sees it.
 *
 * The ticket list is polled rather than pushed — there is no websocket layer in
 * this deployment — so a 3-second interval keeps the floor honest without
 * hammering SQLite.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api, errorMessage } from "@/lib/api";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { Button, Chip, Empty, Icon, Modal, TextInput, toast, Avatar } from "@/components/ui";
import { ModifierModal, defaultOptions, type ModifierSelection } from "@/components/ModifierModal";
import { formatMoney } from "@/domain/money";
import type { MenuItem, OrderSnapshot, TableSnapshot } from "@/types";
import type { ServiceStyle } from "@/domain/settings";
import { isActiveOrder, serviceStage, SERVICE_STAGES } from "@/domain/service";

export default function PosPage() {
  return <Suspense fallback={<div className="p-6 text-sm text-ink-soft">Loading terminal…</div>}><PosTerminal /></Suspense>;
}

function PosTerminal() {
  const { state, user, allowed, refresh } = useStore();
  const router = useRouter();
  const params = useSearchParams();

  const categories = state?.categories ?? [];
  const menu = state?.menu ?? [];
  const settings = state?.settings;

  const [categoryId, setCategoryId] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [ticketOpen, setTicketOpen] = useState(false);
  const [modifierItem, setModifierItem] = useState<MenuItem | null>(null);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [mobilePanel, setMobilePanel] = useState<"menu" | "ticket">("menu");
  const [actionPending, setActionPending] = useState(false);
  const actionLock = useRef(false);
  const [cancelTarget, setCancelTarget] = useState<OrderSnapshot | null>(null);
  const [cancelReason, setCancelReason] = useState("Opened by mistake");
  const [cancelPin, setCancelPin] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);

  const { data: orderData, error: ordersError, lastUpdated, reload: reloadOrders } = usePoll<{ orders: OrderSnapshot[] }>("orders", { interval: 3000 });
  const { data: floorData, error: floorError, reload: reloadFloor } = usePoll<{ tables: TableSnapshot[] }>("floor", { interval: 4000 });
  const [approvingId, setApprovingId] = useState<string | null>(null);

  useLiveEvents(
    (ev) => {
      if (ev.type === "order.updated" || ev.type === "kds.updated" || ev.type === "floor.updated") {
        void reloadOrders();
        void reloadFloor();
      }
    },
    { enabled: Boolean(state?.tenant) },
  );

  const orders = orderData?.orders ?? [];
  const tables = floorData?.tables ?? [];
  const pendingQrOrders = useMemo(
    () => orders.filter((order) => order.status !== "closed" && order.approvalStatus === "pending_staff"),
    [orders],
  );

  const approveQrOrder = useCallback(
    async (order: OrderSnapshot) => {
      setApprovingId(order.id);
      try {
        await api.post(`orders/${order.id}/approve`);
        toast(`${order.tableLabel || "Order"} #${order.checkNumber ?? ""} sent to kitchen ✓`, "ok");
        await reloadOrders();
      } catch (error) {
        toast(errorMessage(error), "late");
      } finally {
        setApprovingId(null);
      }
    },
    [reloadOrders],
  );

  // Follow the server's own tickets first; fall back to the most recent open one.
  const myOrders = useMemo(
    () => orders.filter(isActiveOrder),
    [orders],
  );
  const activeOrder = useMemo(
    () => activeOrderId ? myOrders.find((order) => order.id === activeOrderId) ?? null : myOrders.find((order) => order.serverId === user?.id) ?? myOrders[0] ?? null,
    [myOrders, activeOrderId, user],
  );

  const requestedOrder = params.get("order");
  const newTicketRequested = params.get("new") === "1";
  useEffect(() => {
    if (requestedOrder) { setActiveOrderId(requestedOrder); setMobilePanel("ticket"); }
  }, [requestedOrder]);
  useEffect(() => {
    if (newTicketRequested && allowed("pos.open")) {
      setTicketOpen(true);
      router.replace("/pos", { scroll: false });
    }
  }, [newTicketRequested, allowed, router]);

  async function ticketAction(path: string, message: string) {
    if (actionLock.current) return;
    actionLock.current = true;
    setActionPending(true);
    try { await api.post(path); toast(message, "ok"); await reloadOrders(); }
    catch (error) { toast(errorMessage(error), "late"); }
    finally { actionLock.current = false; setActionPending(false); }
  }

  const visibleItems = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return menu.filter((item) => {
      if (categoryId !== "all" && item.categoryId !== categoryId) return false;
      if (needle && !`${item.name} ${item.description}`.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [menu, categoryId, search]);

  // ------------------------------------------------------------------- actions
  const addLine = useCallback(
    async (item: MenuItem, selection?: ModifierSelection) => {
      if (!activeOrder) {
        setTicketOpen(true);
        toast("Start a ticket first", "warn");
        return;
      }
      try {
        await api.post(`orders/${activeOrder.id}/lines`, {
          menuItemId: item.id,
          quantity: selection?.quantity ?? 1,
          modifiers: selection?.optionIds ?? defaultOptions(item),
          note: selection?.note ?? "",
        });
        await reloadOrders();
      } catch (error) {
        toast(errorMessage(error), "late");
      }
    },
    [activeOrder, reloadOrders],
  );

  const onItemTap = useCallback(
    (item: MenuItem) => {
      if (!item.isAvailable) {
        toast(`${item.name} is 86'd`, "warn");
        return;
      }
      if (item.groups.length) {
        setEditingLineId(null);
        setModifierItem(item);
      } else {
        void addLine(item);
      }
    },
    [addLine],
  );

  const changeQuantity = useCallback(
    async (lineId: string, quantity: number) => {
      if (!activeOrder || quantity < 1) return;
      try {
        await api.patch(`orders/${activeOrder.id}/lines/${lineId}`, { quantity });
        await reloadOrders();
      } catch (error) {
        toast(errorMessage(error), "late");
      }
    },
    [activeOrder, reloadOrders],
  );

  const voidLine = useCallback(
    async (lineId: string, name: string) => {
      if (!activeOrder) return;
      const reason = window.prompt(`Why is “${name}” being voided?`, "Guest changed order");
      if (reason === null) return;
      const managerPin = settings?.managerPinForVoid && !allowed("admin.users")
        ? window.prompt("Manager PIN required to approve this void") ?? undefined
        : undefined;
      if (settings?.managerPinForVoid && !allowed("admin.users") && managerPin === undefined) return;
      try {
        await api.del(`orders/${activeOrder.id}/lines/${lineId}`, { reason: reason || "Voided", managerPin });
        toast(`Voided ${name}`, "ok");
        await reloadOrders();
      } catch (error) {
        toast(errorMessage(error), "late");
      }
    },
    [activeOrder, reloadOrders, settings?.managerPinForVoid, allowed],
  );

  async function cancelTicket() {
    if (!cancelTarget || actionLock.current) return;
    actionLock.current = true;
    setActionPending(true);
    setCancelError(null);
    try {
      await api.post(`orders/${cancelTarget.id}/cancel`, { reason: cancelReason, managerPin: cancelPin || undefined });
      setCancelTarget(null);
      setCancelPin("");
      setActiveOrderId(null);
      toast("Ticket cancelled. No payment recorded.", "ok");
      await reloadOrders();
      await reloadFloor();
      await refresh();
    } catch (caught) { setCancelError(errorMessage(caught)); }
    finally { actionLock.current = false; setActionPending(false); }
  }

  if (!state) return null;

  const vatRate = settings?.vatRate ?? 13;
  const serviceRate = settings?.serviceChargeRate ?? 0;

  return (
    <div className="relative flex h-[calc(100dvh-124px)] min-h-[560px] pt-14 md:pt-0">
      <div className="absolute inset-x-0 top-0 flex h-14 items-center gap-2 border-b border-rule bg-paper-raised px-3 md:hidden">
        <button type="button" aria-pressed={mobilePanel === "menu"} onClick={() => setMobilePanel("menu")} className={`btn flex-1 ${mobilePanel === "menu" ? "btn-primary" : "btn-ghost"}`}>Menu</button>
        <button type="button" aria-pressed={mobilePanel === "ticket"} onClick={() => setMobilePanel("ticket")} className={`btn flex-1 ${mobilePanel === "ticket" ? "btn-primary" : "btn-ghost"}`}>Ticket {activeOrder ? `· ${activeOrder.itemCount} items` : ""}</button>
      </div>
      {/* ------------------------------------------------------- col 1: categories */}
      <aside className="hidden w-[116px] shrink-0 flex-col border-r border-rule bg-paper-raised md:flex">
        <div className="scroll-y flex-1 py-2">
          <CategoryButton
            active={categoryId === "all"}
            label="All"
            icon="🍽"
            count={menu.length}
            onClick={() => setCategoryId("all")}
          />
          {categories.map((category) => (
            <CategoryButton
              key={category.id}
              active={categoryId === category.id}
              label={category.name}
              icon={category.icon || "•"}
              count={menu.filter((item) => item.categoryId === category.id).length}
              onClick={() => setCategoryId(category.id)}
            />
          ))}
        </div>
      </aside>

      {/* --------------------------------------------------------- col 2: menu grid */}
      <section className={`${mobilePanel === "menu" ? "flex" : "hidden"} min-w-0 flex-1 flex-col md:flex`}>
        {(ordersError || floorError) && <div role="alert" className="border-b border-amber-200 bg-warn-soft p-3 text-xs"><strong>Updates interrupted.</strong> {ordersError || floorError} {lastUpdated && "Showing saved ticket data."}<button type="button" onClick={() => { void reloadOrders(); void reloadFloor(); }} className="ml-2 font-bold underline">Retry</button></div>}
        {activeOrder?.sentAt && <p className="border-b border-brand-200 bg-brand-50 px-3 py-2 text-xs text-brand-800">This ticket is in the kitchen. New items route there immediately; held courses wait for Fire.</p>}
        <div className="flex items-center gap-2 border-b border-rule bg-paper-raised px-3 py-2">
          <div className="relative min-w-0 flex-1">
            <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
            <input
              className="field !pl-8"
              placeholder="Search the menu…"
              aria-label="Search the menu"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <Button variant="primary" disabled={!allowed("pos.open")} onClick={() => setTicketOpen(true)}>
            <Icon name="plus" className="size-4" />
            New ticket
          </Button>
        </div>

        {myOrders.length > 0 && <div className="no-scrollbar flex shrink-0 gap-2 overflow-x-auto border-b border-rule bg-paper-raised px-3 py-2" aria-label="Active tickets">
          {myOrders.map((order) => <button type="button" key={order.id} aria-pressed={activeOrder?.id === order.id} onClick={() => setActiveOrderId(order.id)} className={`min-w-[128px] shrink-0 rounded-xl border px-3 py-2 text-left ${activeOrder?.id === order.id ? "border-brand-500 bg-brand-50" : "border-rule hover:border-brand-300"}`}><span className="block text-xs font-extrabold">{order.tableLabel || order.guestName || "Walk-in"} <span className="font-normal text-ink-faint">#{order.checkNumber}</span></span><span className="mt-1 block text-caption text-ink-soft">{SERVICE_STAGES[serviceStage(order)]} · {formatMoney(order.total)}</span></button>)}
        </div>}

        {/* Horizontal category rail for narrow screens where the sidebar is hidden. */}
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-b border-rule bg-paper-raised px-3 py-2 md:hidden">
          <RailChip active={categoryId === "all"} onClick={() => setCategoryId("all")}>
            All
          </RailChip>
          {categories.map((category) => (
            <RailChip key={category.id} active={categoryId === category.id} onClick={() => setCategoryId(category.id)}>
              {category.icon} {category.name}
            </RailChip>
          ))}
        </div>

        {/* Staff QR Approval Queue */}
        {pendingQrOrders.length > 0 && (
          <div className="border-b border-ember-200 bg-ember-50/80 px-3 py-2">
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-xs font-black uppercase tracking-wider text-ember-700">
                New QR orders awaiting kitchen approval ({pendingQrOrders.length})
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {pendingQrOrders.map((qrOrder) => (
                <div
                  key={qrOrder.id}
                  className="flex items-center gap-2 rounded-xl border border-ember-300 bg-paper-raised px-2.5 py-1.5 shadow-xs"
                >
                  <button
                    type="button"
                    onClick={() => setActiveOrderId(qrOrder.id)}
                    className="text-left"
                  >
                    <p className="text-xs font-black text-ink">
                      {qrOrder.tableLabel || "Table"} · #{qrOrder.checkNumber ?? "—"}
                    </p>
                    <p className="max-w-[180px] truncate text-caption text-ink-soft">
                      {qrOrder.activeItems.map((i) => `${i.quantity}× ${i.name}`).join(", ")}
                    </p>
                  </button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={Boolean(approvingId) || !allowed("pos.send")}
                    onClick={() => void approveQrOrder(qrOrder)}
                  >
                    Send to kitchen →
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="scroll-y flex-1 p-4">
          {visibleItems.length === 0 ? (
            <Empty title="No items match that search" hint="Try a different term, or clear the category filter." />
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,168px),1fr))] gap-3">
              {visibleItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onItemTap(item)}
                  disabled={!item.isAvailable || !allowed("pos.open")}
                  className="card relative flex min-h-[152px] flex-col gap-3 p-4 text-left transition-all hover:-translate-y-px hover:border-brand-300 hover:shadow-md disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:translate-y-0 disabled:hover:shadow-none"
                >
                  <span className="flex items-start justify-between gap-1">
                    <span className="text-2xl leading-none">{item.emoji || "🍽"}</span>
                    {item.groups.length > 0 && (
                      <Icon name="edit" className="size-3.5 shrink-0 text-ink-faint" title="Has modifiers" />
                    )}
                  </span>
                  <span className="line-clamp-2 text-sm font-bold leading-tight text-ink">{item.name}</span>
                  <span className="tnum mt-auto text-sm font-extrabold text-brand-600">{formatMoney(item.price)}</span>
                  {!item.isAvailable && (
                    <span className="absolute right-1.5 top-1.5 rounded bg-late px-1.5 py-0.5 text-caption font-black uppercase tracking-wide text-white">
                      86'd
                    </span>
                  )}
                  {item.isFeatured && item.isAvailable && (
                    <span className="absolute -left-px top-6 rounded-r bg-ember-500 px-1.5 py-0.5 text-caption font-black uppercase text-white">
                      ★
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* -------------------------------------------------------- col 3: the ticket */}
      <aside className={`${mobilePanel === "ticket" ? "flex" : "hidden"} w-full shrink-0 flex-col border-l border-rule bg-paper-raised md:flex md:w-[340px] xl:w-[380px]`}>
        {!activeOrder ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <Icon name="pos" className="size-9 text-ink-faint/40" />
            <p className="text-sm font-bold text-ink-soft">{activeOrderId ? "This ticket is no longer active" : "No open ticket"}</p>
            <p className="text-xs text-ink-faint">Choose an active ticket or start a new one to begin ringing.</p>
            {activeOrderId && <Button onClick={() => setActiveOrderId(null)}>Choose an active ticket</Button>}
            <Button variant="primary" onClick={() => setTicketOpen(true)}>
              <Icon name="plus" className="size-4" />
              New ticket
            </Button>
            {myOrders.length === 0 && (
              <p className="mt-2 text-xs text-ink-faint">{myOrders.length} other tickets are open on this terminal.</p>
            )}
          </div>
        ) : (
          <>
            {/* Ticket header + switcher */}
            <div className="border-b border-rule px-3 py-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-extrabold text-ink">
                    {activeOrder.tableLabel || activeOrder.guestName || "Ticket"}
                    <span className="tnum ml-1.5 font-semibold text-ink-faint">#{activeOrder.checkNumber ?? "—"}</span>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-faint">
                    <Chip tone={activeOrder.status === "sent" ? "info" : "neutral"}>{activeOrder.status}</Chip>
                    <span>{activeOrder.guests} guest{activeOrder.guests === 1 ? "" : "s"}</span>
                    <span>· {activeOrder.channel.replace("_", " ")}</span>
                    {activeOrder.serverName && <span>· {activeOrder.serverName}</span>}
                  </p>
                </div>
                {myOrders.length > 1 && (
                  <select
                    className="field !w-auto !py-1 !text-xs"
                    value={activeOrder.id}
                    onChange={(event) => setActiveOrderId(event.target.value)}
                    aria-label="Switch ticket"
                  >
                    {myOrders.map((order) => (
                      <option key={order.id} value={order.id}>
                        #{order.checkNumber ?? "—"} {order.tableLabel || order.guestName}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {/* Lines */}
            <div className="scroll-y flex-1 px-2 py-2">
              {activeOrder.items.length === 0 ? (
                <p className="px-3 py-8 text-center text-xs text-ink-faint">
                  Tap the menu to add items.
                  <br />
                  Nothing is sent until you press Send.
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {activeOrder.items.map((line) => (
                    <li
                      key={line.id}
                      className={`rounded-lg border px-2 py-1.5 ${
                        line.isVoid ? "border-rule bg-paper-sunken opacity-60" : "border-rule bg-paper"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Decrease ${line.name}`}
                            disabled={line.isVoid || line.quantity <= 1 || Boolean(line.sentAt) || !allowed("pos.open")}
                            onClick={() => void changeQuantity(line.id, line.quantity - 1)}
                            className="rounded p-0.5 text-ink-faint hover:bg-rule hover:text-ink disabled:opacity-30"
                          >
                            <Icon name="minus" className="size-3.5" />
                          </button>
                          <span className="tnum w-5 text-center text-sm font-extrabold text-ink">{line.quantity}</span>
                          <button
                            type="button"
                            aria-label={`Increase ${line.name}`}
                            disabled={line.isVoid || Boolean(line.sentAt) || !allowed("pos.open")}
                            onClick={() => void changeQuantity(line.id, line.quantity + 1)}
                            className="rounded p-0.5 text-ink-faint hover:bg-rule hover:text-ink disabled:opacity-30"
                          >
                            <Icon name="plus" className="size-3.5" />
                          </button>
                        </div>

                        <div className="min-w-0 flex-1">
                          <p className={`truncate text-sm font-bold text-ink ${line.isVoid ? "line-through" : ""}`}>
                            {line.name}
                          </p>
                          {line.modifiers.length > 0 && (
                            <p className="truncate text-xs text-ink-faint">
                              {line.modifiers.map((modifier) => modifier.name).join(", ")}
                            </p>
                          )}
                          {line.note && <p className="truncate text-xs font-semibold text-ember-600">“{line.note}”</p>}
                          <div className="mt-0.5 flex items-center gap-1.5">
                            {line.seat > 0 && <Chip tone="neutral">seat {line.seat}</Chip>}
                            {line.servedAt ? <Chip tone="neutral">Served</Chip> : line.pickedUpAt ? <Chip tone="info">Collected · being served</Chip> : line.sentAt ? (
                              <Chip tone={line.kdsStatus === "READY" ? "ok" : line.kdsStatus === "HOLD" ? "warn" : "info"}>
                                {line.kdsStatus === "READY" ? "Ready at pass" : line.kdsStatus.toLowerCase()}
                              </Chip>
                            ) : (
                              <Chip tone="neutral">not sent</Chip>
                            )}
                            {line.isVoid && <Chip tone="late">void · {line.voidReason ?? ""}</Chip>}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="tnum text-sm font-extrabold text-ink">{formatMoney(line.lineTotal)}</span>
                          {!line.isVoid && (
                            <div className="flex gap-0.5">
                              {line.modifiers.length > 0 && !line.sentAt && (
                                <button
                                  type="button"
                                  aria-label={`Edit ${line.name}`}
                                  onClick={() => {
                                    const item = menu.find((entry) => entry.id === line.menuItemId);
                                    if (!item) return;
                                    setEditingLineId(line.id);
                                    setModifierItem(item);
                                  }}
                                  className="rounded p-0.5 text-ink-faint hover:text-brand-600"
                                >
                                  <Icon name="edit" className="size-3.5" />
                                </button>
                              )}
                              {(allowed("pos.void") || settings?.managerPinForVoid) && (
                                <button
                                  type="button"
                                  aria-label={`Void ${line.name}`}
                                  onClick={() => void voidLine(line.id, line.name)}
                                  className="rounded p-0.5 text-ink-faint hover:text-late"
                                >
                                  <Icon name="trash" className="size-3.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Totals + actions */}
            <div className="border-t border-rule px-3 py-2.5">
              <dl className="tnum mb-2 flex flex-col gap-0.5 text-xs">
                <Row label={`Subtotal (${activeOrder.itemCount} item${activeOrder.itemCount === 1 ? "" : "s"})`} value={formatMoney(activeOrder.subtotal)} />
                {activeOrder.discount > 0 && (
                  <Row label="Discount" value={`− ${formatMoney(activeOrder.discount)}`} tone="var(--color-late)" />
                )}
                {vatRate > 0 && <Row label={`VAT ${vatRate}%`} value={formatMoney(activeOrder.vat)} />}
                {serviceRate > 0 && activeOrder.serviceCharge > 0 && (
                  <Row label={`Service ${serviceRate}%`} value={formatMoney(activeOrder.serviceCharge)} />
                )}
                <div className="mt-1 flex items-baseline justify-between border-t border-rule pt-1.5">
                  <dt className="text-sm font-extrabold text-ink">Total</dt>
                  <dd className="text-lg font-extrabold leading-none text-ink">{formatMoney(activeOrder.total)}</dd>
                </div>
              </dl>

              <div className="grid grid-cols-2 gap-1.5">
                <Button variant="soft" disabled={actionPending || !activeOrder.hasHold || !allowed("pos.fire")} onClick={() => void ticketAction(`orders/${activeOrder.id}/fire`, "Held courses fired")}>
                  <Icon name="fire" className="size-4" />
                  Fire
                </Button>
                <Button variant="primary" disabled={actionPending || activeOrder.activeItems.length === 0 || !allowed("pos.send") || (activeOrder.approvalStatus === "approved" && !activeOrder.activeItems.some((line) => !line.sentAt))} onClick={() => void ticketAction(`orders/${activeOrder.id}/${activeOrder.approvalStatus === "pending_staff" ? "approve" : "send"}`, "Sent to the kitchen")}>
                  {actionPending ? "Saving…" : activeOrder.approvalStatus === "pending_staff" ? "Approve & send" : "Send to kitchen"}
                </Button>
                <Button
                  variant="ghost"
                  className="col-span-2"
                  disabled={actionPending || !allowed("pos.checkout") || activeOrder.activeItems.length === 0 || activeOrder.approvalStatus === "pending_staff"}
                  onClick={() => router.push(`/checkout/${activeOrder.id}`)}
                >
                  <Icon name="cash" className="size-4" />
                  Payment & checkout
                </Button>
                {allowed("pos.serve") && activeOrder.activeItems.some((line) => line.kdsStatus === "READY" && !line.servedAt) && <Link href="/service" className="btn btn-primary col-span-2"><Icon name="expo" className="size-4" />Collect / serve ready food</Link>}
                {allowed("pos.open") && <Button variant="ghost" className="col-span-2 !text-late" disabled={actionPending} onClick={() => { setCancelTarget(activeOrder); setCancelReason("Opened by mistake"); setCancelPin(""); setCancelError(null); }}><Icon name="trash" className="size-4" />Cancel ticket</Button>}
              </div>

              {activeOrder.status === "sent" && !activeOrder.allReady && (
                <p className="mt-2 text-center text-xs font-semibold text-warn">
                  {activeOrder.activeItems.filter((line) => line.kdsStatus !== "READY").length} item(s) still in the kitchen
                </p>
              )}
            </div>
          </>
        )}
      </aside>

      <Modal open={Boolean(cancelTarget)} onClose={() => { if (!actionPending) { setCancelTarget(null); setCancelPin(""); } }} title={`Cancel ticket #${cancelTarget?.checkNumber ?? ""}`} subtitle={cancelTarget?.tableLabel || cancelTarget?.guestName || "Unpaid ticket"} width="max-w-md">
        <p className="mb-4 text-sm leading-relaxed text-ink-soft">This removes the ticket from active orders and keeps a cancellation record. No payment is created. {cancelTarget?.sentAt ? "The kitchen will stop seeing its dishes. Check with the kitchen; reset the table after checking it." : "Its table will become available again."}</p>
        <label className="mb-4 block"><span className="label">Reason</span><textarea className="field min-h-24" value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} maxLength={280} disabled={actionPending} /></label>
        {cancelTarget?.sentAt && !allowed("admin.users") && <label className="mb-4 block"><span className="label">Manager approval PIN</span><input className="field" type="password" inputMode="numeric" value={cancelPin} maxLength={6} onChange={(event) => setCancelPin(event.target.value)} autoComplete="off" disabled={actionPending} /><span className="mt-1 block text-xs text-ink-faint">Required when the ticket has already reached the kitchen, according to the manager-approval settings.</span></label>}
        {cancelError && <p role="alert" className="mb-4 text-sm font-semibold text-late">{cancelError}</p>}
        <div className="flex gap-2"><Button className="flex-1" disabled={actionPending} onClick={() => { setCancelTarget(null); setCancelPin(""); }}>Keep ticket</Button><Button variant="danger" className="flex-1" disabled={actionPending || cancelReason.trim().length < 3} onClick={() => void cancelTicket()}>{actionPending ? "Cancelling…" : "Confirm cancellation"}</Button></div>
      </Modal>

      {/* ---------------------------------------------------------- modifier modal */}
      <ModifierModal
        item={modifierItem}
        open={Boolean(modifierItem)}
        initial={
          editingLineId
            ? (() => {
                const line = activeOrder?.items.find((entry) => entry.id === editingLineId);
                if (!line) return undefined;
                return {
                  optionIds: line.modifiers.map((modifier) => modifier.modifierId).filter(Boolean) as string[],
                  quantity: line.quantity,
                  note: line.note,
                };
              })()
            : undefined
        }
        confirmLabel={editingLineId ? "Save changes" : "Add to ticket"}
        onClose={() => {
          setModifierItem(null);
          setEditingLineId(null);
        }}
        onConfirm={async (selection) => {
          const item = modifierItem;
          setModifierItem(null);
          if (!item) return;
          if (editingLineId && activeOrder) {
            try {
              await api.patch(`orders/${activeOrder.id}/lines/${editingLineId}`, {
                quantity: selection.quantity,
                note: selection.note,
                modifiers: selection.optionIds,
              });
              toast("Line updated", "ok");
              await reloadOrders();
            } catch (error) {
              toast(errorMessage(error), "late");
            }
            setEditingLineId(null);
          } else {
            await addLine(item, selection);
          }
        }}
      />

      {/* ------------------------------------------------------- new ticket modal */}
      <NewTicketModal
        open={ticketOpen}
        tables={tables}
        operatingMode={settings?.operatingMode ?? "full_service"}
        onClose={() => setTicketOpen(false)}
        onCreated={(orderId) => {
          setActiveOrderId(orderId);
          setMobilePanel("menu");
          setTicketOpen(false);
          void reloadOrders();
          void reloadFloor();
        }}
      />
    </div>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-ink-faint">{label}</dt>
      <dd className="font-semibold" style={{ color: tone ?? "var(--color-ink-soft)" }}>
        {value}
      </dd>
    </div>
  );
}

function CategoryButton({
  active,
  label,
  icon,
  count,
  onClick,
}: {
  active: boolean;
  label: string;
  icon: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full flex-col items-center gap-0.5 px-1 py-2.5 text-center transition-colors ${
        active ? "bg-brand-500 text-white" : "text-ink-soft hover:bg-paper-sunken"
      }`}
    >
      <span className="text-lg leading-none">{icon}</span>
      <span className="line-clamp-2 text-xs font-bold leading-tight">{label}</span>
      <span className={`tnum text-caption ${active ? "text-white/70" : "text-ink-faint"}`}>{count}</span>
    </button>
  );
}

function RailChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold transition-colors ${
        active ? "bg-brand-500 text-white" : "bg-paper-sunken text-ink-soft"
      }`}
    >
      {children}
    </button>
  );
}

/** Open a ticket on an available table, or as a takeout/QR order. */
function NewTicketModal({
  open,
  tables,
  operatingMode,
  onClose,
  onCreated,
}: {
  open: boolean;
  tables: TableSnapshot[];
  operatingMode: ServiceStyle;
  onClose: () => void;
  onCreated: (orderId: string) => void;
}) {
  const { user } = useStore();
  const [channel, setChannel] = useState<"dine_in" | "takeout" | "delivery">("dine_in");
  const [guests, setGuests] = useState("2");
  const [guestName, setGuestName] = useState("");
  const [busy, setBusy] = useState(false);
  const createLock = useRef(false);

  const available = tables.filter((table) => (table.status === "available" || table.status === "seated") && !table.orderId);

  useEffect(() => {
    if (open) setChannel(operatingMode === "quick_service" ? "takeout" : "dine_in");
  }, [open, operatingMode]);

  async function create(tableId?: string) {
    if (createLock.current) return;
    const partySize = Number(guests);
    if (!Number.isInteger(partySize) || partySize < 1) { toast("Enter a whole number of guests", "warn"); return; }
    createLock.current = true;
    setBusy(true);
    try {
      const order = await api.post<OrderSnapshot>("orders", {
        tableId: tableId ?? null,
        guests: partySize,
        channel,
        serverId: user?.id ?? null,
        guestName: guestName.trim() || (tableId ? "" : channel === "delivery" ? "Delivery" : "Takeout"),
      });
      toast(`Ticket #${order.checkNumber} opened`, "ok");
      onCreated(order.id);
      setGuestName("");
    } catch (error) {
      toast(errorMessage(error), "late");
    } finally {
      createLock.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Start a new ticket"
      subtitle="Dine-in, takeaway and manually received delivery orders"
      width="max-w-2xl"
    >
      <div className="mb-3 flex gap-1.5">
        {(["dine_in", "takeout", "delivery"] as const).map((option) => (
          <button
            key={option}
            type="button"
            disabled={busy}
            onClick={() => setChannel(option)}
            className={`btn ${channel === option ? "btn-primary" : "btn-ghost"}`}
          >
            {option === "dine_in" ? "Dine-in" : option === "takeout" ? "Takeaway" : "Delivery"}
          </button>
        ))}
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2">
        <label className="block">
          <span className="label">Guests</span>
          <TextInput value={guests} onChange={setGuests} type="number" min={1} />
        </label>
        <label className="block">
          <span className="label">Guest name (optional)</span>
          <TextInput value={guestName} onChange={setGuestName} placeholder="e.g. Sharma party" />
        </label>
      </div>

      {channel !== "dine_in" ? (
        <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void create()}>
          {busy ? "Opening…" : channel === "delivery" ? "Open delivery ticket" : "Open takeaway ticket"}
        </Button>
      ) : (
        <>
          <p className="label">Tables without an active ticket ({available.length})</p>
          {available.length === 0 ? (
            <Empty title="Every table is occupied" hint="Seat a party from the floor plan, or open a takeout ticket." icon="floor" />
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-1.5">
              {available.map((table) => (
                <button
                  key={table.id}
                  type="button"
                  disabled={busy || Number(guests) > table.capacity}
                  title={Number(guests) > table.capacity ? `This table seats ${table.capacity}; choose a larger table` : `Seat guests at ${table.label}`}
                  onClick={() => void create(table.id)}
                  className="card flex flex-col items-center gap-0.5 p-3 transition-all hover:-translate-y-px hover:border-brand-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className="text-sm font-extrabold text-ink">{table.label}</span>
                  <span className="text-xs text-ink-faint">
                    seats {table.capacity} · {table.sectionName}
                    {table.status === "seated" ? " · seated" : ""}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <p className="mt-3 text-center text-xs text-ink-faint">
        Prefer to seat from the room?{" "}
        <Link href="/floor" className="font-bold text-brand-600 underline">
          Open the floor plan
        </Link>
      </p>
      {user && (
        <p className="mt-2 flex items-center justify-center gap-1.5 text-xs text-ink-faint">
          <Avatar name={user.name} initials={user.initials} color={user.color} size={18} />
          Tickets open under {user.name}
        </p>
      )}
    </Modal>
  );
}
