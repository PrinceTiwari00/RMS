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
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { isProduction, productionSecretGuidance, productionSecretProblem } = await import(
    "@/lib/session-core"
  );
  if (!isProduction()) return;
  const problem = productionSecretProblem();
  if (!problem) return;

  // Log first: the message below is what an operator reads in `docker logs`,
  // Render's log stream, or the terminal. Keep it actionable and secret-free.
  console.error(
    [
      "",
      "RMS cannot start in production without a stable session key.",
      "",
      `  ${productionSecretGuidance(problem)}`,
      "",
      "  Set it outside Git, for example:",
      "    openssl rand -base64 48          # copy the output",
      "    echo \"RMS_SECRET_KEY=<value>\" >> .env",
      "",
      "  Docker Compose: set RMS_SECRET_KEY in .env next to compose.yml.",
      "  Render: keep the generateValue entry for RMS_SECRET_KEY in render.yaml,",
      "  or paste a value in the service's Environment tab, then redeploy.",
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
