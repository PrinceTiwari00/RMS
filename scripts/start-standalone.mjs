import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureStandalone } from "./prepare-standalone.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
// RMS_SECRET_KEY and every other setting are read from process.env — hosting
// platforms (Amplify, Render, Docker, systemd) inject them there. A `.env`
// file is only ever loaded when RMS_ENV_FILE points at one explicitly; the
// implicit fallback was removed so startup never depends on a file the
// build artifact may not contain.
if (process.env.RMS_ENV_FILE) {
  const envFile = path.resolve(root, process.env.RMS_ENV_FILE);
  if (!fs.existsSync(envFile)) {
    console.error(`RMS_ENV_FILE is set to ${envFile} but no such file exists.`);
    process.exit(1);
  }
  process.loadEnvFile(envFile);
}

try {
  ensureStandalone(root);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const server = path.join(root, ".next", "standalone", "server.js");

const env = { ...process.env, NODE_ENV: "production", HOSTNAME: process.env.RMS_HOSTNAME || "0.0.0.0", PORT: process.env.PORT || "3000" };
env.RMS_DATA_DIR = path.resolve(root, process.env.RMS_DATA_DIR || "data");
for (const name of ["RMS_DB_PATH", "RMS_CONTROL_DB_PATH"]) {
  if (env[name] && env[name] !== ":memory:") env[name] = path.resolve(root, env[name]);
}
const child = spawn(process.execPath, [server], { cwd: root, env, stdio: "inherit" });
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
