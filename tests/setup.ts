import { afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrateControl, resetConnection } from "@/db/client";

// Every test file owns both database authorities. Individual fixtures can still
// override these paths; parallel workers must never share data/control.db.
const keys = ["RMS_DATA_DIR", "RMS_DB_PATH", "RMS_CONTROL_DB_PATH"] as const;
const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rms-vitest-"));
process.env.RMS_DATA_DIR = directory;
process.env.RMS_DB_PATH = ":memory:";
process.env.RMS_CONTROL_DB_PATH = path.join(directory, "control.db");
migrateControl();

afterAll(() => {
  resetConnection();
  if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("rms-vitest-")) throw new Error("Unexpected test directory");
  fs.rmSync(directory, { recursive: true, force: true });
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
});
