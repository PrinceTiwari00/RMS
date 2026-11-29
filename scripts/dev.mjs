import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env };
if (process.argv.includes("--demo")) {
  env.RMS_ENV = "demo";
  // Demo startup must never inherit the normal production database location.
  env.RMS_DATA_DIR = path.resolve(root, env.RMS_DEMO_DATA_DIR || "data-demo");
  env.RMS_DB_PATH = path.join(env.RMS_DATA_DIR, "rms.db");
  env.RMS_CONTROL_DB_PATH = path.join(env.RMS_DATA_DIR, "control.db");
}
const child = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "dev", "-H", env.RMS_HOSTNAME || "127.0.0.1", "-p", env.PORT || "3000"], { cwd: root, env, stdio: "inherit" });
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
