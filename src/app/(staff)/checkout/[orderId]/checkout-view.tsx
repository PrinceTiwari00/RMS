"use client";

/**
 * Screen 5 — Payment & Checkout.
 *
 * The till has to answer three questions at a glance: what is owed, what has
 * been taken, and what goes back to the guest. Everything else on this screen
 * supports those three numbers, so the tender stack is the primary surface and
 * the line list is context beside it.
 *
 * Payment is a list of tenders, not a special mode — a guest paying half card,
 * half eSewa is just two entries. Tips attach to a tender, which is what makes
 * card tip-adjust and the nightly payout possible. Cash may over-tender (that
 * is change); a card or wallet may not.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api";
import { usePoll, useStore } from "@/lib/store";
import { Button, Card, Chip, Empty, Icon, Modal, TextInput, toast } from "@/components/ui";
import { PrintReceiptButton, ReceiptTicket, type ReceiptData } from "@/components/ReceiptTicket";
import { formatMoney, toPaisa, toRupees } from "@/domain/money";
import { summarizeTenders, TENDER_METHODS, type TenderMethod } from "@/domain/checkout";
import type { OrderSnapshot, OrderLine, Settings } from "@/types";

interface OrderResponse {
  order: OrderSnapshot;
  cashSuggestions: { label: string; amount: number }[];
  tipSuggestions: { percent: number; amount: number }[];
  tenders: { id: TenderMethod; label: string; icon: string }[];
}


interface Exposure {
  held: number;
  limit: number;
  available: number;
}

interface CloseResult {
  orderId: string;
  checkNumber: number | null;
  tableLabel: string;
  subtotal: number;
  discount: number;
  vat: number;
  serviceCharge: number;
  tip: number;
  total: number;
  grandTotal: number;
  changeDue: number;
  tenders: { id: string; method: string; amount: number; tip: number; label: string }[];
  stockMovements: number;
  closedAt: string;
  receipt: { label: string; value: string; emphasis?: boolean }[];
}

/** A tender being composed, before it is committed to the server. */
interface DraftTender {
  key: number;
  method: TenderMethod;
  /** rupees as typed, so the field stays editable mid-keystroke */
  amount: string;
  tip: string;
  label: string;
  authCode: string;
  last4: string;
}

let draftSequence = 0;

/** Human label for a tender method as it should read on a receipt. */
function tenderMethodLabel(id: string): string {
  return TENDER_METHODS.find((entry) => entry.id === id)?.label ?? id;
}

