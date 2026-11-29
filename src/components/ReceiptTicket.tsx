"use client";

/**
 * Printable receipt.
 *
 * One component renders the paper ticket on screen and, through a hidden
 * portal, the exact same ticket on a thermal printer (58 mm or 80 mm roll) via
 * the browser print dialog. Everything is monospace, black on white and laid
 * out in millimetres, so a reprint from the settings page, the checkout screen
 * and a guest's phone all look like the same receipt.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { Button, Icon } from "@/components/ui";

export interface ReceiptMeta {
  label: string;
  value: string;
}

export interface ReceiptItem {
  name: string;
  detail?: string;
  qty?: number;
  amount: string;
}

export interface ReceiptRow {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "ok" | "late" | "muted";
}

export interface ReceiptLine {
  label: string;
  value: string;
  emphasis?: boolean;
}

export interface ReceiptData {
  restaurantName: string;
  tagline?: string;
  legalName?: string;
  address?: string;
  phone?: string;
  website?: string;
  panVat?: string;
  logoDataUrl?: string | null;
  footer?: string;
  /** Check number, table, cashier, timestamp — printed under the header. */
  meta?: ReceiptMeta[];
  items?: ReceiptItem[];
  totals?: ReceiptRow[];
  payments?: ReceiptRow[];
  change?: ReceiptRow;
  /** A flat ledger, used when the caller only has pre-formatted lines. */
  lines?: ReceiptLine[];
  note?: string;
  /** Big stamp across the header, e.g. PAID. */
  stamp?: string;
  paperWidth?: 58 | 80;
}

function Divider({ dashed = true }: { dashed?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className="my-2.5 h-0 w-full"
      style={{ borderTop: `1px ${dashed ? "dashed" : "solid"} currentColor`, opacity: 0.35 }}
    />
  );
}

function Row({ label, value, strong, tone }: ReceiptRow) {
  const weight = strong ? "font-bold" : "";
  const toneClass = tone === "ok" ? "text-[color:var(--color-ok)]" : tone === "late" ? "text-[color:var(--color-late)]" : tone === "muted" ? "opacity-70" : "";
  return (
    <div className={`flex items-baseline justify-between gap-3 ${weight} ${toneClass}`}>
      <span className="min-w-0 break-words text-left">{label}</span>
      <span className="shrink-0 tabular-nums text-right">{value}</span>
    </div>
  );
}

