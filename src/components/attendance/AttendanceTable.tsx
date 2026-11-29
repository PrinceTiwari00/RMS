"use client";
import { ATTENDANCE_LABELS } from "@/domain/attendance";
import { formatClock } from "@/domain/time";
import { Avatar, Chip, Empty, type Tone } from "@/components/ui";
import type { AttendanceDay, AttendanceReport } from "@/types";

export function AttendanceStats({ summary }: { summary: AttendanceReport["summary"] }) {
  return <div className="grid grid-cols-2 gap-3 xl:grid-cols-6">{[
    ["Present", summary.present], ["Open shifts", summary.working], ["On break", summary.onBreak], ["Late", summary.late], ["Absent", summary.absent], ["Net hours", summary.hours.toFixed(2)],
  ].map(([label, value]) => <div className="card p-4 sm:p-5" key={label}><p className="text-sm text-ink-soft">{label}</p><p className="tnum mt-2 text-3xl font-bold tracking-tight">{value}</p></div>)}</div>;
}
export function AttendanceTable({ rows, personal = false }: { rows: AttendanceDay[]; personal?: boolean }) {
  if (!rows.length) return <Empty title="No attendance matches these filters" hint="Publish shifts in the scheduler to track expected attendance." icon="clock" />;
  return <div className="overflow-x-auto"><table className="grid-table"><thead><tr>{[personal ? "Date" : "Employee", "Published shift", "Clock in", "Clock out", "Status", "Net hours", "Source"].map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>{rows.map((row) => <tr key={`${row.employeeId}:${row.date}`}>
    <td>{personal ? <span className="font-semibold">{row.date}</span> : <div className="flex items-center gap-3"><Avatar name={row.employeeName} initials={row.initials} color={row.color} size={36} /><div><p className="font-semibold">{row.employeeName}</p><p className="text-caption text-ink-faint">{row.roleTitle}</p></div></div>}</td>
    <td><p className="whitespace-nowrap">{row.scheduledStart ? `${formatClock(row.scheduledStart)} – ${formatClock(row.scheduledEnd)}` : "Not scheduled"}</p>{row.scheduledStart && row.scheduledEnd?.slice(0, 10) !== row.scheduledStart.slice(0, 10) && <p className="text-caption text-ink-faint">Ends next day</p>}</td>
    <td className="tnum whitespace-nowrap font-semibold">{row.firstIn ? formatClock(row.firstIn) : "—"}{row.lateMinutes > 0 && <p className="text-caption font-normal text-late">{row.lateMinutes}m late</p>}</td>
    <td className="tnum whitespace-nowrap">{row.lastOut ? formatClock(row.lastOut) : row.open ? "Open shift" : "—"}{row.earlyMinutes > 0 && <p className="text-caption text-ember-600">{row.earlyMinutes}m early</p>}</td>
    <td><Chip tone={tone(row)}>{ATTENDANCE_LABELS[row.status]}</Chip>{row.edited && <p className="mt-1 text-caption text-ink-faint">Manager corrected</p>}</td>
    <td className="tnum font-semibold">{row.workedHours.toFixed(2)}<p className="text-caption font-normal text-ink-faint">{row.breakMinutes}m break</p></td>
    <td className="text-xs text-ink-soft">{row.sources.join(" + ") || "—"}{row.sources.includes("device-review") && <p className="text-caption text-warn">Needs review</p>}</td>
  </tr>)}</tbody></table></div>;
}
function tone(row: AttendanceDay): Tone {
  if (row.status === "absent" || row.lateMinutes) return "late";
  if (row.earlyMinutes || row.status === "not_arrived") return "warn";
  if (row.status === "working" || row.status === "on_time") return "ok";
  if (row.status === "on_break") return "info";
  return "neutral";
}
export function monthPeriod(month: string) {
  const [year, number] = month.split("-").map(Number);
  const end = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${end}` };
}
