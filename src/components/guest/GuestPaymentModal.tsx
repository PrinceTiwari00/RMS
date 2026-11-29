"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Button, Chip, Icon, Modal, Spinner, TextInput, toast } from "@/components/ui";
import { PrintReceiptButton, ReceiptTicket, type ReceiptData } from "@/components/ReceiptTicket";
import { formatMoney } from "@/domain/money";
import type { TenderMethod } from "@/domain/checkout";
import type { GuestOrderView, GuestReviewInfo, OrderSnapshot, TableGuest, TableSessionInfo } from "@/types";

export interface GuestPayResult {
  order: OrderSnapshot;
  paidInFull: boolean;
  paidAmount: number;
  remainingDue: number;
  pointsEarned: number;
  emailSent: { recipientEmail: string; status: string } | null;
  receipt: { label: string; value: string; emphasis?: boolean }[];
}

interface DueResponse {
  due: number;
  total: number;
  paidAmount: number;
  subtotal?: number;
  vat?: number;
  serviceCharge?: number;
  tips: { percent: number; amount: number }[];
}

export function GuestPaymentModal({
  open,
  onClose,
  token,
  tableLabel,
  order,
  currentGuest,
  paymentQr,
  tenders,
  demoMode,
  onPaid,
}: {
  open: boolean;
  onClose: () => void;
  token: string;
  tableLabel: string;
  order: OrderSnapshot;
  currentGuest: TableGuest | null;
  paymentQr: string;
  tenders: { id: TenderMethod; label: string; icon: string }[];
  demoMode: boolean;
  onPaid: (result: GuestPayResult) => void;
}) {
  const [method, setMethod] = useState<TenderMethod>("bank");
  const paymentRequest = useRef<{fingerprint:string;id:string}|null>(null);
  const paymentLock = useRef(false);
  const [tipPercent, setTipPercent] = useState(0);
  const [email, setEmail] = useState("");
  const [due, setDue] = useState<DueResponse | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setMethod("bank");
    setTipPercent(0);
    setDue(null);
    void api
      .get<DueResponse>(`guest/${token}/due`)
      .then((result) => {
        if (live) setDue(result);
      })
      .catch((error) => toast(errorMessage(error), "late"));
    return () => {
      live = false;
    };
  }, [open, token, order.id]);

  const tipPresets = useMemo(() => [0, 5, 10, 15], []);

  const remainingDue = due?.due ?? 0;
  const totalBill = due?.total ?? order.total;
  const payBase = remainingDue;
  const tipAmount = Math.round((payBase * tipPercent) / 100);
  const totalWithTip = payBase + tipAmount;

  return (
    <Modal open={open} onClose={onClose} title="Your bill" subtitle={`${tableLabel} · Check #${order.checkNumber ?? "—"}`} width="max-w-xl">
      {!due ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-ink-faint">
          <Spinner /> Calculating the latest bill…
        </div>
      ) : (
        <div className="space-y-4">
          {/* Itemized Bill */}
          <div className="rounded-xl border border-rule bg-paper p-3">
            <ul className="max-h-40 space-y-1.5 overflow-y-auto text-xs">
              {order.activeItems.map((line) => (
                <li key={line.id} className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-ink">
                    {line.name} {line.quantity > 1 ? `×${line.quantity}` : ""}
                  </span>
                  <span className="tnum shrink-0 font-bold text-ink">{formatMoney(line.lineTotal)}</span>
                </li>
              ))}
            </ul>
            <div className="mt-2.5 flex items-baseline justify-between border-t border-rule pt-2">
              <span className="text-xs font-bold text-ink-soft">
                {due.paidAmount > 0 ? `Remaining (${formatMoney(due.paidAmount)} already paid)` : "Total"}
              </span>
              <span className="tnum text-xl font-black text-ink">{formatMoney(remainingDue)}</span>
            </div>
          </div>

          {/* Tip Presets */}
          <div>
            <p className="label">Add a tip</p>
            <div className="grid grid-cols-4 gap-2">
              {tipPresets.map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setTipPercent(pct)}
                  className={`btn !px-2 !text-xs ${tipPercent === pct ? "btn-primary" : "btn-soft"}`}
                >
                  {pct === 0 ? "No tip" : `${pct}%`}
                </button>
              ))}
            </div>
          </div>

          {/* Payment Method */}
          <div>
            <p className="label">Payment method</p>
            <div className="grid grid-cols-2 gap-2">
              {tenders.map((tender) => (
                <button
                  key={tender.id}
                  type="button"
                  onClick={() => setMethod(tender.id)}
                  className={`btn ${method === tender.id ? "btn-primary" : "btn-soft"}`}
                >
                  <span aria-hidden="true">{tender.icon}</span>
                  {tender.label}
                </button>
              ))}
            </div>
          </div>

          {paymentQr && ["bank", "wallet", "esewa", "khalti"].includes(method) && (
            <div className="flex items-center gap-4 rounded-xl border border-rule p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={paymentQr} alt="Wallet payment QR" className="size-24 shrink-0" />
              <div>
                <p className="text-sm font-extrabold text-ink">Scan with your wallet</p>
                <p className="mt-1 text-xs text-ink-soft">
                  Paying {formatMoney(payBase)}
                  {tipAmount > 0 ? ` + ${formatMoney(tipAmount)} tip` : ""} out of {formatMoney(totalBill)}.
                </p>
              </div>
            </div>
          )}

          <div>
            <p className="label">Email PAID receipt (optional)</p>
            <TextInput value={email} onChange={setEmail} placeholder="name@example.com" />
          </div>

          <p className={`flex items-start gap-2 rounded-xl px-3 py-2 text-xs ${demoMode ? "bg-warn-soft text-warn" : "bg-info-soft text-info"}`}>
            <Icon name="alert" className="mt-0.5 size-4 shrink-0" />
            {demoMode
              ? "Demo payment: no real money is collected."
              : "Online payments are not available. Please ask staff to collect and verify payment at the counter."}
          </p>

          <Button
            variant="primary"
            size="lg"
            className="w-full"
            disabled={!demoMode || busy || payBase <= 0}
            onClick={() => {
              if (paymentLock.current) return;
              paymentLock.current = true;
              const fingerprint = JSON.stringify({orderId:order.id,method,payBase,tipAmount,email});
              if (paymentRequest.current?.fingerprint!==fingerprint) paymentRequest.current={fingerprint,id:crypto.randomUUID()};
              setBusy(true);
              void api
                .post<GuestPayResult>(`guest/${token}/pay`, {
                  requestId: paymentRequest.current.id,
                  orderId: order.id,
                  method,
                  amount: payBase,
                  tip: tipAmount,
                  label: `${currentGuest?.name || tableLabel} · QR`,
                  guestId: currentGuest?.id ?? null,
                  guestName: currentGuest?.name ?? "",
                  email: email.trim(),
                })
                .then((result) => { paymentRequest.current=null; onPaid(result); })
                .catch((error) => toast(errorMessage(error), "late"))
                .finally(() => { paymentLock.current=false; setBusy(false); });
            }}
          >
            {busy ? <Spinner className="size-4" /> : <Icon name="wallet" className="size-5" />}
            {busy ? "Recording…" : `Pay · ${formatMoney(totalWithTip)}`}
          </Button>
        </div>
      )}
    </Modal>
  );
}

