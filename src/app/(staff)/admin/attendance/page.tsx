"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, errorMessage, qs } from "@/lib/api";
import { useLiveEvents, usePoll, useStore } from "@/lib/store";
import { Button, Card, Empty, Field, Icon, TextInput, toast } from "@/components/ui";
import { AttendanceStats, AttendanceTable, monthPeriod } from "@/components/attendance/AttendanceTable";
import { DeviceSettings } from "@/components/attendance/DeviceSettings";
import { ATTENDANCE_LABELS } from "@/domain/attendance";
import { businessDateNow } from "@/domain/time";
import type { AttendanceReport } from "@/types";

type Tab = "daily" | "monthly" | "devices" | "punches";
interface RawPunch { id: string; punchedAt: string; source: string; kind: string; deviceUserId: string | null; employeeName: string | null; deviceName: string | null }
export default function AttendancePage() {
  const { allowed, state } = useStore();
  const enabled = Boolean(state?.user.id) && allowed("admin.timeclock");
  const [tab, setTab] = useState<Tab>("daily");
  const [date, setDate] = useState(businessDateNow());
  const [month, setMonth] = useState(businessDateNow().slice(0, 7));
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [grace, setGrace] = useState("5");
  const [busy, setBusy] = useState(false);
  const period = tab === "monthly" ? monthPeriod(month) : { from: date, to: date };
  const { data, error, reload } = usePoll<AttendanceReport>(`attendance${qs(period)}`, { enabled: enabled && (tab === "daily" || tab === "monthly"), interval: 10000, keepPrevious: false });
  const raw = usePoll<{ punches: RawPunch[] }>(`attendance/punches${qs(period)}`, { enabled: enabled && tab === "punches", interval: 10000, keepPrevious: false });
  useEffect(() => { if (data) setGrace(String(data.graceMinutes)); }, [data?.graceMinutes]);
  useLiveEvents((event) => { if (event.type === "attendance.updated") { void reload(); void raw.reload(); } }, { enabled });
  if (state && !enabled) return <div className="p-8"><Empty title="Attendance management requires timesheet permission" hint="You can still clock in and view your own attendance." icon="lock" /><Link href="/attendance" className="btn btn-primary">My attendance</Link></div>;
  const needle = search.toLowerCase().trim();
  const rows = data?.rows.filter((row) => `${row.employeeName} ${row.roleTitle}`.toLowerCase().includes(needle) && (!status || row.status === status)) ?? [];
  return <div className="mx-auto max-w-[1600px] space-y-6 p-4 sm:p-6 xl:p-8">
    <header className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-sm font-semibold text-brand-600">Team & shifts</p><h1 className="mt-1 text-3xl font-bold tracking-tight">Employee attendance</h1><p className="mt-2 max-w-2xl text-base text-ink-soft">A clear record of who is working, who arrived late, and which shifts need attention.</p></div><div className="flex flex-wrap gap-2"><Link href="/attendance" className="btn btn-ghost bg-white">My clock-in</Link><Link href="/admin/timeclock" className="btn btn-ghost bg-white">Punches & corrections</Link>{allowed("admin.schedule") && <Link href="/admin/schedule" className="btn btn-primary"><Icon name="schedule" className="size-4" />Shift schedule</Link>}</div></header>
    <nav aria-label="Attendance views" className="flex flex-wrap gap-2">{([["daily", "Daily attendance"], ["monthly", "Monthly report"], ["devices", "Device & sync"], ["punches", "Punch ledger"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={tab === value} onClick={() => { setTab(value); setStatus(""); }} className={`btn ${tab === value ? "btn-primary" : "btn-ghost bg-white"}`}>{label}</button>)}</nav>
    {tab === "devices" ? <DeviceSettings /> : <>
      <div className="flex flex-wrap items-end gap-4"><Field label={tab === "monthly" ? "Month" : "Business date"}><input className="field" type={tab === "monthly" ? "month" : "date"} value={tab === "monthly" ? month : date} onChange={(event) => { if (event.target.value) { if (tab === "monthly") setMonth(event.target.value); else setDate(event.target.value); } }} /></Field><Field label="Search employees"><TextInput value={search} onChange={setSearch} placeholder="Name or role" /></Field>
        {tab === "daily" && <Field label="Status"><select className="field" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option>{Object.entries(ATTENDANCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>}
        {tab !== "punches" && <a className="btn btn-ghost bg-white sm:ml-auto" href={`/api/attendance/export${qs({ ...period, view: tab })}`} download><Icon name="report" className="size-4" />Export all records (CSV)</a>}
      </div>
      {(error || raw.error) && <p role="alert" className="rounded-xl bg-late-soft p-4 text-sm text-late">{tab === "punches" ? raw.error : error} <button type="button" className="font-bold underline" onClick={() => { void reload(); void raw.reload(); }}>Retry</button></p>}
      {tab === "punches" ? <Card title="Original attendance punches" subtitle="PIN punches and terminal records are retained separately from corrected timesheets." icon="receipt">
        {raw.data?.punches.length ? <div className="overflow-x-auto"><table className="grid-table"><thead><tr>{["Time", "Employee", "Source", "Punch", "Device ID"].map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>{raw.data.punches.filter((row) => `${row.employeeName ?? "unmapped"} ${row.deviceUserId ?? ""}`.toLowerCase().includes(needle)).map((row) => <tr key={row.id}><td className="tnum whitespace-nowrap">{row.punchedAt}</td><td className="font-semibold">{row.employeeName ?? "Not mapped yet"}</td><td>{row.deviceName || row.source}</td><td>{row.kind.replaceAll("_", " ")}</td><td>{row.deviceUserId ?? "—"}</td></tr>)}</tbody></table></div> : <Empty title="No punches recorded for this calendar date" hint="Clock in with a PIN or sync the configured ZKTeco terminal." icon="clock" />}
      </Card> : data ? <>
        <AttendanceStats summary={data.summary} />
        {tab === "daily" ? <Card pad={false} className="overflow-hidden"><AttendanceTable rows={rows} /></Card> : <Card title="Monthly employee summary" subtitle={`${period.from} to ${period.to} · Working days follow each employee’s published shifts.`} icon="report">
          <div className="overflow-x-auto"><table className="grid-table"><thead><tr>{["Employee", "Scheduled", "Present", "Absent", "Late", "Early", "Net hours", "Overtime", "Open shifts"].map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>{data.people.filter((person) => `${person.employeeName} ${person.roleTitle}`.toLowerCase().includes(needle)).map((person) => <tr key={person.employeeId}><td><p className="font-semibold">{person.employeeName}</p><p className="text-caption text-ink-faint">{person.roleTitle}</p></td><td>{person.scheduledDays}</td><td>{person.presentDays}</td><td className={person.absentDays ? "font-semibold text-late" : ""}>{person.absentDays}</td><td>{person.lateDays}<p className="text-caption text-ink-faint">{person.lateMinutes}m</p></td><td>{person.earlyDays}<p className="text-caption text-ink-faint">{person.earlyMinutes}m</p></td><td className="tnum font-semibold">{person.workedHours.toFixed(2)}</td><td className="tnum">{person.overtimeHours.toFixed(2)}h</td><td>{person.openEntries}</td></tr>)}</tbody></table></div>
        </Card>}
        <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-rule bg-white p-5"><p className="max-w-2xl text-sm leading-relaxed text-ink-soft">Only published or completed shifts create expected workdays. Future shifts are never counted as absent. Hours exclude recorded breaks; open shifts remain visible for review. Business dates roll over at 04:00 restaurant time.</p><form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (busy) return; setBusy(true); void api.patch("attendance/settings", { graceMinutes: Number(grace) }).then(async () => { await reload(); toast("Attendance grace period saved.", "ok"); }).catch((caught) => toast(errorMessage(caught), "late")).finally(() => setBusy(false)); }}><Field label="Arrival grace (minutes)"><TextInput value={grace} onChange={setGrace} type="number" min={0} className="max-w-28" /></Field><Button type="submit" disabled={busy}>Save</Button></form></div>
      </> : !error && <p className="text-sm text-ink-soft">Loading attendance…</p>}
    </>}
  </div>;
}
