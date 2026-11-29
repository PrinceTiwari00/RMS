declare module "node-zklib" {
  export default class ZKLib {
    constructor(ip: string, port: number, timeout: number, inport?: number);
    connectionType: string | null;
    zklibTcp: { sessionId: number; socket: import("node:net").Socket | null; createSocket(): Promise<unknown>; executeCmd(command: number, data: string | Buffer): Promise<Buffer> };
    getUsers(): Promise<{ data: Record<string, unknown>[]; err?: unknown }>;
    getAttendances(): Promise<{ data: Record<string, unknown>[]; err?: unknown }>;
    disconnect(): Promise<unknown>;
  }
}
