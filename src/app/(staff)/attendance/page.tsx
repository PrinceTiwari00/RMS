"use client";
import { useRef, useState } from "react";
import { api, errorMessage, qs } from "@/lib/api";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { Button, Card, Chip, Field, Icon, TextInput, toast } from "@/components/ui";
import { AttendanceStats, AttendanceTable, monthPeriod } from "@/components/attendance/AttendanceTable";
import { businessDateNow, formatClock } from "@/domain/time";
import type { AttendanceReport, TimeEntry } from "@/types";

export default function MyAttendancePage() {
  const { state, refresh } = useStore();
  const [month, setMonth] = useState(businessDateNow().slice(0, 7));
  const { data, error, reload } = usePoll<AttendanceReport & { current: TimeEntry | null }>(`attendance/me${qs(monthPeriod(month))}`, { enabled: Boolean(state?.user.id), interval: 10000, keepPrevious: false });
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useLiveEvents((event) => { if (event.type === "attendance.updated") void reload(); }, { enabled: Boolean(state?.tenant) });
  async function punch(action: "in" | "out" | "break-start" | "break-end") {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try {
      if (action === "in" || action === "out") await api.post(`timeclock/clock-${action}`, {});
      else await api.post("attendance/me/break", { action: action === "break-start" ? "start" : "end" });
      await reload(); await refresh();
      toast(action === "in" ? "Clocked in. Attendance recorded." : action === "out" ? "Clocked out. Shift complete." : action === "break-start" ? "Break started." : "Break ended.", "ok");
    } catch (caught) { toast(errorMessage(caught), "late"); }
    finally { lock.current = false; setBusy(false); }
  }
  const current = data?.current;
  return <div className="mx-auto max-w-[1400px] space-y-6 p-4 sm:p-6 xl:p-8">
    <header><p className="text-sm font-semibold text-brand-600">Your workday</p><h1 className="mt-1 text-3xl font-bold tracking-tight">My attendance</h1><p className="mt-2 text-base text-ink-soft">Clock in, take a break, and check your recorded shifts.</p></header>
    {error && <div role="alert" className="rounded-xl bg-late-soft p-4 text-sm text-late">{error} <Button onClick={() => void reload()}>Retry</Button></div>}
    <Card title={state?.user.name ?? "Your attendance"} icon="clock" action={<Chip tone={current ? current.breakStartedAt ? "info" : "ok" : "neutral"} dot>{current ? current.breakStartedAt ? "On break" : "Clocked in" : "Clocked out"}</Chip>}>
      <div className="flex flex-wrap items-center justify-between gap-5"><div><p className="text-base text-ink-soft">{current ? `Shift started ${current.clockIn.slice(0, 10)} at ${formatClock(current.clockIn)}` : "Ready to start your shift?"}</p><p className="tnum mt-2 text-3xl font-bold">{current ? `${current.liveHours.toFixed(2)} hours` : "No active shift"}</p><p className="mt-2 text-sm text-ink-faint">{current ? `${current.breakMinutes} completed break minutes · ${current.source} attendance` : "Signing out of the terminal does not clock you out. End your shift here before leaving."}</p></div>
        <div className="flex flex-wrap gap-3">{!current ? <Button variant="primary" disabled={busy || !data} onClick={() => void punch("in")}><Icon name="clock" className="size-5" />Clock in</Button> : <><Button disabled={busy} onClick={() => void punch(current.breakStartedAt ? "break-end" : "break-start")}>{current.breakStartedAt ? "End break" : "Start break"}</Button><Button variant="primary" disabled={busy} onClick={() => void punch("out")}><Icon name="logout" className="size-5" />Clock out</Button></>}</div>
      </div>
      {current && current.businessDate !== businessDateNow() && <p className="mt-4 rounded-xl bg-warn-soft p-3 text-sm text-ink-soft">This shift began on an earlier business day. If a clock-out was missed, ask a manager to correct the entry.</p>}
    </Card>
    <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-xl font-semibold">Your monthly record</h2><p className="mt-1 text-sm text-ink-faint">Published shifts set expected attendance. Unscheduled days and future shifts are not absences.</p></div><Field label="Month"><input className="field" type="month" value={month} onChange={(event) => event.target.value && setMonth(event.target.value)} /></Field></div>
    {data ? <><AttendanceStats summary={data.summary} /><Card pad={false}><AttendanceTable rows={data.rows.filter((row) => row.present || row.scheduledStart).sort((a, b) => b.date.localeCompare(a.date))} personal /></Card></> : !error && <p className="text-sm text-ink-soft">Loading attendance…</p>}
  </div>;
}
