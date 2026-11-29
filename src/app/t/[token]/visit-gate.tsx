"use client";

import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { usePoll } from "@/lib/store";
import { Button, Field, Icon, Spinner, TextInput } from "@/components/ui";
import type { GuestVisitAccess } from "@/types";
import { GuestOrdering } from "./guest-ordering";

export function VisitGate({ token }: { token: string }) {
  const { data, error, reload } = usePoll<GuestVisitAccess>(`guest/${token}/visit`, { interval: 3000 });
  const [name, setName] = useState("");
  const [partySize, setPartySize] = useState("2");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [entered, setEntered] = useState(false);
  const [requestAgain, setRequestAgain] = useState(false);
  useEffect(() => { if (data?.status === "approved") setEntered(true); }, [data?.status]);
  if (data?.status === "approved" || (entered && data?.status === "completed" && data.hasOrder && !requestAgain)) return <GuestOrdering token={token} />;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setProblem("");
    try {
      await api.post(`guest/${token}/visit`, { name, partySize: Number(partySize) });
      setEntered(false); setRequestAgain(false);
      await reload();
    } catch (caught) { setProblem(errorMessage(caught)); }
    finally { setBusy(false); }
  }
  const pending = data?.status === "pending";
  const completed = data?.status === "completed" && !requestAgain;
  return <main className="flex min-h-dvh items-center justify-center bg-paper px-4 py-10">
    <div className="w-full max-w-md">
      <div className="mb-6 text-center"><span className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-brand-500 text-white"><Icon name="qr" className="size-7" /></span><p className="text-sm font-semibold text-brand-700">{data?.restaurantName ?? "Table ordering"}</p><h1 className="mt-1 text-3xl font-bold tracking-tight">{data?.tableLabel ?? "Welcome"}</h1></div>
      <section className="card p-6 sm:p-8" aria-live="polite">
        {!data ? <div className="flex items-center gap-3 text-ink-soft">{error ? <span role="alert">{error}</span> : <><Spinner />Opening your table…</>}<Button onClick={() => void reload()}>Retry</Button></div> : pending ? <div className="text-center"><span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-brand-50 text-brand-600"><Icon name="clock" className="size-6" /></span><h2 className="text-xl font-semibold">Waiting for staff approval</h2><p className="mt-3 text-base text-ink-soft">Thanks, {data.guestName}. A staff member will confirm your {data.kind === "start" ? "table visit" : "request to join"}. This page opens the menu automatically after approval.</p><p className="mt-4 text-sm text-ink-faint">Please keep this page open. Requests expire after 15 minutes.</p><Button className="mt-5" onClick={() => void reload()}>Check approval</Button></div> : completed ? <div className="text-center"><Icon name="check" className="mx-auto mb-4 size-10 text-brand-600" /><h2 className="text-xl font-semibold">Your visit has ended</h2><p className="mt-3 text-base text-ink-soft">Thank you for visiting. Each new visit needs staff approval.</p>{data.canRequest ? <Button className="mt-5" onClick={() => { setRequestAgain(true); setName(data.guestName); }}>Request a new visit</Button> : <p className="mt-4 text-sm text-ink-faint">Staff are preparing the table for the next guests.</p>}</div> : !data.canRequest ? <div className="text-center"><h2 className="text-xl font-semibold">This table is being prepared</h2><p className="mt-3 text-base text-ink-soft">Please wait for staff to clean and reset the table. You can request a visit once it is ready.</p><Button className="mt-5" onClick={() => void reload()}>Check table</Button></div> : <form onSubmit={(event) => void submit(event)} className="space-y-5">
          <div><h2 className="text-xl font-semibold">{data.kind === "start" ? "Start your table visit" : "Join this table’s visit"}</h2><p className="mt-2 text-sm text-ink-soft">{data.kind === "start" ? "Tell us who is seated. Staff will confirm your table before you order." : "Staff will confirm you are part of the seated party. You will share its orders and bill."}</p></div>
          {(data.status === "declined" || data.status === "expired") && <p role="status" className="rounded-xl bg-warn-soft p-3 text-sm text-ink-soft">{data.note || (data.status === "expired" ? "Your request expired. Please request again." : "Your request was declined. Please speak to staff.")}</p>}
          <Field label="Your name"><TextInput value={name} onChange={setName} placeholder="Enter your name" maxLength={40} /></Field>
          {data.kind === "start" && <Field label={`Guests at the table (up to ${data.capacity})`}><input className="field" type="number" min={1} max={data.capacity} step={1} value={partySize} onChange={(event) => setPartySize(event.target.value)} required /></Field>}
          <Button type="submit" variant="primary" className="w-full" disabled={busy || !name.trim()}>{busy ? "Sending request…" : data.kind === "start" ? "Request to start visit" : "Request to join visit"}</Button>
          <p className="text-sm text-ink-faint">Scanning this QR does not reserve the table. Staff approval confirms your visit.</p>
        </form>}
        {(problem || (data && error)) && <p role="alert" className="mt-4 text-sm text-late">{problem || error}</p>}
      </section>
      <p className="mt-5 text-center text-sm text-ink-faint">One table QR, a fresh visit for every party.</p>
    </div>
  </main>;
}
