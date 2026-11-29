"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { Button, Card, Chip, toast } from "@/components/ui";
import type { TableVisitRequest } from "@/types";

export function VisitApprovalQueue() {
  const { allowed, refresh, state } = useStore();
  const enabled = Boolean(state?.tenant) && allowed("host.seat");
  const { data, error, reload } = usePoll<{ requests: TableVisitRequest[] }>("visit-requests", { enabled, interval: 4000 });
  const [busy, setBusy] = useState<string | null>(null);
  useLiveEvents((event) => { if (event.type === "floor.updated" || event.type === "session.updated") void reload(); }, { enabled });
  if (!enabled || (!error && !data?.requests.length)) return null;
  async function decide(id: string, action: "approve" | "decline") {
    if (busy) return;
    setBusy(id);
    try {
      await api.post(`visit-requests/${id}/${action}`);
      toast(action === "approve" ? "Visit approved. The guest can now order." : "Visit request declined.", action === "approve" ? "ok" : "neutral");
      await reload();
      await refresh();
    } catch (caught) { toast(errorMessage(caught), "late"); await reload(); }
    finally { setBusy(null); }
  }
  return <Card title="Table visit requests" subtitle="Confirm the guests are at the table before approving. Joining guests share the current party’s bill." icon="qr" className="border-brand-200" action={<Chip tone="brand">{data?.requests.length ?? 0} waiting</Chip>}>
    {error && <div role="alert" className="mb-3 text-sm text-late">Could not update requests: {error} <button type="button" onClick={() => void reload()} className="font-bold underline">Retry</button></div>}
    <div className="grid gap-3 lg:grid-cols-2">{data?.requests.map((request) => <div key={request.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rule bg-paper/50 p-4">
      <div><p className="text-base font-bold">{request.tableLabel} · {request.guestName}</p><p className="mt-1 text-sm text-ink-soft">{request.kind === "start" ? `New party · ${request.partySize} guest${request.partySize === 1 ? "" : "s"}` : "Request to join the seated party"}</p></div>
      <div className="flex gap-2"><Button disabled={Boolean(busy)} onClick={() => void decide(request.id, "decline")}>Decline</Button><Button variant="primary" disabled={Boolean(busy)} onClick={() => void decide(request.id, "approve")}>{busy === request.id ? "Saving…" : request.kind === "start" ? "Approve & seat" : "Approve join"}</Button></div>
    </div>)}</div>
  </Card>;
}