const REVIEW_TAGS = ["Great Food", "Fast Service", "Smooth QR", "Friendly Staff"];

export function GuestReceiptAndReview({
  token,
  data,
  result,
  currentGuest,
  existingReview,
  onDone,
}: {
  token: string;
  data: GuestOrderView;
  result: GuestPayResult;
  currentGuest: TableGuest | null;
  existingReview: GuestReviewInfo | null;
  onDone: () => void;
}) {
  const [email, setEmail] = useState(result.emailSent?.recipientEmail ?? "");
  const [emailSentTo, setEmailSentTo] = useState<string | null>(result.emailSent?.recipientEmail ?? null);
  const [sendingEmail, setSendingEmail] = useState(false);

  const [rating, setRating] = useState<number>(existingReview?.rating ?? 0);
  const [tags, setTags] = useState<string[]>(existingReview?.tags ?? []);
  const [comment, setComment] = useState(existingReview?.comment ?? "");
  const [reviewSaved, setReviewSaved] = useState(Boolean(existingReview));
  const [savingReview, setSavingReview] = useState(false);

  async function sendEmail() {
    if (!email.trim() || sendingEmail) return;
    setSendingEmail(true);
    try {
      const res = await api.post<{ recipientEmail: string }>(`guest/${token}/receipt-email`, {
        orderId: result.order.id,
        email: email.trim(),
      });
      setEmailSentTo(res.recipientEmail);
      toast(`Digital receipt sent to ${res.recipientEmail}`, "ok");
    } catch (error) {
      toast(errorMessage(error), "late");
    } finally {
      setSendingEmail(false);
    }
  }

  async function submitRating(stars: number) {
    setRating(stars);
    setSavingReview(true);
    try {
      await api.post(`guest/${token}/review`, {
        orderId: result.order.id,
        rating: stars,
        tags,
        comment,
        guestName: currentGuest?.name ?? "",
      });
      setReviewSaved(true);
      toast(`Thank you for the ${stars}-star rating!`, "ok");
    } catch (error) {
      toast(errorMessage(error), "late");
    } finally {
      setSavingReview(false);
    }
  }

  const paidItems = result.order.activeItems.map((line) => ({
    name: line.name,
    qty: line.quantity,
    detail: line.modifiers.length ? line.modifiers.map((modifier) => modifier.name).join(" · ") : undefined,
    amount: formatMoney(line.lineTotal),
  }));

  const receiptData: ReceiptData = {
    restaurantName: data.restaurantName,
    tagline: data.tagline,
    address: data.address,
    phone: data.phone,
    panVat: data.settings.panVat,
    website: data.settings.website,
    logoDataUrl: data.settings.logoDataUrl,
    footer: data.settings.receiptFooter || "Thank you for dining with us!",
    stamp: result.paidInFull ? "PAID" : "PART PAID",
    meta: [
      { label: "Check", value: `#${result.order.checkNumber ?? "—"}` },
      { label: "Table", value: data.tableLabel },
      ...(result.order.guests > 0 ? [{ label: "Guests", value: String(result.order.guests) }] : []),
      ...(currentGuest?.name ? [{ label: "Guest", value: currentGuest.name }] : []),
    ],
    ...(paidItems.length > 0 ? { items: paidItems } : { lines: result.receipt }),
    totals: [
      { label: "Subtotal", value: formatMoney(result.order.subtotal) },
      ...(result.order.discount > 0 ? [{ label: "Discount", value: `− ${formatMoney(result.order.discount)}`, tone: "late" as const }] : []),
      ...(result.order.vat !== 0 ? [{ label: "VAT", value: formatMoney(result.order.vat) }] : []),
      ...(result.order.serviceCharge > 0 ? [{ label: "Service charge", value: formatMoney(result.order.serviceCharge) }] : []),
      { label: "TOTAL", value: formatMoney(result.order.total), strong: true },
      ...(result.order.tip > 0 ? [{ label: "Tip", value: formatMoney(result.order.tip) }] : []),
      ...(result.paidAmount > 0 ? [{ label: "Paid", value: formatMoney(result.paidAmount), tone: "ok" as const }] : []),
      ...(result.remainingDue > 0 ? [{ label: "Balance due", value: formatMoney(result.remainingDue), strong: true, tone: "late" as const }] : []),
    ],
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-paper p-3 py-6 sm:p-6">
      <div className="card w-full max-w-lg overflow-hidden">
        <div className="bg-brand-500 px-5 py-6 text-center text-white sm:px-6 sm:py-7">
          <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-white/20">
            <Icon name="check" className="size-8" />
          </span>
          <h1 className="mt-3 text-2xl font-black">
            {result.paidInFull ? "Thank you · PAID" : "Share paid"}
          </h1>
          <p className="mt-1 text-xs text-white/85">
            {result.paidInFull
              ? `Your digital receipt at ${data.restaurantName}`
              : `${formatMoney(result.remainingDue)} remaining on table check`}
          </p>
          {result.pointsEarned > 0 && (
            <span className="mt-2 inline-block rounded-full bg-white/20 px-3 py-1 text-xs font-extrabold">
              +{result.pointsEarned} loyalty points earned
            </span>
          )}
        </div>

        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="font-bold text-ink">Check #{result.order.checkNumber ?? "—"}</span>
            <Chip tone={result.paidInFull ? "ok" : "warn"}>{result.paidInFull ? "PAID" : "PARTIAL"}</Chip>
          </div>

          {/* The same ticket the counter prints, so a guest can keep or print it. */}
          <div className="rounded-xl border border-rule bg-paper-sunken/50 p-2.5 sm:p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
              <p className="text-caption font-black uppercase tracking-[0.08em] text-ink-faint">Your receipt</p>
              <PrintReceiptButton data={receiptData} label="Print" size="sm" variant="soft" />
            </div>
            <div className="max-h-[360px] overflow-y-auto rounded-lg bg-white">
              <ReceiptTicket data={receiptData} plain />
            </div>
          </div>

          {/* Email digital receipt */}
          <div className="rounded-xl border border-rule bg-paper p-3">
            <p className="text-caption font-bold uppercase tracking-wider text-ink-faint">Digital receipt via email</p>
            {emailSentTo ? (
              <p className="mt-1 break-anywhere text-xs font-bold text-ok">Sent to {emailSentTo} ✓</p>
            ) : (
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <TextInput value={email} onChange={setEmail} placeholder="you@example.com" className="flex-1" />
                <Button variant="soft" size="sm" className="sm:w-auto" disabled={sendingEmail || !email.trim()} onClick={() => void sendEmail()}>
                  {sendingEmail ? "Sending…" : "Email"}
                </Button>
              </div>
            )}
          </div>

          {/* 1-Tap 5-Star Rating */}
          {result.paidInFull && (
            <div className="rounded-xl border border-ember-200 bg-ember-50/50 p-4 text-center">
              <p className="text-sm font-black text-ink">How was your meal?</p>
              <p className="mt-0.5 text-xs text-ink-soft">Tap a star to rate your experience</p>

              <div className="mt-3 flex justify-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    disabled={savingReview}
                    aria-label={`${star} star${star === 1 ? "" : "s"}`}
                    onClick={() => void submitRating(star)}
                    className={`flex size-10 items-center justify-center rounded-xl text-xl transition-transform hover:scale-110 ${
                      star <= rating ? "bg-ember-500 text-white shadow-sm" : "border border-rule bg-paper-raised text-ink-faint"
                    }`}
                  >
                    ★
                  </button>
                ))}
              </div>

              <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                {REVIEW_TAGS.map((tag) => {
                  const active = tags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() =>
                        setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))
                      }
                      className={`rounded-full border px-2.5 py-1 text-xs font-bold ${
                        active ? "border-ember-500 bg-ember-500 text-white" : "border-rule bg-paper-raised text-ink-soft"
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>

              {rating > 0 && (
                <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                  <TextInput value={comment} onChange={setComment} placeholder="Add a quick note (optional)" className="flex-1" />
                  <Button variant="soft" size="sm" disabled={savingReview} onClick={() => void submitRating(rating)}>
                    {reviewSaved ? "Update" : "Save"}
                  </Button>
                </div>
              )}
              {reviewSaved && <p className="mt-2 text-xs font-bold text-ok">Feedback recorded — thank you!</p>}
            </div>
          )}

          <Button variant="primary" size="lg" className="w-full" onClick={onDone}>
            Back to the menu
          </Button>
        </div>
      </div>
    </main>
  );
}
