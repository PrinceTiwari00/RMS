"use client";

/**
 * Root replacement when the layout itself throws.
 *
 * `error.tsx` handles failures inside the layout's children; this file has to
 * re-render `<html>`/`<body>` because the normal shell never mounted. Keep it
 * dependency-free (no shared components, no CSS modules) — it goes through the
 * client bundle with nothing else guaranteed to be available.
 */
import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const message = error?.message ?? "";
  const keyProblem = message.includes("RMS_SECRET_KEY");

  return (
    <html lang="en">
      <body>
        <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center gap-6 px-6 py-16">
          <div className="rounded-2xl border border-late/30 bg-paper-raised p-8 shadow-sm">
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-late">
              Startup problem
            </p>
            <h1 className="mb-3 text-2xl font-semibold tracking-tight text-ink">
              RMS could not start
            </h1>
            <p className="text-sm leading-relaxed text-ink-soft">
              {keyProblem
                ? "Production mode needs a stable RMS_SECRET_KEY: a random value of at least 32 characters set in your hosting environment (Amplify Hosting: App settings → Environment variables, then Redeploy this version; Render: Environment tab; Docker Compose: .env; systemd: EnvironmentFile). Set it, redeploy/restart, and try again."
                : "The server failed while rendering this page. Check the server log for details, then restart."}
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => reset()}
                className="rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-600"
              >
                Try again
              </button>
              <a
                href="/api/health"
                className="rounded-xl border border-ink-faint/30 px-4 py-2.5 text-sm font-semibold text-ink transition hover:bg-paper-sunken"
              >
                Check health endpoint
              </a>
            </div>
            {error?.digest ? (
              <p className="mt-6 font-mono text-xs text-ink-faint">Reference: {error.digest}</p>
            ) : null}
          </div>
        </main>
      </body>
    </html>
  );
}