export function CheckoutView({ orderId }: { orderId: string }) {
  const { allowed, state } = useStore();
  const router = useRouter();
  const canPay = allowed("pos.checkout");

  const { data, error: loadError, reload } = usePoll<OrderResponse>(`orders/${orderId}`, { interval: 4000 });
  const [drafts, setDrafts] = useState<DraftTender[]>([]);
  const [exposure, setExposure] = useState<Exposure | null>(null);
  const [qr, setQr] = useState<{ payload: string; dataUrl: string; due: number } | null>(null);
  const [closed, setClosed] = useState<CloseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const closeLock = useRef(false);
  const paymentRequest = useRef<{ fingerprint: string; id: string } | null>(null);

  const order = data?.order;

  // The till's store-and-forward headroom, so an offline card auth can be warned about.
  useEffect(() => {
    if (!canPay) return;
    void api
      .get<Exposure>("payments/exposure")
      .then(setExposure)
      .catch(() => setExposure(null));
  }, [canPay]);

  const due = order?.status === "closed" ? 0 : Math.max(0,(order?.total ?? 0)-(order?.tenders.filter(payment=>payment.status==="captured").reduce((sum,payment)=>sum+payment.amount,0)??0));

  /** Drafts converted to the paisa-denominated tenders the API expects. */
  const tenders = useMemo(
    () =>
      drafts
        .map((draft) => ({
          method: draft.method,
          amount: toPaisa(Number(draft.amount) || 0),
          tip: toPaisa(Number(draft.tip) || 0),
          label: draft.label.trim(),
          authCode: draft.authCode.trim() || undefined,
          last4: draft.last4.trim() || undefined,
        }))
        .filter((tender) => tender.amount > 0 || tender.method === "comp"),
    [drafts],
  );

  const summary = useMemo(() => summarizeTenders(due, tenders), [due, tenders]);
  const remaining = Math.max(0, summary.remaining);

  const addDraft = useCallback(
    (method: TenderMethod) => {
      setDrafts((current) => [
        ...current,
        {
          key: ++draftSequence,
          method,
          // Pre-fill whatever is still outstanding — the common case is one tender.
          amount: method === "comp" ? "0" : toRupees(remaining).toFixed(2),
          tip: "0",
          label: "",
          authCode: "",
          last4: "",
        },
      ]);
    },
    [remaining],
  );

  const patchDraft = useCallback((key: number, patch: Partial<DraftTender>) => {
    setDrafts((current) => current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  }, []);

  const removeDraft = useCallback((key: number) => {
    setDrafts((current) => current.filter((draft) => draft.key !== key));
  }, []);

  /**
   * The bill the guest can read before paying. Same layout as the receipt, so a
   * server can hand over a printed bill and then a printed receipt that match.
   */
  const bill = useMemo<ReceiptData | null>(() => {
    if (!order || !state) return null;
    const items = order.activeItems.map((line) => ({
      name: line.name,
      qty: line.quantity,
      detail: [...line.modifiers.map((modifier) => modifier.name), line.note ? `“${line.note}”` : ""]
        .filter(Boolean)
        .join(" · ") || undefined,
      amount: formatMoney(line.lineTotal),
    }));
    const captured = order.tenders.filter((payment) => payment.status === "captured" && payment.paymentCategory);
    const paid = captured.reduce((sum, payment) => sum + payment.amount, 0);

    return {
      restaurantName: state.restaurant.name || state.settings.restaurantName || "Restaurant",
      tagline: state.restaurant.tagline,
      legalName: state.settings.legalTaxEntity,
      address: state.restaurant.address || state.settings.address,
      phone: state.restaurant.phone || state.settings.phone,
      website: state.settings.website,
      panVat: state.restaurant.panVat || state.settings.panVat,
      logoDataUrl: state.settings.logoDataUrl || null,
      footer: state.settings.receiptFooter,
      stamp: "Bill",
      meta: [
        { label: "Check", value: `#${order.checkNumber ?? "—"}` },
        { label: "Table", value: order.tableLabel || "Takeaway" },
        ...(order.guests > 0 ? [{ label: "Guests", value: String(order.guests) }] : []),
        { label: "Opened", value: order.createdAt.slice(0, 16).replace("T", " ") },
        ...(order.serverName ? [{ label: "Server", value: order.serverName }] : []),
      ],
      items,
      totals: [
        { label: "Subtotal", value: formatMoney(order.subtotal) },
        ...(order.discount > 0 ? [{ label: "Discount", value: `− ${formatMoney(order.discount)}`, tone: "late" as const }] : []),
        ...(order.vat !== 0 ? [{ label: "VAT", value: formatMoney(order.vat) }] : []),
        ...(order.serviceCharge > 0 ? [{ label: "Service charge", value: formatMoney(order.serviceCharge) }] : []),
        { label: "TOTAL", value: formatMoney(order.total), strong: true },
        ...(order.tip > 0 ? [{ label: "Tip", value: formatMoney(order.tip) }] : []),
        ...(paid > 0 ? [{ label: "Paid", value: formatMoney(paid), tone: "ok" as const }] : []),
        ...(due > 0 ? [{ label: "Balance due", value: formatMoney(due), strong: true, tone: "late" as const }] : []),
      ],
      payments: captured.map((payment) => ({
        label: payment.paymentCategory === "cash" ? "Cash" : "Bank / Online",
        value: formatMoney(payment.amount + payment.tip),
      })),
      note: "This is a bill, not a receipt. Please settle at the counter.",
    };
  }, [order, state, due]);

  const loadQr = useCallback(async () => {
    try {
      setQr(await api.get<{ payload: string; dataUrl: string; due: number }>(`orders/${orderId}/payment-qr`));
    } catch (error) {
      toast(errorMessage(error), "late");
    }
  }, [orderId]);

  const close = useCallback(
    async (force: boolean) => {
      if (!order || closeLock.current) return;
      const note = force ? window.prompt("Why are you closing before the kitchen is ready?")?.trim() : "";
      if (force && !note) return;
      const managerPin = tenders.some((tender) => tender.method === "comp") && !allowed("admin.users") ? window.prompt("Manager PIN to approve the complimentary tender") ?? undefined : undefined;
      closeLock.current = true;
      setBusy(true);
      try {
        const fingerprint = JSON.stringify({tenders,force,note,managerPin});
        if (paymentRequest.current?.fingerprint !== fingerprint) paymentRequest.current = { fingerprint, id: crypto.randomUUID() };
        const result = await api.post<CloseResult>(`orders/${orderId}/close`, { tenders, force, note, managerPin, requestId: paymentRequest.current.id });
        setClosed(result);
        toast(`Check closed · change ${formatMoney(result.changeDue)}`, "ok");
      } catch (error) {
        toast(errorMessage(error), "late");
      } finally {
        closeLock.current = false;
        setBusy(false);
      }
    },
    [order, orderId, tenders, allowed],
  );

  if (closed) {
    return (
      <Receipt
        result={closed}
        order={data?.order ?? null}
        settings={state?.settings ?? null}
        restaurant={state?.restaurant ?? null}
        cashier={state?.user.name ?? ""}
        onDone={() => router.push("/pos")}
        onFloor={() => router.push("/floor")}
      />
    );
  }

  if (!data || !order) {
    return (
      <div className="p-6">
        <Empty title={loadError ? "Unable to load this check" : "Loading the check…"} hint={loadError ?? undefined} icon="cash" />
        {loadError && <Button onClick={() => void reload()}>Try again</Button>}
      </div>
    );
  }

  const needsForce = order.sentAt !== null && !order.allReady;
  const shortTender = summary.remaining > 0;
  const overNonCash = tenders.filter((tender) => tender.method !== "cash").reduce((sum, tender) => sum + tender.amount, 0) > due;

  return (
    <div className="grid grid-cols-1 gap-4 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_minmax(360px,420px)] xl:grid-cols-[minmax(0,1fr)_440px]">
      {/* ------------------------------------------------------------- check side */}
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={() => router.push("/pos")}>
            <Icon name="chevronLeft" className="size-4" />
            Back to POS
          </Button>
          <h1 className="text-[17px] font-extrabold text-ink">
            {order.tableLabel ? `Table ${order.tableLabel}` : order.guestName || "Ticket"}
          </h1>
          <Chip tone="neutral">Check #{order.checkNumber ?? "—"}</Chip>
          <Chip tone={order.status === "closed" ? "ok" : order.allReady ? "info" : "warn"}>
            {order.status === "sent" ? (order.allReady ? "All ready" : "In the kitchen") : order.status}
          </Chip>
          {order.guests > 0 && <Chip tone="neutral">{order.guests} guests</Chip>}
          {bill && order.status !== "closed" && (
            <div className="ml-auto flex items-center gap-1.5">
              <PrintReceiptButton data={bill} label="Print bill" size="sm" variant="ghost" />
              <PrintReceiptButton data={bill} label="58 mm" size="sm" variant="ghost" paperWidth={58} />
            </div>
          )}
        </div>

        {needsForce && (
          <div className="flex items-start gap-2 rounded-xl border border-late/35 bg-late-soft px-3 py-2.5 text-xs text-late">
            <Icon name="alert" className="mt-0.5 size-4 shrink-0" />
            <span>
              <strong>Not every item is ready.</strong> Closing now needs a manager override, and the kitchen will keep
              cooking anything still on the rail.
            </span>
          </div>
        )}

        <Card title="Items on this check" icon="menu" className="flex-1">
          <div className="divide-y divide-rule">
            {order.activeItems.length === 0 && <Empty title="No items on this ticket" icon="menu" />}
            {order.activeItems.map((line) => (
              <LineRow key={line.id} line={line} />
            ))}
          </div>

          {order.discounts.length > 0 && (
            <div className="mt-3 border-t border-rule pt-2">
              {order.discounts.map((discount) => (
                <p key={discount.id} className="flex justify-between text-xs text-ink-soft">
                  <span>
                    Discount · {discount.reason} · {discount.approvedBy}
                  </span>
                  <span className="tnum font-bold text-late">− {formatMoney(discount.amount)}</span>
                </p>
              ))}
            </div>
          )}
        </Card>

      </div>

      {/* ------------------------------------------------------------ tender side */}
      <div className="flex flex-col gap-3">
        <Card title="Amount due" icon="cash" accent="var(--color-brand-500)">
          <p className="tnum text-4xl font-black tracking-tight text-ink">{formatMoney(due)}</p>
          <dl className="mt-2 space-y-1 text-xs">
            <MoneyRow label="Subtotal" value={order.subtotal} />
            {order.discount > 0 && <MoneyRow label="Discount" value={-order.discount} tone="var(--color-late)" />}
            <MoneyRow label="VAT" value={order.vat} />
            {order.serviceCharge > 0 && <MoneyRow label="Service charge" value={order.serviceCharge} />}
            {order.tip > 0 && <MoneyRow label="Tip already recorded" value={order.tip} tone="var(--color-ok)" />}
            <div className="!mt-2 border-t border-rule pt-1.5">
              <MoneyRow label="Total" value={order.total} strong />
            </div>
          </dl>
        </Card>

        {!canPay && (
          <Card>
            <Empty title="You cannot take payment" hint="Ask a cashier or manager to close this check." icon="lock" />
          </Card>
        )}

        {canPay && (
          <>
            <Card title="Tenders" icon="cash" action={<span className="tnum text-xs text-ink-faint">{tenders.length} entered</span>}>
              <p className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-3 text-xs leading-relaxed text-brand-800">Record money already collected. Confirm cash received or verify payment in your terminal or provider app. RMS does not charge cards or verify wallet settlement.</p>
              {order.tenders.some(payment=>payment.status==="captured" && payment.paymentCategory) && <div className="mb-3 space-y-1 rounded-lg bg-paper-sunken p-3 text-sm"><p className="font-semibold">Recorded payments</p>{order.tenders.filter(payment=>payment.status==="captured" && payment.paymentCategory).map(payment=><p key={payment.id} className="flex justify-between gap-3"><span>{payment.paymentCategory==="cash"?"Cash":"Bank / Online"}</span><span className="tnum">{formatMoney(payment.amount+payment.tip)}</span></p>)}</div>}
              <div className="mb-2 flex flex-wrap gap-1.5">
                {TENDER_METHODS.map((method) => (
                  <button key={method.id} type="button" disabled={busy || order.status==="closed" || order.status==="voided"} onClick={() => addDraft(method.id)} className="btn btn-soft !py-1.5 !text-xs">
                    <span aria-hidden="true">{method.icon}</span>
                    {method.label}
                  </button>
                ))}
              </div>

              {drafts.length === 0 ? (
                <p className="rounded-lg border border-dashed border-rule px-3 py-4 text-center text-xs text-ink-faint">
                  Pick a payment method to begin. Add a second tender only if the guest pays with more than one method.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {drafts.map((draft) => (
                    <TenderCard
                      key={draft.key}
                      draft={draft}
                      suggestions={draft.method === "cash" ? (data.cashSuggestions ?? []) : []}
                      tips={data.tipSuggestions ?? []}
                      remaining={remaining}
                      exposure={exposure}
                      onPatch={(patch) => patchDraft(draft.key, patch)}
                      onRemove={() => removeDraft(draft.key)}
                    />
                  ))}
                </div>
              )}
            </Card>

            {/* Running totals for the tender stack */}
            <Card>
              <dl className="space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <dt className="text-ink-soft">Applied</dt>
                  <dd className="tnum font-extrabold text-ink">{formatMoney(summary.applied)}</dd>
                </div>
                {summary.tips > 0 && (
                  <div className="flex justify-between">
                    <dt className="text-ink-soft">Tips</dt>
                    <dd className="tnum font-bold text-ok">{formatMoney(summary.tips)}</dd>
                  </div>
                )}
                {remaining > 0 && (
                  <div className="flex justify-between">
                    <dt className="font-bold text-late">Still owed</dt>
                    <dd className="tnum font-black text-late">{formatMoney(remaining)}</dd>
                  </div>
                )}
                {summary.changeDue > 0 && (
                  <div className="flex justify-between rounded-lg bg-ok-soft px-2 py-1.5">
                    <dt className="font-extrabold text-ok">Change to guest</dt>
                    <dd className="tnum text-lg font-black text-ok">{formatMoney(summary.changeDue)}</dd>
                  </div>
                )}
                {remaining === 0 && summary.changeDue === 0 && tenders.length > 0 && (
                  <div className="flex items-center gap-2 rounded-lg bg-ok-soft px-2.5 py-2 text-sm font-extrabold text-ok">
                    <Icon name="check" className="size-4" />
                    Paid exactly
                  </div>
                )}
              </dl>

              {overNonCash && (
                <p className="mt-2 flex items-start gap-2 rounded-lg bg-late-soft px-2.5 py-2 text-xs font-semibold text-late">
                  <Icon name="alert" className="mt-0.5 size-3.5 shrink-0" />
                  A card or wallet tender cannot exceed the amount due. Only cash gives change.
                </p>
              )}
              {shortTender && tenders.length > 0 && (
                <p className="mt-2 text-xs text-ink-faint">
                  Short by {formatMoney(remaining)} — add another tender to cover the rest.
                </p>
              )}

              <div className="mt-3 flex flex-col gap-2">
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={busy || shortTender || overNonCash || tenders.length === 0}
                  onClick={() => void close(false)}
                >
                  <Icon name="cash" className="size-4" />
                  {summary.changeDue > 0
                    ? `Close & give ${formatMoney(summary.changeDue)} change`
                    : `Close check · ${formatMoney(summary.applied)}`}
                </Button>

                {needsForce && allowed("reports.zreport") && (
                  <Button
                    variant="danger"
                    className="w-full"
                    disabled={busy || shortTender || overNonCash || tenders.length === 0}
                    onClick={() => void close(true)}
                  >
                    <Icon name="alert" className="size-4" />
                    Force close (manager override)
                  </Button>
                )}

                {state?.demoMode && <Button variant="soft" className="w-full" onClick={() => void loadQr()}>
                  <Icon name="qr" className="size-4" />
                  Preview demo payment QR
                </Button>}
              </div>

              {exposure && exposure.held > 0 && (
                <p className="mt-2 text-xs text-ink-faint">
                  Store-and-forward: {formatMoney(exposure.held)} held of a {formatMoney(exposure.limit)} cap ·{" "}
                  {formatMoney(exposure.available)} available.
                </p>
              )}
            </Card>
          </>
        )}
      </div>

      <Modal open={Boolean(qr)} onClose={() => setQr(null)} title="Demo payment QR" width="max-w-sm">
        {qr && (
          <div className="flex flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr.dataUrl} alt="EMV payment QR code" className="size-64 rounded-xl border border-rule" />
            <p className="tnum text-2xl font-black text-ink">{formatMoney(qr.due)}</p>
            <p className="text-center text-xs text-ink-faint">
              Sample QR only. It is not connected to a merchant payment account and does not confirm a transfer.
            </p>
            <code className="max-h-16 w-full overflow-auto rounded-lg bg-paper-sunken p-2 text-caption break-all text-ink-soft">
              {qr.payload}
            </code>
            <Button variant="primary" className="w-full" onClick={() => addDraft("wallet")}>
              Add a demo wallet tender
            </Button>
          </div>
        )}
      </Modal>
    </div>
  );
}

function LineRow({ line }: { line: OrderLine }) {
  return (
    <div className="flex items-start gap-3 py-2">
      {line.seat > 0 && (
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-paper-sunken text-xs font-black text-ink-soft">
          {line.seat}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-ink">
          {line.quantity > 1 && <span className="tnum text-ink-faint">{line.quantity}× </span>}
          {line.name}
        </p>
        {line.modifiers.map((modifier) => (
          <p key={modifier.id} className="truncate text-xs text-ink-faint">
            {modifier.groupName}: {modifier.name}
          </p>
        ))}
        {line.note && <p className="truncate text-xs italic text-ink-faint">“{line.note}”</p>}
      </div>
      <span className="tnum shrink-0 text-sm font-extrabold text-ink">{formatMoney(line.lineTotal)}</span>
    </div>
  );
}

function MoneyRow({ label, value, tone, strong }: { label: string; value: number; tone?: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className={strong ? "font-extrabold text-ink" : "text-ink-soft"}>{label}</dt>
      <dd
        className={`tnum ${strong ? "text-base font-black text-ink" : "font-semibold"}`}
        style={{ color: tone ?? "var(--color-ink-soft)" }}
      >
        {value < 0 ? "− " : ""}
        {formatMoney(Math.abs(value))}
      </dd>
    </div>
  );
}

function TenderCard({
  draft,
  suggestions,
  tips,
  remaining,
  exposure,
  onPatch,
  onRemove,
}: {
  draft: DraftTender;
  suggestions: { label: string; amount: number }[];
  tips: { percent: number; amount: number }[];
  remaining: number;
  exposure: Exposure | null;
  onPatch: (patch: Partial<DraftTender>) => void;
  onRemove: () => void;
}) {
  const method = TENDER_METHODS.find((entry) => entry.id === draft.method);
  const amountPaisa = toPaisa(Number(draft.amount) || 0);
  const isCash = draft.method === "cash";
  const isCard = draft.method === "card";
  const isWallet = draft.method === "wallet" || draft.method === "esewa" || draft.method === "khalti";
  const exceedsAvailable = isCard && exposure !== null && amountPaisa > exposure.available;

  return (
    <div className="rounded-xl border border-rule bg-paper px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-lg" aria-hidden="true">
          {method?.icon}
        </span>
        <span className="text-sm font-extrabold text-ink">{method?.label ?? draft.method}</span>
        <span className="tnum ml-auto text-sm font-black text-ink">{formatMoney(amountPaisa)}</span>
        <button type="button" onClick={onRemove} className="text-ink-faint transition-colors hover:text-late" title="Remove tender">
          <Icon name="trash" className="size-4" />
        </button>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="block">
          <span className="label">Amount (Rs)</span>
          <TextInput
            type="number"
            step="0.01"
            min="0"
            value={draft.amount}
            onChange={(value) => onPatch({ amount: value })}
            className="tnum"
          />
        </label>
        <label className="block">
          <span className="label">Tip (Rs)</span>
          <TextInput
            type="number"
            step="1"
            min="0"
            value={draft.tip}
            onChange={(value) => onPatch({ tip: value })}
            className="tnum"
            placeholder="0"
          />
        </label>
      </div>

      {isCash && suggestions.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {suggestions.map((suggestion) => (
            <button
              key={suggestion.amount}
              type="button"
              onClick={() => onPatch({ amount: toRupees(suggestion.amount).toFixed(2) })}
              className="btn btn-soft !px-2 !py-1 !text-xs"
            >
              {suggestion.label}
            </button>
          ))}
          {remaining > 0 && (
            <button
              type="button"
              onClick={() => onPatch({ amount: toRupees(remaining).toFixed(2) })}
              className="btn btn-ghost !px-2 !py-1 !text-xs"
            >
              Balance {formatMoney(remaining)}
            </button>
          )}
        </div>
      )}

      {tips.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <span className="text-caption font-bold uppercase tracking-wide text-ink-faint">Tip</span>
          {tips.map((tip) => (
            <button
              key={tip.percent}
              type="button"
              onClick={() => onPatch({ tip: toRupees(tip.amount).toFixed(0) })}
              className={`btn !px-2 !py-1 !text-xs ${toPaisa(Number(draft.tip) || 0) === tip.amount ? "btn-primary" : "btn-ghost"}`}
            >
              {tip.percent}% · {formatMoney(tip.amount)}
            </button>
          ))}
        </div>
      )}

      {(isCard || isWallet) && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="block">
            <span className="label">{isWallet ? "Wallet / txn ref" : "Auth code"}</span>
            <TextInput
              value={draft.authCode}
              onChange={(value) => onPatch({ authCode: value })}
              placeholder={isWallet ? "e.g. ES12345" : "6 digits"}
              className="tnum"
            />
          </label>
          {isCard && (
            <label className="block">
              <span className="label">Card last 4</span>
              <TextInput
                value={draft.last4}
                onChange={(value) => onPatch({ last4: value.replace(/\D/g, "").slice(0, 4) })}
                placeholder="4242"
                className="tnum"
                inputMode="numeric"
              />
            </label>
          )}
        </div>
      )}

      {draft.method === "comp" && (
        <label className="mt-2 block">
          <span className="label">Reason (audited)</span>
          <TextInput value={draft.label} onChange={(value) => onPatch({ label: value })} placeholder="Manager comp — wrong order" />
        </label>
      )}

      {exceedsAvailable && (
        <p className="mt-2 flex items-start gap-2 rounded-lg bg-warn-soft px-2 py-1.5 text-xs font-semibold text-warn">
          <Icon name="alert" className="mt-0.5 size-3.5 shrink-0" />
          Exceeds the store-and-forward cap of {formatMoney(exposure?.available ?? 0)}. Take a smaller amount and collect the rest separately.
        </p>
      )}
    </div>
  );
}

