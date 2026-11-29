import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const envFile = process.env.RMS_ENV_FILE;
if (envFile) process.loadEnvFile(path.resolve(root, envFile));
else if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));

const standalone = path.join(root, ".next", "standalone");
const server = path.join(standalone, "server.js");
if (!fs.existsSync(server)) {
  console.error("Missing .next/standalone/server.js. Run npm run build first.");
  process.exit(1);
}
await import("./clean-standalone.mjs");
fs.cpSync(path.join(root, ".next/static"), path.join(standalone, ".next/static"), { recursive: true });
fs.mkdirSync(path.join(standalone, "src/db"), { recursive: true });
for (const name of ["schema.sql", "control-schema.sql"]) fs.copyFileSync(path.join(root, "src/db", name), path.join(standalone, "src/db", name));

const env = { ...process.env, NODE_ENV: "production", HOSTNAME: process.env.RMS_HOSTNAME || "0.0.0.0", PORT: process.env.PORT || "3000" };
env.RMS_DATA_DIR = path.resolve(root, process.env.RMS_DATA_DIR || "data");
for (const name of ["RMS_DB_PATH", "RMS_CONTROL_DB_PATH"]) {
  if (env[name] && env[name] !== ":memory:") env[name] = path.resolve(root, env[name]);
}
const child = spawn(process.execPath, [server], { cwd: root, env, stdio: "inherit" });
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
