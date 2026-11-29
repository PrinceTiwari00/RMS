"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { usePoll, useStore } from "@/lib/store";
import { Button, Card, Chip, Empty, Field, TextInput, toast } from "@/components/ui";
import type { AttendanceDevice, StaffMember } from "@/types";

const blank = { id: "", name: "Restaurant attendance terminal", ip: "", port: "4370", commKey: "", enabled: true, autoSync: false, intervalSeconds: "60" };
export function DeviceSettings() {
  const { allowed } = useStore();
  const { data, error, reload } = usePoll<{ devices: AttendanceDevice[]; staff: StaffMember[] }>("attendance/devices", { interval: 10000 });
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState("");
  async function action(id: string, operation: "test" | "sync") {
    if (busy) return;
    setBusy(id); setResult("");
    try {
      const summary = await api.post<{ inserted: number; duplicate: number; invalid: number; review: number; users: number }>(`attendance/devices/${id}/${operation}`);
      setResult(operation === "test" ? `Connection verified. ${summary.users} device users fetched.` : `${summary.inserted} new punches, ${summary.duplicate} duplicates ignored, ${summary.invalid} invalid/future records skipped. ${summary.review} day(s) need review because PIN entries or corrections already exist.`);
      await reload(); toast(operation === "test" ? "Terminal connected." : "Attendance synchronized.", "ok");
    } catch (caught) { toast(errorMessage(caught), "late"); await reload(); }
    finally { setBusy(""); }
  }
  return <div className="space-y-5">
    <Card title="ZKTeco device connection" subtitle="Connect a terminal on the restaurant network and link its user IDs to RMS employees." icon="display">
      <p className="text-sm leading-relaxed text-ink-soft">The computer running RMS must be able to reach the terminal’s private IP. For a hosted server outside the restaurant LAN, use a LAN deployment for this direct TCP connection. Employees are enrolled on the terminal; RMS reads user IDs and punch times.</p>
      {allowed("admin.settings") && <form className="mt-5 grid items-end gap-4 sm:grid-cols-2 xl:grid-cols-3" onSubmit={(event) => { event.preventDefault(); if (busy) return; setBusy("save"); void api.post("attendance/devices", { ...form, id: form.id || undefined, port: Number(form.port), intervalSeconds: Number(form.intervalSeconds), commKey: form.commKey || undefined }).then(async () => { setForm(blank); await reload(); toast("Device settings saved.", "ok"); }).catch((caught) => toast(errorMessage(caught), "late")).finally(() => setBusy("")); }}>
        <Field label="Device name"><TextInput value={form.name} onChange={(name) => setForm({ ...form, name })} /></Field>
        <Field label="Terminal IP"><TextInput value={form.ip} onChange={(ip) => setForm({ ...form, ip })} placeholder="192.168.1.110" /></Field>
        <Field label="TCP port"><TextInput value={form.port} onChange={(port) => setForm({ ...form, port })} type="number" min={1} /></Field>
        <Field label="Communication key" hint={form.id ? "Blank keeps the saved key. Enter 0 to clear it." : "Use the key set on the terminal. Blank means 0."}><input className="field" type="password" autoComplete="new-password" value={form.commKey} onChange={(event) => setForm({ ...form, commKey: event.target.value })} /></Field>
        <Field label="Sync interval (seconds)"><TextInput value={form.intervalSeconds} onChange={(intervalSeconds) => setForm({ ...form, intervalSeconds })} type="number" min={30} /></Field>
        <div className="flex flex-col gap-3 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />Device enabled</label><label className="flex items-center gap-2"><input type="checkbox" checked={form.autoSync} onChange={(event) => setForm({ ...form, autoSync: event.target.checked })} />Sync automatically in the background</label></div>
        <div className="flex gap-2"><Button variant="primary" type="submit" disabled={Boolean(busy) || !form.ip.trim() || !form.name.trim()}>{form.id ? "Save device" : "Add device"}</Button>{form.id && <Button onClick={() => setForm(blank)}>Cancel edit</Button>}</div>
      </form>}
      <p className="mt-4 text-caption text-ink-faint">Production servers require the exact device IP in RMS_HARDWARE_ALLOWED_IPS. The saved communication key is encrypted and never shown in responses.</p>
    </Card>
    {error && <p role="alert" className="text-sm text-late">{error} <button type="button" className="font-bold underline" onClick={() => void reload()}>Retry</button></p>}
    {result && <p role="status" className="rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-brand-800">{result}</p>}
    {data?.devices.map((device) => <Card key={device.id} title={device.name} subtitle={`${device.ip}:${device.port} · ${device.autoSync ? `Auto sync every ${device.intervalSeconds}s` : "Manual sync"}`} icon="clock" action={<Chip tone={device.lastError ? "warn" : device.lastSuccess ? "ok" : "neutral"}>{device.syncing ? "Syncing" : !device.enabled ? "Disabled" : device.lastSuccess ? "Previously connected" : "Not connected yet"}</Chip>}>
      <div className="mb-4 flex flex-wrap items-center gap-2"><Button disabled={Boolean(busy) || device.syncing || !device.enabled} onClick={() => void action(device.id, "test")}>Connect & fetch users</Button><Button variant="primary" disabled={Boolean(busy) || device.syncing || !device.enabled} onClick={() => void action(device.id, "sync")}>Sync punches</Button>{allowed("admin.settings") && <Button disabled={Boolean(busy)} onClick={() => setForm({ id: device.id, name: device.name, ip: device.ip, port: String(device.port), commKey: "", enabled: device.enabled, autoSync: device.autoSync, intervalSeconds: String(device.intervalSeconds) })}>Edit connection</Button>}<span className="text-xs text-ink-faint">Last successful connection: {device.lastSuccess ?? "Never"} · Key {device.hasKey ? "saved" : "not set"}</span></div>
      {device.lastError && <p role="alert" className="mb-4 rounded-xl bg-late-soft p-3 text-sm text-late">{device.lastError}</p>}
      {device.unmappedPunches > 0 && <p className="mb-4 rounded-xl bg-warn-soft p-3 text-sm">{device.unmappedPunches} punches are waiting for an employee mapping. Linking an ID processes its stored punches.</p>}
      {device.users.length ? <div className="overflow-x-auto"><table className="grid-table"><thead><tr><th>Device user</th><th>RMS employee</th><th>Mapping</th></tr></thead><tbody>{device.users.map((user) => <MappingRow key={user.userId} deviceId={device.id} user={user} staff={data.staff} onDone={reload} />)}</tbody></table></div> : <Empty title="No device users fetched" hint="Connect to the terminal, then link each device ID to an existing RMS employee." icon="users" />}
    </Card>)}
  </div>;
}
function MappingRow({ deviceId, user, staff, onDone }: { deviceId: string; user: AttendanceDevice["users"][number]; staff: StaffMember[]; onDone: () => Promise<void> }) {
  const [employeeId, setEmployeeId] = useState(user.employeeId ?? "");
  const [busy, setBusy] = useState(false);
  return <tr><td><p className="font-semibold">{user.name || "Unnamed user"}</p><p className="text-caption text-ink-faint">Device ID {user.userId}</p></td><td><select className="field min-w-48" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} disabled={busy}><option value="">Not linked</option>{staff.filter((person) => person.isActive).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></td><td><Button disabled={busy || employeeId === (user.employeeId ?? "")} onClick={() => { setBusy(true); void api.post(`attendance/devices/${deviceId}/map`, { userId: user.userId, employeeId }).then(async () => { await onDone(); toast("Employee linked. Stored punches processed.", "ok"); }).catch((caught) => toast(errorMessage(caught), "late")).finally(() => setBusy(false)); }}>{busy ? "Linking…" : "Save link"}</Button></td></tr>;
}
