import { beforeEach, describe, expect, it, vi } from "vitest";
const terminal = vi.hoisted(() => ({ connectCode: 2000, authCode: 2000, failRead: false, commands: [] as { command: number; data: unknown }[], disconnected: 0, destroyed: 0 }));
vi.mock("node-zklib", () => ({ default: class {
  connectionType: string | null = null;
  zklibTcp = {
    sessionId: 7,
    socket: { destroy: () => { terminal.destroyed++; } },
    createSocket: async () => {},
    executeCmd: async (command: number, data: unknown) => {
      terminal.commands.push({ command, data });
      const reply = Buffer.alloc(8); reply.writeUInt16LE(command === 1000 ? terminal.connectCode : terminal.authCode, 0); reply.writeUInt16LE(7, 4); return reply;
    },
  };
  async getUsers() { return { data: [{ userId: "7", name: "Employee", password: "device-secret", cardno: 12345 }] }; }
  async getAttendances() { if (terminal.failRead) throw new Error("socket failed"); return { data: [{ deviceUserId: "7", recordTime: "2026-11-25 09:00:00" }] }; }
  async disconnect() { terminal.disconnected++; }
} }));
import { readZkDevice, zkAuthPayload } from "@/server/zk-device";
beforeEach(() => { terminal.connectCode = 2000; terminal.authCode = 2000; terminal.failRead = false; terminal.commands = []; terminal.disconnected = 0; terminal.destroyed = 0; });
describe("ZKTeco TCP adapter", () => {
  it("reads users and punches without exposing device passwords or card data", async () => {
    const result = await readZkDevice("192.168.1.110", 4370, 0, "sync");
    expect(result.users).toEqual([{ userId: "7", name: "Employee" }]);
    expect(result.records).toHaveLength(1);
    expect(terminal.commands.map((command) => command.command)).toEqual([1000]);
    expect(terminal.disconnected).toBe(1); expect(terminal.destroyed).toBe(1);
  });
  it("authenticates a protected terminal using its negotiated session ID", async () => {
    terminal.connectCode = 2005;
    await readZkDevice("192.168.1.110", 4370, 12345, "sync");
    expect(terminal.commands[1]).toEqual({ command: 1102, data: zkAuthPayload(12345, 7) });
  });
  it("fails clearly for missing/wrong keys and always releases the socket", async () => {
    terminal.connectCode = 2005;
    await expect(readZkDevice("192.168.1.110", 4370, 0, "test")).rejects.toThrow(/communication key/);
    terminal.authCode = 2005;
    await expect(readZkDevice("192.168.1.110", 4370, 12345, "test")).rejects.toThrow(/rejected/);
    expect(terminal.disconnected).toBe(2); expect(terminal.destroyed).toBe(2);
  });
  it("releases the session when reading attendance fails", async () => {
    terminal.failRead = true;
    await expect(readZkDevice("192.168.1.110", 4370, 0, "sync")).rejects.toThrow(/Could not connect/);
    expect(terminal.disconnected).toBe(1); expect(terminal.destroyed).toBe(1);
  });
});
