import { Icon } from "@/components/ui";
import { formatMoney } from "@/domain/money";
import type { OrderSnapshot } from "@/types";

/** Finishing a bill never returns the guest to an active cart. */
export function CompletedVisit({ restaurant, table, order }: { restaurant: string; table: string; order: OrderSnapshot | null }) {
  const paid = order?.status === "closed";
  return <main className="flex min-h-screen items-center justify-center bg-paper p-5">
    <section className="card w-full max-w-md p-7 text-center" aria-labelledby="visit-complete-title">
      <span className="mx-auto flex size-16 items-center justify-center rounded-full bg-brand-50 text-brand-700"><Icon name={paid ? "check" : "lock"} className="size-8" /></span>
      <p className="mt-5 text-xs font-bold uppercase tracking-widest text-ink-faint">{restaurant} · {table}</p>
      <h1 id="visit-complete-title" className="mt-3 text-3xl font-extrabold">{paid ? "Payment complete" : "Table visit closed"}</h1>
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">{paid ? "Thank you! Your bill is settled and ordering for this visit has ended." : "Ordering for this visit has ended. Please ask a member of staff if you need help."}</p>
      {paid && order && <dl className="mt-6 space-y-3 rounded-xl bg-paper-sunken p-4 text-sm"><div className="flex justify-between gap-3"><dt>Check</dt><dd className="font-bold">#{order.checkNumber}</dd></div><div className="flex justify-between gap-3"><dt>Bill total</dt><dd className="font-bold">{formatMoney(order.grandTotal)}</dd></div><div className="flex justify-between gap-3"><dt>Amount due</dt><dd className="font-bold text-brand-700">{formatMoney(0)}</dd></div></dl>}
      <p className="mt-6 text-xs leading-relaxed text-ink-faint">You can close this page. Staff will reset the table before the next visit.</p>
    </section>
  </main>;
}
