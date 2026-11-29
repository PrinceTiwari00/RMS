import ZKLib from "node-zklib";
import { isIP } from "node:net";
import { badRequest, forbidden } from "@/server/errors";
import { isDemoMode } from "@/lib/session-core";
import { validLocalStamp } from "@/domain/attendance";

export interface DevicePunch { userId: string; stamp: string; kind: "in" | "out" | "unknown" }
export function validateDeviceAddress(ip: string, port: number) {
  const parts = ip.split(".").map(Number);
  const privateIp = parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168);
  if (isIP(ip) !== 4 || !privateIp) throw badRequest("Enter the terminal’s private IPv4 address (10.x, 172.16–31.x, or 192.168.x)");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw badRequest("Device port must be 1–65535");
  if (!isDemoMode() && !(process.env.RMS_HARDWARE_ALLOWED_IPS ?? "").split(",").map((value) => value.trim()).includes(ip)) throw forbidden("Add this terminal IP to RMS_HARDWARE_ALLOWED_IPS on the server before connecting");
}
/** ZKTeco CMD_AUTH scrambling, with the session ID from CMD_CONNECT. */
export function zkAuthPayload(key: number, sessionId: number): Buffer {
  let reversed = 0;
  for (let bit = 0; bit < 32; bit++) reversed = ((reversed << 1) | ((key >>> bit) & 1)) >>> 0;
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE((reversed + sessionId) >>> 0);
  for (let index = 0; index < 4; index++) buffer[index] ^= [90, 75, 83, 79][index];
  return Buffer.from([buffer[2] ^ 50, buffer[3] ^ 50, 50, buffer[1] ^ 50]);
}
export function normalizeDevicePunch(row: Record<string, unknown>): DevicePunch | null {
  const id = row.deviceUserId ?? row.userId ?? row.user_id ?? row.uid;
  const time = row.recordTime ?? row.record_time ?? row.timestamp ?? row.time;
  let stamp = "";
  if (time instanceof Date && !Number.isNaN(time.getTime())) {
    // node-zklib constructs a host-local Date from the terminal's wall clock;
    // converting it to UTC would shift the recorded attendance time.
    const pad = (value: number) => String(value).padStart(2, "0");
    stamp = `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}`;
  } else if (typeof time === "string") stamp = time.replace("T", " ").slice(0, 19);
  if (id === undefined || id === null || String(id).trim().length === 0 || !validLocalStamp(stamp)) return null;
  const direction = row.state ?? row.punch;
  return { userId: String(id).trim().slice(0, 32), stamp, kind: direction === 0 ? "in" : direction === 1 ? "out" : "unknown" };
}
async function deadline<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Terminal operation timed out. Check its IP, network, and whether another attendance app is connected.")), milliseconds); })]); }
  finally { clearTimeout(timer); }
}
/** Read-only device session: no enrollment, fingerprint templates, or log deletion. */
export async function readZkDevice(ip: string, port: number, key: number, mode: "test" | "sync") {
  validateDeviceAddress(ip, port);
  const client = new ZKLib(ip, port, 5000, 0);
  try {
    return await deadline((async () => {
      await client.zklibTcp.createSocket();
      const reply = await client.zklibTcp.executeCmd(1000, "");
      if (reply.length < 8) throw new Error("The terminal returned an incomplete handshake");
      const result = reply.readUInt16LE(0);
      client.connectionType = "tcp";
      if (result === 2005) {
        if (!key) throw new Error("This terminal requires its communication key. Save the matching key in RMS.");
        const auth = await client.zklibTcp.executeCmd(1102, zkAuthPayload(key, client.zklibTcp.sessionId));
        if (auth.length < 2 || auth.readUInt16LE(0) !== 2000) throw new Error("The terminal rejected the saved communication key");
      } else if (result !== 2000) throw new Error("The terminal refused the connection. Close other ZKTeco software and retry.");
      const users = await client.getUsers();
      if (users.err) throw new Error("Could not read the terminal's employee list");
      const records = mode === "sync" ? await client.getAttendances() : { data: [] };
      if (records.err) throw new Error("Could not read the terminal's attendance log");
      if (records.data.length > 100000) throw new Error("The terminal returned more than 100,000 records; contact the operator before syncing");
      return { users: users.data.map((user) => ({ userId: String(user.userId ?? user.deviceUserId ?? user.uid ?? "").trim().slice(0, 32), name: String(user.name ?? "").slice(0, 80) })).filter((user) => user.userId), records: records.data };
    })(), 20000);
  } catch (error) {
    if (error instanceof Error && /terminal/i.test(error.message)) throw error;
    const code = (error as { code?: string; err?: { code?: string } })?.err?.code ?? (error as { code?: string })?.code;
    throw new Error(`Could not connect to the terminal${code && /^[A-Z_]+$/.test(code) ? ` (${code})` : ""}. Check its IP, port, communication key, and LAN connection.`);
  } finally {
    try { await deadline(client.disconnect(), 1500); } catch { /* force-close below */ }
    client.zklibTcp.socket?.destroy();
  }
}
