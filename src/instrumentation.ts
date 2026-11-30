/**
 * Process startup checks.
 *
 * Next calls `register()` once per server process, before the first request.
 * That is the right place to validate deployment configuration: a production
 * start with a missing or unusable `RMS_SECRET_KEY` can never serve a session,
 * so it should fail loudly at boot with the exact command to fix it instead of
 * surfacing the same generic 500 on every page hit.
 *
 * The check lives here rather than in a route because routes can be loaded in
 * a context where `node:fs` is unavailable. `session-core` has no Next.js and
 * no filesystem imports, so it is safe on every runtime.
 *
 * Every value comes from `process.env` — nothing here ever reads a `.env`
 * file, so the behavior is identical on Docker, Render, systemd and AWS
 * Amplify Hosting (where the compute filesystem is read-only and env vars are
 * injected by the platform).
 */

/** Describe what the process actually sees, without leaking any secret material. */
function secretKeyDiagnostics(): string[] {
  const raw = process.env.RMS_SECRET_KEY;
  if (raw === undefined) return ["RMS_SECRET_KEY: not set in this process's environment."];
  const trimmed = raw.trim();
  if (!trimmed) return ["RMS_SECRET_KEY: set, but empty or whitespace only."];
  return [`RMS_SECRET_KEY: set to a value of ${trimmed.length} characters (value never logged).`];
}

/**
 * Make sure the SQLite data directory is actually writable.
 *
 * AWS Amplify Hosting's compute filesystem is read-only except for /tmp. With
 * no RMS_DATA_DIR set, src/db/client.ts defaults to `<cwd>/data`; there the
 * first `mkdir` throws EROFS and every page that touches the database 500s.
 * Fall back to an OS temp directory with a loud warning instead: the site
 * boots and works, at the cost of ephemeral storage — the warning tells the
 * operator to configure DATABASE_URL (managed PostgreSQL) or RMS_DATA_DIR on
 * a persistent volume for durability. An explicitly configured RMS_DATA_DIR
 * is never overridden: if the operator points it somewhere unwritable, the
 * real filesystem error should surface where the database is opened.
 */
async function ensureWritableDataDir(): Promise<void> {
  if (process.env.RMS_DATA_DIR) return;
  const fs = await import("node:fs");
  const path = await import("node:path");
  const os = await import("node:os");

  const usable = (dir: string): boolean => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };

  const preferred = path.join(process.cwd(), "data");
  if (usable(preferred)) return;
  const fallback = path.join(os.tmpdir(), "rms-data");
  if (!usable(fallback)) return; // nothing writable — let the real error surface

  process.env.RMS_DATA_DIR = fallback;
  console.warn(
    [
      `RMS data directory ${preferred} is not writable (read-only deploy filesystem, e.g. AWS Amplify Hosting compute).`,
      `Falling back to ${fallback} — data stored there is EPHEMERAL and disappears on every redeploy or cold start.`,
      "For durable data set DATABASE_URL to a managed PostgreSQL database (see .env.example),",
      "or set RMS_DATA_DIR to a writable persistent volume, then redeploy.",
    ].join("\n"),
  );
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  await ensureWritableDataDir();
  const { isProduction, productionSecretGuidance, productionSecretProblem } = await import(
    "@/lib/session-core"
  );
  if (!isProduction()) return;
  const problem = productionSecretProblem();
  if (!problem) return;

  // Log first: the message below is what an operator reads in `docker logs`,
  // Render's log stream, the Amplify console, or the terminal. Keep it
  // actionable and secret-free.
  console.error(
    [
      "",
      "RMS cannot start in production without a stable session key.",
      "",
      `  ${productionSecretGuidance(problem)}`,
      "",
      "  What this process sees:",
      `    NODE_ENV=${process.env.NODE_ENV ?? "(unset)"}  RMS_ENV=${process.env.RMS_ENV ?? "(unset)"}`,
      ...secretKeyDiagnostics().map((line) => `    ${line}`),
      "",
      "  Set it outside Git, for example:",
      "    openssl rand -base64 48          # copy the output",
      "",
      "  Docker Compose: set RMS_SECRET_KEY in .env next to compose.yml.",
      "  Render: keep the generateValue entry for RMS_SECRET_KEY in render.yaml,",
      "  or paste a value in the service's Environment tab, then redeploy.",
      "  AWS Amplify Hosting: App settings -> Environment variables -> add",
      "  RMS_SECRET_KEY, save, then use 'Redeploy this version' (or push). A",
      "  variable added without a new deploy never reaches the compute, and the",
      "  compute filesystem is read-only, so no startup script can fix it.",
      "  AWS/systemd: use RMS_ENV_FILE=/secure/path/rms.env, never a committed file.",
      "",
    ].join("\n"),
  );
  // Exit rather than throw: Next logs a thrown instrumentation error and still
  // keeps the HTTP listener up, so the deploy looks "running" while every page
  // returns 500. A non-zero exit is what a supervisor (Docker, Render, systemd)
  // needs to mark the release failed and surface the log above.
  console.error(
    `RMS_SECRET_KEY is ${problem === "missing" ? "not set" : problem === "short" ? "too short" : "the development fallback"}: the process refused to start in production mode.`,
  );
  process.exit(1);
}
