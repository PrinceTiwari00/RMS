import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { all, get, resetConnection, run, scalar } from "@/db/client";
import { seedIfEmpty } from "@/db/seed";
import { getStaff, signInWithPin } from "@/server/staff";
import { closeTimeEntry, editTimeEntry, getTimeEntries, getTimeEntry, openTimeEntry, createShift, moveShift, getShift } from "@/server/labor";
import { attendanceCsv, attendanceRange, attendanceReport, myAttendance, punchBreak } from "@/server/attendance";
import { attendanceDate, csvCell, validLocalStamp } from "@/domain/attendance";
import { attendanceDevices, importDeviceData, mapDeviceEmployee, saveAttendanceDevice } from "@/server/attendance-devices";
import { dispatch } from "@/server/router";
import { normalizeDevicePunch, validateDeviceAddress, zkAuthPayload } from "@/server/zk-device";
import type { SessionUser } from "@/types";
import "@/server/routes/attendance";
import "@/server/routes/labor";

process.env.RMS_DB_PATH = ":memory:";
let manager: SessionUser, employee: SessionUser;
beforeEach(() => {
  resetConnection(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-26T12:15:00Z"));
  seedIfEmpty();
  run("DELETE FROM attendance_punches"); run("DELETE FROM time_entries"); run("DELETE FROM shifts");
  manager = signInWithPin("1357", false).user;
  const person = getStaff().find((member) => member.role === "server")!;
  employee = { id: person.id, name: person.name, initials: person.initials, color: person.color, role: person.role, roleTitle: person.roleTitle, permissions: person.permissions ?? [] };
});
afterAll(() => { vi.useRealTimers(); resetConnection(); });
function shift(date = "2026-11-26", starts = "09:00", ends = "17:00") {
  const scheduled = createShift({ employeeId: employee.id, date, starts, ends, breakMinutes: 0 }, manager);
  run("UPDATE shifts SET status='published' WHERE id=?", scheduled.id);
  return scheduled;
}
function device() { return saveAttendanceDevice({ name: "Front door", ip: "192.168.1.110", port: 4370, commKey: "12345", enabled: true, autoSync: false, intervalSeconds: 60 }, manager); }
function punch(stamp: string, userId = "7") { return { deviceUserId: userId, recordTime: stamp }; }
async function api(method: string, path: string, user: SessionUser | null, body: Record<string, unknown> = {}, query = new URLSearchParams()) {
  const result = await dispatch({ method, segments: path.split("/"), query, body, user });
  if (result.kind === "no-match") throw new Error(`Missing route ${path}`);
  return { status: result.response.status, data: await result.response.json() };
}
describe("RMS attendance", () => {
  it("records PIN punches once and keeps them when a manager corrects a timesheet", () => {
    const id = openTimeEntry(employee.id, 22000, "2026-11-26 09:00:00");
    expect(() => openTimeEntry(employee.id, 22000)).toThrow(/already clocked/);
    closeTimeEntry(id, employee, "2026-11-26 17:00:00");
    const raw = all("SELECT * FROM attendance_punches ORDER BY punched_at");
    expect(raw).toHaveLength(2);
    const corrected = editTimeEntry(id, { clockOut: "2026-11-26 16:30:00" }, "Corrected missed departure", manager);
    expect(corrected.edited).toBe(true);
    expect(corrected.regularHours).toBe(7.5);
    expect(all("SELECT * FROM attendance_punches ORDER BY punched_at")).toEqual(raw);
  });
  it("tracks live breaks, excludes them from work, and settles an active break on clock-out", () => {
    const id = openTimeEntry(employee.id, 22000, "2026-11-26 17:00:00");
    punchBreak(employee, "start");
    expect(() => punchBreak(employee, "start")).toThrow(/already started/);
    vi.setSystemTime(new Date("2026-11-26T12:35:00Z"));
    expect(getTimeEntry(id)?.liveHours).toBe(1);
    const closed = closeTimeEntry(id, employee);
    expect(closed.breakMinutes).toBe(20);
    expect(closed.breakStartedAt).toBeNull();
    expect(closed.regularHours).toBe(1);
    expect(() => punchBreak(employee, "end")).toThrow(/Clock in/);
  });
  it("assigns pre-04:00 punches to the previous business day", () => {
    expect(attendanceDate("2026-11-26 02:15:00")).toBe("2026-11-25");
    const id = openTimeEntry(employee.id, 22000, "2026-11-26 02:15:00");
    expect(getTimeEntry(id)?.businessDate).toBe("2026-11-25");
  });
  it("marks late/early arrivals against published shifts and honors grace at second precision", () => {
    shift();
    const id = openTimeEntry(employee.id, 22000, "2026-11-26 09:05:01");
    closeTimeEntry(id, employee, "2026-11-26 16:45:00");
    const row = attendanceReport().rows.find((record) => record.employeeId === employee.id)!;
    expect(row.status).toBe("late_early"); expect(row.lateMinutes).toBe(6); expect(row.earlyMinutes).toBe(15);
  });
  it("never counts future, draft, off-day or pre-hire dates as absences", () => {
    shift("2026-11-27");
    createShift({ employeeId: employee.id, date: "2026-11-26", starts: "09:00", ends: "17:00" }, manager);
    expect(attendanceReport("2026-11-26", "2026-11-27").summary.absent).toBe(0);
    expect(attendanceReport().rows.find((record) => record.employeeId === employee.id)?.status).toBe("not_scheduled");
    expect(attendanceReport("2026-11-27").rows.find((record) => record.employeeId === employee.id)?.status).toBe("scheduled");
    run("UPDATE employees SET hire_date='2026-12-01' WHERE id=?", employee.id);
    run("DELETE FROM shifts");
    expect(attendanceReport().rows.some((record) => record.employeeId === employee.id)).toBe(false);
  });
  it("counts a missed published shift only after it finishes", () => {
    shift();
    expect(attendanceReport().rows.find((record) => record.employeeId === employee.id)?.status).toBe("absent");
    vi.setSystemTime(new Date("2026-11-26T05:15:00Z"));
    expect(attendanceReport().rows.find((record) => record.employeeId === employee.id)?.status).toBe("not_arrived");
    expect(attendanceReport().summary.absent).toBe(0);
  });
  it("keeps device keys encrypted and out of responses and audit details", () => {
    const saved = device();
    expect(saved.hasKey).toBe(true);
    expect(JSON.stringify(attendanceDevices())).not.toContain("12345");
    expect(get<{ encrypted_key: string }>("SELECT encrypted_key FROM attendance_devices WHERE id=?", saved.id)?.encrypted_key).not.toBe("12345");
    expect(JSON.stringify(all("SELECT detail FROM audit_log WHERE action='attendance.device.save'"))).not.toContain("12345");
  });
  it("stores unmapped device punches, maps them later, and ignores repeat downloads", () => {
    const saved = device();
    const records = [punch("2026-11-25 09:00:00"), punch("2026-11-25 17:00:00")];
    expect(importDeviceData(saved.id, records).inserted).toBe(2);
    expect(attendanceDevices()[0].unmappedPunches).toBe(2);
    expect(getTimeEntries({ employeeId: employee.id })).toHaveLength(0);
    mapDeviceEmployee(saved.id, "7", employee.id, manager);
    expect(attendanceDevices()[0].unmappedPunches).toBe(0);
    const entries = getTimeEntries({ employeeId: employee.id });
    expect(entries).toHaveLength(1); expect(entries[0].source).toBe("device"); expect(entries[0].regularHours).toBe(8);
    expect(importDeviceData(saved.id, records)).toMatchObject({ inserted: 0, duplicate: 2 });
    expect(getTimeEntries({ employeeId: employee.id })).toHaveLength(1);
  });
  it("does not overwrite PIN attendance or double-count work when device records arrive", () => {
    const id = openTimeEntry(employee.id, 22000, "2026-11-26 09:00:00");
    closeTimeEntry(id, employee, "2026-11-26 17:00:00");
    const saved = device();
    importDeviceData(saved.id, [], [{ userId: "7", name: "Staff" }]);
    mapDeviceEmployee(saved.id, "7", employee.id, manager);
    const result = importDeviceData(saved.id, [punch("2026-11-26 08:55:00"), punch("2026-11-26 17:05:00")]);
    expect(result.review).toBe(1);
    expect(getTimeEntries({ employeeId: employee.id })).toHaveLength(1);
    expect(getTimeEntry(id)?.clockIn).toBe("2026-11-26 09:00:00");
    expect(attendanceReport().people.find((person) => person.employeeId === employee.id)?.workedHours).toBe(8);
  });
  it("preserves manager corrections during later syncs", () => {
    const saved = device();
    const records = [punch("2026-11-25 09:00:00"), punch("2026-11-25 17:00:00")];
    importDeviceData(saved.id, records); mapDeviceEmployee(saved.id, "7", employee.id, manager);
    const entry = getTimeEntries({ employeeId: employee.id })[0];
    editTimeEntry(entry.id, { clockOut: "2026-11-25 16:00:00" }, "Verified early departure", manager);
    expect(importDeviceData(saved.id, records).review).toBe(1);
    expect(getTimeEntry(entry.id)?.clockOut).toBe("2026-11-25 16:00:00");
  });
  it("groups overnight device punches into the starting shift even after 04:00", () => {
    shift("2026-11-25", "22:00", "06:00");
    const saved = device();
    importDeviceData(saved.id, [punch("2026-11-25 21:58:00"), punch("2026-11-26 06:05:00")]);
    mapDeviceEmployee(saved.id, "7", employee.id, manager);
    const entries = getTimeEntries({ employeeId: employee.id });
    expect(entries).toHaveLength(1); expect(entries[0].businessDate).toBe("2026-11-25"); expect(entries[0].clockOut).toBe("2026-11-26 06:05:00");
    expect(attendanceReport("2026-11-25").rows.find((record) => record.employeeId === employee.id)?.status).toBe("on_time");
  });
  it("exposes only personal attendance to ordinary staff and rejects manager-only endpoints", async () => {
    openTimeEntry(employee.id, 22000, "2026-11-26 09:00:00"); openTimeEntry(manager.id, 45000, "2026-11-26 10:00:00");
    const mine = await api("GET", "attendance/me", employee, {}, new URLSearchParams({ employeeId: manager.id }));
    expect(mine.status).toBe(200); expect(mine.data.rows.every((record: { employeeId: string }) => record.employeeId === employee.id)).toBe(true);
    expect((await api("GET", "attendance", employee)).status).toBe(403);
    expect((await api("GET", "attendance/devices", employee)).status).toBe(403);
    expect((await api("GET", "attendance/me", null)).status).toBe(401);
    expect((await api("POST", "timeclock/clock-out", employee, { employeeId: manager.id })).status).toBe(403);
  });
  it("shows a raw device day needing reconciliation as present rather than absent", () => {
    openTimeEntry(employee.id, 22000, "2026-11-25 09:00:00");
    shift();
    const saved = device();
    importDeviceData(saved.id, [punch("2026-11-26 09:00:00")]);
    mapDeviceEmployee(saved.id, "7", employee.id, manager);
    const row = attendanceReport().rows.find((record) => record.employeeId === employee.id)!;
    expect(row.present).toBe(true); expect(row.sources).toContain("device-review");
    expect(attendanceReport().summary.absent).toBe(0);
    expect(getTimeEntries({ employeeId: employee.id })).toHaveLength(1);
  });
  it("preserves overnight duration when moving a shift and rejects overlaps across midnight", () => {
    const scheduled = shift("2026-11-25", "22:00", "06:00");
    expect(() => createShift({ employeeId: employee.id, date: "2026-11-26", starts: "05:00", ends: "09:00" }, manager)).toThrow(/overlap/);
    moveShift(scheduled.id, "2026-11-27", "23:00", manager);
    const moved = getShift(scheduled.id)!;
    expect(moved.startsAt).toBe("2026-11-27 23:00:00"); expect(moved.endsAt).toBe("2026-11-28 07:00:00");
  });
  it("retains invalid/future record counts and prevents historical ID reassignment", () => {
    const saved = device();
    expect(importDeviceData(saved.id, [punch("bad"), punch("2027-01-01 09:00:00")]).invalid).toBe(2);
    importDeviceData(saved.id, [punch("2026-11-25 09:00:00")]); mapDeviceEmployee(saved.id, "7", employee.id, manager);
    expect(() => mapDeviceEmployee(saved.id, "7", manager.id, manager)).toThrow(/history/);
    expect(get<{ employee_id: string }>("SELECT employee_id FROM attendance_punches WHERE device_id=?", saved.id)?.employee_id).toBe(employee.id);
  });
  it("rejects malformed or overlapping corrections and neutralizes CSV formula cells", () => {
    const first = openTimeEntry(employee.id, 22000, "2026-11-26 09:00:00"); closeTimeEntry(first, employee, "2026-11-26 12:00:00");
    const second = openTimeEntry(employee.id, 22000, "2026-11-26 13:00:00"); closeTimeEntry(second, employee, "2026-11-26 17:00:00");
    expect(() => editTimeEntry(first, { clockOut: "2026-11-26 14:00:00" }, "Overlap", manager)).toThrow(/overlap/);
    expect(() => editTimeEntry(first, { clockIn: "2026-02-31 09:00:00" }, "Invalid", manager)).toThrow(/valid/);
    expect(() => closeTimeEntry(openTimeEntry(employee.id, 22000), employee, "invalid")).toThrow(/valid/);
    expect(validLocalStamp("2026-02-31 09:00:00")).toBe(false);
    expect(() => attendanceRange("2026-01-01", "2026-12-31")).toThrow(/62/);
    expect(csvCell("=HYPERLINK(1)")).toBe('"\'=HYPERLINK(1)"');
    expect(attendanceCsv(attendanceReport(), true)).toContain("Present days");
  });
  it("validates device addresses and normalizes the actual node-zklib record shape", () => {
    for (const ip of ["127.0.0.1", "169.254.169.254", "example.com", "8.8.8.8"]) expect(() => validateDeviceAddress(ip, 4370)).toThrow(/private/);
    expect(() => validateDeviceAddress("192.168.1.110", 0)).toThrow(/port/);
    expect(normalizeDevicePunch({ userSn: 123, deviceUserId: "7", recordTime: new Date(2026, 10, 25, 9, 15, 0) })).toEqual({ userId: "7", stamp: "2026-11-25 09:15:00", kind: "unknown" });
    expect(normalizeDevicePunch(punch("bad"))).toBeNull();
    expect(zkAuthPayload(1, 0).toString("hex")).toBe("61fd3279");
  });
});