/** The closed-check confirmation: what was taken, the change, and the receipt. */
function Receipt({
  result,
  order,
  settings,
  restaurant,
  cashier,
  onDone,
  onFloor,
}: {
  result: CloseResult;
  order: OrderSnapshot | null;
  settings: Settings | null;
  restaurant: { name: string; tagline: string; address: string; phone: string; panVat: string } | null;
  cashier: string;
  onDone: () => void;
  onFloor: () => void;
}) {
  const printedAt = (result.closedAt || "").slice(0, 16).replace("T", " ");

  /**
   * The receipt is built as structured data rather than a flat list of strings,
   * so the printed ticket can align quantities, modifiers and money in proper
   * columns instead of a cramped two-column dump.
   */
  const receipt = useMemo<ReceiptData>(() => {
    const items = (order?.activeItems ?? []).map((line) => {
      const detail = [
        ...line.modifiers.map((modifier) => (modifier.groupName ? `${modifier.groupName}: ${modifier.name}` : modifier.name)),
        line.note ? `“${line.note}”` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        name: line.name,
        qty: line.quantity,
        detail: detail || undefined,
        amount: formatMoney(line.lineTotal),
      };
    });

    const totals: ReceiptData["totals"] = [
      { label: "Subtotal", value: formatMoney(result.subtotal) },
      ...(result.discount > 0 ? [{ label: "Discount", value: `− ${formatMoney(result.discount)}`, tone: "late" as const }] : []),
      ...(result.vat !== 0 ? [{ label: settings?.vatRate ? `VAT ${settings.vatRate}%` : "VAT", value: formatMoney(result.vat) }] : []),
      ...(result.serviceCharge > 0
        ? [{ label: settings?.serviceChargeRate ? `Service charge ${settings.serviceChargeRate}%` : "Service charge", value: formatMoney(result.serviceCharge) }]
        : []),
      { label: "TOTAL", value: formatMoney(result.total), strong: true },
      ...(result.tip > 0 ? [{ label: "Tip", value: formatMoney(result.tip), tone: "ok" as const }] : []),
      ...(result.grandTotal !== result.total
        ? [{ label: "Grand total", value: formatMoney(result.grandTotal), strong: true }]
        : []),
    ];

    const payments: ReceiptData["payments"] = result.tenders.map((tender) => ({
      label: `${tenderMethodLabel(tender.method)}${tender.label ? ` · ${tender.label}` : ""}`,
      value: formatMoney(tender.amount),
    }));

    return {
      restaurantName:
        restaurant?.name || settings?.restaurantName || result.receipt.find((line) => line.emphasis)?.label || "Restaurant",
      tagline: restaurant?.tagline,
      legalName: settings?.legalTaxEntity,
      address: restaurant?.address || settings?.address,
      phone: restaurant?.phone || settings?.phone,
      website: settings?.website,
      panVat: restaurant?.panVat || settings?.panVat,
      logoDataUrl: settings?.logoDataUrl || null,
      footer: settings?.receiptFooter || "Thank you for dining with us!",
      stamp: "PAID",
      meta: [
        { label: "Check", value: `#${result.checkNumber ?? "—"}` },
        { label: "Table", value: result.tableLabel || "Takeaway" },
        ...(order && order.guests > 0 ? [{ label: "Guests", value: String(order.guests) }] : []),
        { label: "Date", value: printedAt },
        ...(cashier ? [{ label: "Cashier", value: cashier }] : []),
      ],
      // If the live order snapshot is gone (for example after a hard refresh)
      // fall back to the formatted lines the server already prepared.
      ...(items.length > 0 ? { items, totals, payments } : { lines: result.receipt }),
      change: result.changeDue > 0 ? { label: "Change", value: formatMoney(result.changeDue), tone: "ok" } : undefined,
    };
  }, [order, result, settings, restaurant, cashier, printedAt]);

  const receiptData = receipt;

  return (
    <div className="mx-auto w-full max-w-6xl px-3 py-5 sm:px-6 sm:py-8">
      {/* ------------------------------------------------------ settled banner */}
      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-ok/30 bg-ok-soft/70 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="flex items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-ok text-white">
            <Icon name="check" className="size-6" />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold leading-tight text-ink">Check closed</h1>
            <p className="mt-0.5 text-sm text-ink-soft">
              {result.tableLabel ? `Table ${result.tableLabel}` : "Walk-in"} · Check #{result.checkNumber ?? "—"} · {printedAt}
            </p>
          </div>
        </div>
        {result.changeDue > 0 && (
          <div className="rounded-xl border border-ok/25 bg-paper-raised px-4 py-2.5 text-left sm:text-right">
            <p className="text-caption font-black uppercase tracking-[0.09em] text-ok">Give change</p>
            <p className="tnum text-2xl font-black leading-tight text-ok">{formatMoney(result.changeDue)}</p>
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)] lg:items-start">
        {/* ---------------------------------------------------- receipt preview */}
        <section className="order-2 lg:order-1 lg:sticky lg:top-24">
          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-paper-sunken/70 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-ink">Receipt</p>
                <p className="text-caption text-ink-faint">Looks exactly like the printed ticket.</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <PrintReceiptButton data={receiptData} label="Print receipt" size="sm" variant="primary" />
                <PrintReceiptButton data={receiptData} label="58 mm" size="sm" variant="ghost" paperWidth={58} />
              </div>
            </div>
            <div className="max-h-[62vh] overflow-y-auto bg-paper-sunken/40 px-3 py-4 sm:max-h-none sm:overflow-visible">
              <ReceiptTicket data={receiptData} />
            </div>
          </div>
        </section>

        {/* ------------------------------------------------------- money summary */}
        <section className="order-1 flex flex-col gap-3 lg:order-2">
          <Card title="Amount settled" icon="cash" accent="var(--color-brand-500)">
            <dl className="space-y-1.5 text-sm">
              <ReceiptRow label="Subtotal" value={formatMoney(result.subtotal)} />
              {result.discount > 0 && <ReceiptRow label="Discount" value={`− ${formatMoney(result.discount)}`} tone="var(--color-late)" />}
              <ReceiptRow label="VAT" value={formatMoney(result.vat)} />
              {result.serviceCharge > 0 && <ReceiptRow label="Service charge" value={formatMoney(result.serviceCharge)} />}
              <div className="border-t border-rule pt-1.5">
                <ReceiptRow label="Total" value={formatMoney(result.total)} strong />
              </div>
              {result.tip > 0 && <ReceiptRow label="Tip" value={formatMoney(result.tip)} tone="var(--color-ok)" />}
              {result.grandTotal !== result.total && (
                <ReceiptRow label="Grand total" value={formatMoney(result.grandTotal)} strong />
              )}
              {result.changeDue > 0 && (
                <div className="!mt-2 flex items-center justify-between rounded-xl bg-ok-soft px-3 py-2">
                  <dt className="font-extrabold text-ok">Change due</dt>
                  <dd className="tnum text-lg font-black text-ok">{formatMoney(result.changeDue)}</dd>
                </div>
              )}
            </dl>
          </Card>

          <Card title="Payments taken" icon="wallet" action={<Chip tone="ok" dot>Settled</Chip>}>
            <ul className="divide-y divide-rule">
              {result.tenders.map((tender) => (
                <li key={tender.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-ink">{tenderMethodLabel(tender.method)}</p>
                    {tender.label && <p className="truncate text-caption text-ink-faint">{tender.label}</p>}
                  </div>
                  <div className="text-right">
                    <p className="tnum text-sm font-extrabold text-ink">{formatMoney(tender.amount)}</p>
                    {tender.tip > 0 && <p className="tnum text-caption font-semibold text-ok">+ {formatMoney(tender.tip)} tip</p>}
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-3 border-t border-rule pt-2 text-caption text-ink-faint">
              {result.stockMovements} stock movement{result.stockMovements === 1 ? "" : "s"} posted to the inventory ledger.
            </p>
          </Card>

          <div className="card flex flex-col gap-2 p-3 sm:flex-row">
            <Button variant="primary" size="lg" className="flex-1" onClick={onDone}>
              <Icon name="pos" className="size-4" />
              New ticket
            </Button>
            <Button variant="soft" size="lg" className="flex-1" onClick={onFloor}>
              <Icon name="floor" className="size-4" />
              Floor
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}

function ReceiptRow({ label, value, tone, strong }: { label: string; value: string; tone?: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={strong ? "font-extrabold text-ink" : "text-ink-soft"}>{label}</dt>
      <dd className={`tnum shrink-0 ${strong ? "text-base font-black text-ink" : "font-semibold"}`} style={tone ? { color: tone } : undefined}>
        {value}
      </dd>
    </div>
  );
}