/** The paper itself. Renders identically on screen and on paper. */
export function ReceiptTicket({
  data,
  variant = "screen",
  plain = false,
  className = "",
}: {
  data: ReceiptData;
  variant?: "screen" | "print";
  /** Drop the card border/shadow when the ticket already sits on paper. */
  plain?: boolean;
  className?: string;
}) {
  const print = variant === "print";
  const totals = data.totals ?? [];
  const payments = data.payments ?? [];
  const items = data.items ?? [];
  const lines = data.lines ?? [];

  return (
    <div
      className={`receipt-paper mx-auto w-full max-w-[340px] bg-white text-ink ${
        print ? "px-0 py-0" : plain ? "px-3 py-4 sm:px-4" : "rounded-xl border border-rule px-4 py-5 shadow-sm sm:px-5"
      } ${className}`}
      style={
        print
          ? { fontFamily: "var(--font-mono)", fontSize: data.paperWidth === 58 ? "9.5px" : "10.5px", lineHeight: 1.45 }
          : { fontFamily: "var(--font-mono)", fontSize: "12.5px", lineHeight: 1.5 }
      }
    >
      {/* ------------------------------------------------------------- identity */}
      <header className="text-center">
        {data.logoDataUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={data.logoDataUrl}
            alt=""
            className="mx-auto mb-1.5 object-contain"
            style={{ height: print ? "12mm" : "40px", width: "auto", maxWidth: "50%" }}
          />
        ) : null}
        <p
          className="font-bold uppercase tracking-[0.06em]"
          style={{ fontFamily: "var(--font-sans)", fontSize: print ? "1.35em" : "15px", lineHeight: 1.25 }}
        >
          {data.restaurantName}
        </p>
        {data.tagline ? <p className="opacity-80">{data.tagline}</p> : null}
        {data.legalName && data.legalName !== data.restaurantName ? <p className="opacity-80">{data.legalName}</p> : null}
        {data.address ? <p className="mt-0.5 whitespace-pre-line opacity-90">{data.address}</p> : null}
        {data.phone ? <p className="opacity-90">Tel: {data.phone}</p> : null}
        {data.website ? <p className="break-all opacity-90">{data.website}</p> : null}
        {data.panVat ? <p className="opacity-90">PAN/VAT: {data.panVat}</p> : null}
      </header>

      <Divider dashed={false} />

      {data.meta && data.meta.length > 0 ? (
        <div className="space-y-0.5">
          {data.meta.map((row) => (
            <Row key={`${row.label}-${row.value}`} label={row.label} value={row.value} />
          ))}
        </div>
      ) : null}

      {data.stamp ? (
        <p className="mt-1 text-center text-[1.05em] font-bold uppercase tracking-[0.28em]">{data.stamp}</p>
      ) : null}

      {items.length > 0 ? (
        <>
          <Divider />
          <div className="space-y-1">
            {items.map((item, index) => (
              <div key={`${item.name}-${index}`}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 break-words text-left">
                    {item.qty && item.qty > 1 ? <span className="opacity-70">{item.qty} × </span> : null}
                    {item.name}
                  </span>
                  <span className="shrink-0 tabular-nums text-right">{item.amount}</span>
                </div>
                {item.detail ? <p className="break-words pl-3 opacity-70">{item.detail}</p> : null}
              </div>
            ))}
          </div>
        </>
      ) : null}

      {lines.length > 0 ? (
        <>
          <Divider />
          <div className="space-y-0.5">
            {lines.map((line, index) =>
              line.value ? (
                <div key={`${line.label}-${index}`} className={`flex items-baseline justify-between gap-3 ${line.emphasis ? "font-bold" : ""}`}>
                  <span className="min-w-0 break-words text-left">{line.label}</span>
                  <span className="shrink-0 tabular-nums text-right">{line.value}</span>
                </div>
              ) : (
                <p key={`${line.label}-${index}`} className={`break-words ${line.emphasis ? "font-bold" : "text-center opacity-80"}`}>
                  {line.label}
                </p>
              ),
            )}
          </div>
        </>
      ) : null}

      {totals.length > 0 ? (
        <>
          <Divider />
          <div className="space-y-0.5">
            {totals.map((row, index) => (
              <Row key={`${row.label}-${index}`} {...row} />
            ))}
          </div>
        </>
      ) : null}

      {payments.length > 0 ? (
        <>
          <Divider />
          <div className="space-y-0.5">
            {payments.map((row, index) => (
              <Row key={`${row.label}-${index}`} {...row} />
            ))}
          </div>
        </>
      ) : null}

      {data.change ? (
        <div className="mt-1.5 border-y border-dashed border-current py-1.5">
          <Row {...data.change} strong />
        </div>
      ) : null}

      <Divider dashed={false} />

      <footer className="text-center">
        {data.note ? <p className="whitespace-pre-line break-words opacity-90">{data.note}</p> : null}
        {data.footer ? <p className="mt-1 whitespace-pre-line break-words font-semibold">{data.footer}</p> : null}
        <p className="mt-2 opacity-70">Powered by RMS</p>
      </footer>
    </div>
  );
}

/**
 * Print button + the hidden print sheet.
 *
 * The sheet is only mounted while a print is in flight so that two print
 * buttons on one screen can never send two tickets to the printer at once.
 */
export function PrintReceiptButton({
  data,
  label = "Print receipt",
  variant = "primary",
  size = "md",
  paperWidth,
  className = "",
}: {
  data: ReceiptData;
  label?: string;
  variant?: "primary" | "ghost" | "danger" | "soft";
  size?: "sm" | "md" | "lg";
  /** Overrides `data.paperWidth` for this button. */
  paperWidth?: 58 | 80;
  className?: string;
}) {
  const [mounted, setMounted] = useState(false);
  const [printing, setPrinting] = useState(false);

  useEffect(() => setMounted(true), []);

  // The sheet only exists while a print is in flight. `afterprint` clears it so
  // a second print button on the same screen never prints twice.
  useEffect(() => {
    if (!printing) return;
    const finish = () => setPrinting(false);
    window.addEventListener("afterprint", finish);
    const reset = window.setTimeout(finish, 60_000);
    return () => {
      window.clearTimeout(reset);
      window.removeEventListener("afterprint", finish);
    };
  }, [printing]);

  const width = paperWidth ?? data.paperWidth ?? 80;
  const printData = useMemo(() => ({ ...data, paperWidth: width }), [data, width]);

  /**
   * Mount the sheet and open the dialog in the same click gesture. Some
   * browsers (notably Safari) refuse `window.print()` when it is deferred past
   * the gesture, so this must not be moved into a timeout.
   */
  const startPrint = useCallback(() => {
    flushSync(() => setPrinting(true));
    window.print();
  }, []);

  return (
    <>
      <Button
        variant={variant}
        size={size}
        className={`shrink-0 ${className}`}
        onClick={startPrint}
        title={`Print on ${width} mm paper`}
      >
        <Icon name="print" className="size-4" />
        {label}
      </Button>
      {mounted && printing && typeof document !== "undefined"
        ? createPortal(
            <div className="receipt-print-sheet" aria-hidden="true">
              <style>{`@page { size: ${width}mm auto; margin: 3mm; }`}</style>
              <ReceiptTicket data={printData} variant="print" />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
