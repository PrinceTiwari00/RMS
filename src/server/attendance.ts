import { all, get, run, tx, uuid } from "@/db/client";
import { attendanceDate, attendanceWorkDate, csvCell, evaluateAttendance, minutesBetween, roundHours } from "@/domain/attendance";
import { businessDateNow, dateRange, nowStamp, shiftDate } from "@/domain/time";
import { getTimeEntries, getTimeEntry } from "@/server/labor";
import { badRequest, conflict } from "@/server/errors";
import { audit } from "@/server/audit";
import { emitEvent } from "@/server/events";
import type { AttendanceDay, AttendancePersonSummary, AttendanceReport, SessionUser, TimeEntry } from "@/types";

export function attendancePreferences() {
  return { graceMinutes: Number(get<{ value: string }>("SELECT value FROM settings WHERE key='attendance_grace_minutes'")?.value ?? 5) };
}
export function saveAttendancePreferences(graceMinutes: number, actor: SessionUser) {
  if (!Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 120) throw badRequest("Grace period must be 0–120 minutes");
  run("INSERT INTO settings (key,value,updated_at) VALUES ('attendance_grace_minutes',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at", String(graceMinutes), nowStamp());
  audit(actor, "attendance.settings", "settings", "attendance_grace_minutes", `${graceMinutes} minutes`);
  return attendancePreferences();
}
export function attendanceRange(from: string, to: string) {
  for (const date of [from, to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw badRequest("Use valid dates in YYYY-MM-DD format");
  }
  if (to < from || Date.parse(to) - Date.parse(from) > 61 * 86400000) throw badRequest("Choose a date range of up to 62 days");
  return dateRange(from, to);
}
export function attendanceReport(from = businessDateNow(), to = from, employeeId?: string): AttendanceReport {
  const dates = attendanceRange(from, to);
  const now = nowStamp();
  const { graceMinutes } = attendancePreferences();
  const employees = all<{ id: string; name: string; initials: string; color: string; title: string; hire_date: string | null; is_active: number }>(
    `SELECT e.*,COALESCE(r.title,'Employee') AS title FROM employees e LEFT JOIN roles r ON r.id=e.role_id ${employeeId ? "WHERE e.id=?" : ""} ORDER BY e.name`, ...(employeeId ? [employeeId] : []),
  );
  const entries = getTimeEntries({ from, to, employeeId, limit: 25000 });
  const shifts = all<{ employee_id: string; starts_at: string; ends_at: string; break_minutes: number }>(
    "SELECT employee_id,starts_at,ends_at,break_minutes FROM shifts WHERE status IN ('published','completed') AND starts_at>=? AND starts_at<?", `${shiftDate(from, -1)} 00:00:00`, `${shiftDate(to, 2)} 00:00:00`,
  );
  // Even a device day needing reconciliation must not become a false absence.
  // These review rows are report-only; they do not create a second payroll entry.
  const rawGroups = new Map<string, { employeeId: string; date: string; punches: { stamp: string; kind: string }[] }>();
  for (const punch of all<{ employee_id: string; punched_at: string; kind: string }>("SELECT employee_id,punched_at,kind FROM attendance_punches WHERE source='device' AND employee_id IS NOT NULL AND punched_at>=? AND punched_at<? ORDER BY punched_at", `${shiftDate(from, -1)} 00:00:00`, `${shiftDate(to, 2)} 00:00:00`)) {
    if (employeeId && punch.employee_id !== employeeId) continue;
    const date = attendanceWorkDate(punch.punched_at, shifts.filter((shift) => shift.employee_id === punch.employee_id));
    if (date < from || date > to || entries.some((entry) => entry.employeeId === punch.employee_id && entry.businessDate === date)) continue;
    const key = `${punch.employee_id}:${date}`;
    const group = rawGroups.get(key) ?? { employeeId: punch.employee_id, date, punches: [] };
    if (!group.punches.some((record) => record.stamp === punch.punched_at)) group.punches.push({ stamp: punch.punched_at, kind: punch.kind });
    rawGroups.set(key, group);
  }
  for (const [id, group] of rawGroups) {
    const person = employees.find((employee) => employee.id === group.employeeId);
    if (!person) continue;
    const first = group.punches[0], last = group.punches.at(-1)!;
    const end = shifts.filter((shift) => shift.employee_id === person.id && attendanceDate(shift.starts_at) === group.date).map((shift) => shift.ends_at).sort().at(-1);
    const clockOut = group.punches.length > 1 && (last.kind === "out" || (end ? end <= now : group.date < businessDateNow())) ? last.stamp : null;
    const hours = clockOut ? minutesBetween(first.stamp, clockOut) / 60 : group.date === businessDateNow() ? minutesBetween(first.stamp, now) / 60 : 0;
    const review: TimeEntry = { id: `review:${id}`, employeeId: person.id, employeeName: person.name, initials: person.initials, color: person.color, roleTitle: person.title, clockIn: first.stamp, clockOut, breakMinutes: 0, regularHours: Math.min(hours, 8), overtimeHours: Math.max(0, hours - 8), hourlyRate: 0, businessDate: group.date, edited: false, editReason: null, editedBy: null, otApproved: false, grossPay: 0, burdened: 0, open: !clockOut, liveHours: roundHours(hours), source: "device-review", breakStartedAt: null };
    entries.push(review);
  }
  const rows: AttendanceDay[] = [];
  for (const employee of employees) for (const date of dates) {
    const punches = entries.filter((entry) => entry.employeeId === employee.id && (entry.businessDate ?? attendanceDate(entry.clockIn)) === date);
    const scheduled = shifts.filter((shift) => shift.employee_id === employee.id && attendanceDate(shift.starts_at) === date);
    if ((!employee.is_active || (employee.hire_date && date < employee.hire_date)) && !punches.length && !scheduled.length) continue;
    rows.push({ employeeId: employee.id, employeeName: employee.name, roleTitle: employee.title, initials: employee.initials, color: employee.color, date, entries: punches, ...evaluateAttendance(punches, scheduled, now, graceMinutes) });
  }
  const people: AttendancePersonSummary[] = employees.map((employee) => {
    const own = rows.filter((row) => row.employeeId === employee.id);
    return { employeeId: employee.id, employeeName: employee.name, roleTitle: employee.title,
      scheduledDays: own.filter((row) => row.scheduledStart).length, presentDays: own.filter((row) => row.present).length,
      absentDays: own.filter((row) => row.status === "absent").length, lateDays: own.filter((row) => row.lateMinutes > 0).length,
      earlyDays: own.filter((row) => row.earlyMinutes > 0).length, lateMinutes: own.reduce((sum, row) => sum + row.lateMinutes, 0),
      earlyMinutes: own.reduce((sum, row) => sum + row.earlyMinutes, 0), workedHours: roundHours(own.reduce((sum, row) => sum + row.workedHours, 0)),
      overtimeHours: roundHours(own.reduce((sum, row) => sum + row.overtimeHours, 0)), openEntries: own.filter((row) => row.open).length };
  }).filter((person) => rows.some((row) => row.employeeId === person.employeeId));
  return { from, to, now, graceMinutes, rows, people, summary: {
    present: rows.filter((row) => row.present).length, absent: rows.filter((row) => row.status === "absent").length,
    late: rows.filter((row) => row.lateMinutes > 0).length, early: rows.filter((row) => row.earlyMinutes > 0).length,
    working: rows.filter((row) => row.open).length, onBreak: rows.filter((row) => row.status === "on_break").length,
    expected: rows.filter((row) => row.scheduledStart).length, hours: roundHours(rows.reduce((sum, row) => sum + row.workedHours, 0)),
  } };
}
export function myAttendance(user: SessionUser, from = businessDateNow(), to = from) {
  const current = getTimeEntries({ employeeId: user.id, openOnly: true })[0] ?? null;
  return { ...attendanceReport(from, to, user.id), current };
}
export function punchBreak(user: SessionUser, action: "start" | "end") {
  const entryId = tx(() => {
    const entry = getTimeEntries({ employeeId: user.id, openOnly: true })[0];
    if (!entry) throw badRequest("Clock in before starting a break");
    const stamp = nowStamp();
    if (action === "start") {
      if (entry.breakStartedAt) throw conflict("Your break has already started");
      run("UPDATE time_entries SET break_started_at=?,source=CASE WHEN source='device' THEN 'mixed' ELSE source END WHERE id=? AND clock_out IS NULL AND break_started_at IS NULL", stamp, entry.id);
    } else {
      if (!entry.breakStartedAt) throw conflict("You are not on a break");
      run("UPDATE time_entries SET break_minutes=break_minutes+?,break_started_at=NULL WHERE id=? AND clock_out IS NULL", minutesBetween(entry.breakStartedAt, stamp), entry.id);
    }
    run("INSERT INTO attendance_punches (id,employee_id,source,kind,punched_at,event_key,received_at) VALUES (?,?,?,?,?,?,?)", uuid(), user.id, "pin", `break_${action}`, stamp, uuid(), stamp);
    audit(user, `attendance.break.${action}`, "time_entry", entry.id, stamp);
    return entry.id;
  });
  emitEvent("attendance.updated");
  return getTimeEntry(entryId);
}
export function attendanceCsv(report: AttendanceReport, monthly: boolean) {
  const rows: unknown[][] = monthly
    ? [["Employee", "Role", "Scheduled days", "Present days", "Absent days", "Late days", "Late minutes", "Early days", "Early minutes", "Net hours", "Overtime hours", "Open shifts"], ...report.people.map((person) => [person.employeeName, person.roleTitle, person.scheduledDays, person.presentDays, person.absentDays, person.lateDays, person.lateMinutes, person.earlyDays, person.earlyMinutes, person.workedHours, person.overtimeHours, person.openEntries])]
    : [["Date", "Employee", "Role", "Status", "Clock in", "Clock out", "Scheduled start", "Scheduled end", "Late minutes", "Early minutes", "Net hours", "Break minutes", "Source", "Corrected"], ...report.rows.map((row) => [row.date, row.employeeName, row.roleTitle, row.status, row.firstIn, row.lastOut, row.scheduledStart, row.scheduledEnd, row.lateMinutes, row.earlyMinutes, row.workedHours, row.breakMinutes, row.sources.join(" + "), row.edited ? "Yes" : "No"])];
  return "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
