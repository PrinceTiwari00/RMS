import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { all, currentTenantScope, get, run, tx, uuid } from "@/db/client";
import { secret } from "@/lib/session-core";
import { attendanceDate, attendanceWorkDate, validLocalStamp } from "@/domain/attendance";
import { nowStamp, stampToEpoch } from "@/domain/time";
import { splitHours, shiftHours } from "@/domain/labor";
import { can } from "@/domain/permissions";
import { audit } from "@/server/audit";
import { emitEvent } from "@/server/events";
import { badRequest, conflict, forbidden, notFound } from "@/server/errors";
import { normalizeDevicePunch, readZkDevice, validateDeviceAddress } from "@/server/zk-device";
import type { AttendanceDevice, SessionUser } from "@/types";

interface DeviceRow { id: string; name: string; ip: string; port: number; encrypted_key: string; enabled: number; auto_sync: number; interval_seconds: number; last_attempt: number; last_success: string | null; last_error: string }
const globalDevices = globalThis as typeof globalThis & { __rmsAttendanceBusy?: Set<string> };
function locks() { return globalDevices.__rmsAttendanceBusy ??= new Set(); }
function encryptionKey() { return createHash("sha256").update(`attendance-device:${secret()}`).digest(); }
function encrypt(value: string) {
  const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}
