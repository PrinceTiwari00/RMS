import { BUSINESS_DAY_ROLLOVER_HOUR, shiftDate, stampToEpoch } from "@/domain/time";
import type { AttendanceDay, AttendanceStatus, TimeEntry } from "@/types";

export const ATTENDANCE_LABELS: Record<AttendanceStatus, string> = {
  on_time: "On time", late: "Late", early: "Left early", late_early: "Late & left early", absent: "Absent",
  working: "Working", on_break: "On break", scheduled: "Upcoming", not_arrived: "Not arrived",
  not_scheduled: "Not scheduled", unscheduled: "Unscheduled work",
};
export function validLocalStamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const epoch = stampToEpoch(value);
  return epoch !== null && new Date(epoch).toISOString().slice(0, 19).replace("T", " ") === value;
}
export function attendanceDate(stamp: string): string {
  return Number(stamp.slice(11, 13)) < BUSINESS_DAY_ROLLOVER_HOUR ? shiftDate(stamp.slice(0, 10), -1) : stamp.slice(0, 10);
}
export function attendanceWorkDate(stamp: string, shifts: { starts_at: string; ends_at: string }[]): string {
  const epoch = stampToEpoch(stamp)!;
  const match = shifts.filter((shift) => epoch >= stampToEpoch(shift.starts_at)! - 4 * 3600000 && epoch <= stampToEpoch(shift.ends_at)! + 4 * 3600000)
    .sort((a, b) => Math.abs(epoch - stampToEpoch(a.starts_at)!) - Math.abs(epoch - stampToEpoch(b.starts_at)!))[0];
  return attendanceDate(match?.starts_at ?? stamp);
}
export function minutesBetween(start: string, end: string): number {
  return Math.max(0, Math.floor(((stampToEpoch(end) ?? 0) - (stampToEpoch(start) ?? 0)) / 60000));
}
type DayFacts = Pick<AttendanceDay, "status" | "firstIn" | "lastOut" | "scheduledStart" | "scheduledEnd" | "scheduledHours" | "workedHours" | "overtimeHours" | "breakMinutes" | "lateMinutes" | "earlyMinutes" | "open" | "present" | "sources" | "edited">;
export function evaluateAttendance(entries: TimeEntry[], shifts: { starts_at: string; ends_at: string; break_minutes: number }[], now: string, grace: number): DayFacts {
  const sorted = [...entries].sort((a, b) => a.clockIn.localeCompare(b.clockIn));
  const schedule = [...shifts].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const firstIn = sorted[0]?.clockIn ?? null;
  const open = entries.some((entry) => entry.open);
  const onBreak = entries.some((entry) => entry.open && entry.breakStartedAt);
  const lastOut = open ? null : sorted.map((entry) => entry.clockOut).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  const scheduledStart = schedule[0]?.starts_at ?? null;
  const scheduledEnd = schedule.map((shift) => shift.ends_at).sort().at(-1) ?? null;
  const arrivalDelay = firstIn && scheduledStart ? (stampToEpoch(firstIn)! - stampToEpoch(scheduledStart)!) / 60000 : 0;
  const lateMinutes = arrivalDelay > grace ? Math.ceil(arrivalDelay) : 0;
  const earlyMinutes = lastOut && scheduledEnd && scheduledEnd <= now && lastOut < scheduledEnd ? minutesBetween(lastOut, scheduledEnd) : 0;
  let status: AttendanceStatus;
  if (!firstIn) status = !scheduledStart ? "not_scheduled" : scheduledEnd! <= now ? "absent" : scheduledStart > now ? "scheduled" : "not_arrived";
  else if (onBreak) status = "on_break";
  else if (open) status = "working";
  else if (!schedule.length) status = "unscheduled";
  else status = lateMinutes && earlyMinutes ? "late_early" : lateMinutes ? "late" : earlyMinutes ? "early" : "on_time";
  const workedHours = entries.reduce((sum, entry) => sum + (entry.open ? entry.liveHours : entry.regularHours + entry.overtimeHours), 0);
  return {
    status, firstIn, lastOut, scheduledStart, scheduledEnd,
    scheduledHours: roundHours(schedule.reduce((sum, shift) => sum + Math.max(0, minutesBetween(shift.starts_at, shift.ends_at) - shift.break_minutes) / 60, 0)),
    workedHours: roundHours(workedHours), overtimeHours: roundHours(Math.max(0, workedHours - 8)),
    breakMinutes: entries.reduce((sum, entry) => sum + entry.breakMinutes + (entry.breakStartedAt && entry.open ? minutesBetween(entry.breakStartedAt, now) : 0), 0),
    lateMinutes, earlyMinutes, open, present: Boolean(firstIn), sources: [...new Set(entries.map((entry) => entry.source))], edited: entries.some((entry) => entry.edited),
  };
}
export function roundHours(value: number) { return Math.round(value * 100) / 100; }
/** Quoted cells also neutralize spreadsheet formula injection in employee names. */
export function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return `"${(/^[\s]*[=+@-]/.test(text) ? "'" : "") + text.replaceAll('"', '""')}"`;
}