function decrypt(value: string) {
  if (!value) return 0;
  try { const data = Buffer.from(value, "base64"); const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), data.subarray(0, 12)); decipher.setAuthTag(data.subarray(12, 28)); return Number(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8")); }
  catch { throw badRequest("The saved device key cannot be read. Save it again using the current RMS secret."); }
}
export function attendanceDevices(): AttendanceDevice[] {
  return all<DeviceRow>("SELECT * FROM attendance_devices ORDER BY created_at").map((row) => ({
    id: row.id, name: row.name, ip: row.ip, port: row.port, hasKey: Boolean(row.encrypted_key), enabled: Boolean(row.enabled), autoSync: Boolean(row.auto_sync), intervalSeconds: row.interval_seconds,
    lastSuccess: row.last_success, lastError: row.last_error, syncing: locks().has(`${row.ip}:${row.port}`),
    users: all<{ user_id: string; name: string; employee_id: string | null; employee_name: string | null }>("SELECT u.*,e.name AS employee_name FROM attendance_device_users u LEFT JOIN employees e ON e.id=u.employee_id WHERE device_id=? ORDER BY u.name,u.user_id", row.id).map((user) => ({ userId: user.user_id, name: user.name, employeeId: user.employee_id, employeeName: user.employee_name })),
    unmappedPunches: get<{ count: number }>("SELECT COUNT(*) AS count FROM attendance_punches WHERE device_id=? AND employee_id IS NULL", row.id)?.count ?? 0,
  }));
}
export function saveAttendanceDevice(input: { id?: string; name: string; ip: string; port: number; commKey?: string; enabled: boolean; autoSync: boolean; intervalSeconds: number }, actor: SessionUser) {
  if (!can(actor.permissions, "admin.timeclock") || !can(actor.permissions, "admin.settings")) throw forbidden("Attendance management and settings permissions are required to configure a terminal");
  validateDeviceAddress(input.ip, input.port);
  if (!input.name.trim() || input.name.length > 80) throw badRequest("Enter a device name up to 80 characters");
  if (!Number.isInteger(input.intervalSeconds) || input.intervalSeconds < 30 || input.intervalSeconds > 3600) throw badRequest("Sync interval must be 30–3600 seconds");
  const previous = input.id ? get<DeviceRow>("SELECT * FROM attendance_devices WHERE id=?", input.id) : null;
  if (input.id && !previous) throw notFound("Attendance device not found");
  if (previous && locks().has(`${previous.ip}:${previous.port}`)) throw conflict("Wait for the current sync to finish before editing this device");
  if (get("SELECT id FROM attendance_devices WHERE ip=? AND port=? AND id!=?", input.ip, input.port, input.id ?? "")) throw conflict("This terminal is already configured");
  let key = previous?.encrypted_key ?? "";
  if (input.commKey !== undefined && input.commKey !== "") {
    if (!/^\d{1,10}$/.test(input.commKey) || Number(input.commKey) > 4294967295) throw badRequest("Communication key must be an integer from 0 to 4294967295");
    key = Number(input.commKey) === 0 ? "" : encrypt(input.commKey);
  }
  const id = input.id ?? uuid();
  run(`INSERT INTO attendance_devices (id,name,ip,port,encrypted_key,enabled,auto_sync,interval_seconds,created_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,ip=excluded.ip,port=excluded.port,encrypted_key=excluded.encrypted_key,enabled=excluded.enabled,auto_sync=excluded.auto_sync,interval_seconds=excluded.interval_seconds`, id, input.name.trim(), input.ip, input.port, key, input.enabled, input.autoSync, input.intervalSeconds, nowStamp());
  audit(actor, "attendance.device.save", "attendance_device", id, `${input.name}; ${input.ip}:${input.port}; auto sync ${input.autoSync}`);
  return attendanceDevices().find((device) => device.id === id)!;
}
/** Rebuild only unedited device-derived entries; preserve PIN punches/corrections. */
export function reconcileDevicePunches(deviceId: string) {
  const punches = all<{ employee_id: string; punched_at: string; kind: string }>("SELECT employee_id,punched_at,kind FROM attendance_punches WHERE device_id=? AND employee_id IS NOT NULL ORDER BY punched_at", deviceId);
  const groups = new Map<string, typeof punches>();
  const scheduled = all<{ employee_id: string; starts_at: string; ends_at: string }>("SELECT employee_id,starts_at,ends_at FROM shifts WHERE status IN ('published','completed')");
  const byEmployee = new Map<string, typeof scheduled>();
  for (const shift of scheduled) { const own = byEmployee.get(shift.employee_id) ?? []; own.push(shift); byEmployee.set(shift.employee_id, own); }
  for (const punch of punches) { const date = attendanceWorkDate(punch.punched_at, byEmployee.get(punch.employee_id) ?? []); const key = `${punch.employee_id}|${date}`; const group = groups.get(key) ?? []; group.push(punch); groups.set(key, group); }
  let updated = 0, review = 0;
  for (const [key, group] of groups) {
    const first = group[0]; const last = group.at(-1)!; const date = key.split("|").at(-1)!;
    const reference = `device:${deviceId}:${key}`;
    const existing = get<{ id: string; edited: number; source: string; clock_in: string; break_minutes: number }>("SELECT * FROM time_entries WHERE source_ref=?", reference);
    if ((existing && (existing.edited || existing.source !== "device")) || get("SELECT id FROM time_entries WHERE employee_id=? AND business_date=? AND source_ref IS DISTINCT FROM ?", first.employee_id, date, reference)) { review++; continue; }
    const shift = (byEmployee.get(first.employee_id) ?? []).filter((row) => attendanceDate(row.starts_at) === date).sort((a, b) => b.ends_at.localeCompare(a.ends_at))[0];
    const finished = group.length > 1 && (last.kind === "out" || (shift ? shift.ends_at <= nowStamp() : date < attendanceDate(nowStamp())));
    const end = finished ? last.punched_at : null;
    if (!end && get("SELECT id FROM time_entries WHERE employee_id=? AND clock_out IS NULL AND id!=?", first.employee_id, existing?.id ?? "")) { review++; continue; }
    const breakMinutes = existing?.break_minutes ?? 0;
    const hours = end ? shiftHours(first.punched_at, end, breakMinutes) : 0;
    const split = splitHours(hours);
    const rate = get<{ rate: number; is_active: number }>("SELECT COALESCE(r.hourly_rate,0) AS rate,e.is_active FROM employees e LEFT JOIN roles r ON r.id=e.role_id WHERE e.id=?", first.employee_id);
    if (!rate?.is_active) { review++; continue; }
    if (existing) run("UPDATE time_entries SET clock_in=?,clock_out=?,regular_hours=?,overtime_hours=? WHERE id=?", first.punched_at, end, split.regular, split.overtime, existing.id);
    else run("INSERT INTO time_entries (id,employee_id,clock_in,clock_out,regular_hours,overtime_hours,hourly_rate,business_date,source,source_ref) VALUES (?,?,?,?,?,?,?,?, 'device',?)", uuid(), first.employee_id, first.punched_at, end, split.regular, split.overtime, rate.rate, date, reference);
    updated++;
  }
  return { updated, review };
}
export function importDeviceData(deviceId: string, records: Record<string, unknown>[], users: { userId: string; name: string }[] = []) {
  if (!get("SELECT id FROM attendance_devices WHERE id=?", deviceId)) throw notFound("Attendance device not found");
  return tx(() => {
    let inserted = 0, duplicate = 0, invalid = 0;
    for (const user of users) if (user.userId) run("INSERT INTO attendance_device_users (device_id,user_id,name) VALUES (?,?,?) ON CONFLICT(device_id,user_id) DO UPDATE SET name=excluded.name", deviceId, user.userId, user.name);
    for (const raw of records) {
      const punch = normalizeDevicePunch(raw);
      if (!punch || !validLocalStamp(punch.stamp) || punch.stamp > nowStamp()) { invalid++; continue; }
      run("INSERT INTO attendance_device_users (device_id,user_id) VALUES (?,?) ON CONFLICT DO NOTHING", deviceId, punch.userId);
      const employeeId = get<{ employee_id: string | null }>("SELECT employee_id FROM attendance_device_users WHERE device_id=? AND user_id=?", deviceId, punch.userId)?.employee_id ?? null;
      const eventKey = createHash("sha256").update(`${deviceId}|${punch.userId}|${punch.stamp}`).digest("hex");
      const changed = run("INSERT INTO attendance_punches (id,employee_id,device_id,device_user_id,source,kind,punched_at,event_key,received_at) VALUES (?,?,?,?, 'device',?,?,?,?) ON CONFLICT DO NOTHING", uuid(), employeeId, deviceId, punch.userId, punch.kind, punch.stamp, eventKey, nowStamp()).changes;
      if (changed) inserted++; else duplicate++;
    }
    return { inserted, duplicate, invalid, ...reconcileDevicePunches(deviceId) };
  });
}
export function mapDeviceEmployee(deviceId: string, userId: string, employeeId: string, actor: SessionUser) {
  return tx(() => {
    const user = get<{ employee_id: string | null }>("SELECT employee_id FROM attendance_device_users WHERE device_id=? AND user_id=?", deviceId, userId);
    if (!user) throw notFound("Fetch device users before mapping this ID");
    if (employeeId && !get("SELECT id FROM employees WHERE id=? AND is_active=1", employeeId)) throw badRequest("Choose an active RMS employee");
    if (user.employee_id && user.employee_id !== employeeId && get("SELECT id FROM attendance_punches WHERE device_id=? AND device_user_id=? LIMIT 1", deviceId, userId)) throw conflict("This device ID already has attendance history. Correct the records before reassigning the identity.");
    if (employeeId && get("SELECT user_id FROM attendance_device_users WHERE device_id=? AND employee_id=? AND user_id!=?", deviceId, employeeId, userId)) throw conflict("That employee is already mapped to another ID on this device");
    run("UPDATE attendance_device_users SET employee_id=? WHERE device_id=? AND user_id=?", employeeId || null, deviceId, userId);
    run("UPDATE attendance_punches SET employee_id=? WHERE device_id=? AND device_user_id=? AND employee_id IS NULL", employeeId || null, deviceId, userId);
    const result = reconcileDevicePunches(deviceId);
    audit(actor, "attendance.device.map", "attendance_device", deviceId, `Device user ${userId}; RMS employee ${employeeId || "unmapped"}`);
    emitEvent("attendance.updated");
    return result;
  });
}
export async function syncAttendanceDevice(id: string, mode: "test" | "sync", actor: SessionUser | null) {
  const row = get<DeviceRow>("SELECT * FROM attendance_devices WHERE id=?", id);
  if (!row) throw notFound("Attendance device not found");
  if (!row.enabled) throw badRequest("Enable this device before connecting");
  const lock = `${row.ip}:${row.port}`;
  if (locks().has(lock)) throw conflict("This terminal is already syncing");
  locks().add(lock);
  try {
    run("UPDATE attendance_devices SET last_attempt=? WHERE id=?", Date.now(), id);
    const result = await readZkDevice(row.ip, row.port, decrypt(row.encrypted_key), mode);
    const imported = importDeviceData(id, result.records, result.users);
    run("UPDATE attendance_devices SET last_success=?,last_error='' WHERE id=?", nowStamp(), id);
    audit(actor, `attendance.device.${mode}`, "attendance_device", id, `${result.users.length} users; ${imported.inserted} new punches; ${imported.review} day(s) need review`);
    emitEvent("attendance.updated");
    return { ...imported, users: result.users.length, tenantId: currentTenantScope()?.tenantId ?? null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Device sync failed";
    run("UPDATE attendance_devices SET last_error=? WHERE id=?", message.slice(0, 300), id);
    throw badRequest(message);
  } finally { locks().delete(lock); }
}
