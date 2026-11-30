"use client";

/**
 * Last-resort error boundary for the whole app.
 *
 * Server components (including the landing route) bootstrap the database and
 * validate deployment configuration. When that fails, Next's default output is
 * a blank page or a one-line digest with no hint about what to fix — which is
 * how a blank `.env` copy surfaces as an unexplained 500. This boundary keeps
 * the message the operator actually needs: the reason, and the exact command
 * that resolves it, while still rendering a usable screen for everyone else.
 */
import { useEffect } from "react";

const SIGNING_KEY_HINT = "RMS_SECRET_KEY";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const message = error?.message ?? "";
  // Only echo messages the server produces for the operator. An unexpected
  // stack message could leak a path or a query; those get generic wording.
  const actionable =
    message.includes(SIGNING_KEY_HINT) || message.startsWith("Demo data detected")
      ? message
      : null;

  useEffect(() => {
    // Digest only — the full error already reached the server log.
    console.error("[rms] page error", error?.digest ?? message);
  }, [error, message]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center gap-6 px-6 py-16">
      <div className="rounded-2xl border border-late/30 bg-paper-raised p-8 shadow-sm">
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-late">
          Configuration problem
        </p>
        <h1 className="mb-3 text-2xl font-semibold tracking-tight text-ink">
          RMS is not ready to serve this page
        </h1>
        <p className="text-sm leading-relaxed text-ink-soft">
          {actionable ??
            "The server could not complete this request. The details are in the server log; check the deployment environment and the database location, then try again."}
        </p>

        {message.includes(SIGNING_KEY_HINT) ? (
          <div className="mt-6 space-y-3 rounded-xl bg-paper-sunken p-4 text-sm text-ink-soft">
            <p className="font-semibold text-ink">Fix it in four steps</p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                Generate a value:{" "}
                <code className="rounded bg-paper-raised px-1.5 py-0.5 font-mono text-xs">
                  openssl rand -base64 48
                </code>
              </li>
              <li>
                Set it as{" "}
                <code className="rounded bg-paper-raised px-1.5 py-0.5 font-mono text-xs">
                  RMS_SECRET_KEY
                </code>{" "}
                in the environment: Amplify Hosting → App settings → Environment variables
                (then Redeploy this version), Render → Environment tab, Docker Compose →{" "}
                <code className="font-mono text-xs">.env</code>, systemd →{" "}
                <code className="font-mono text-xs">EnvironmentFile</code>.
              </li>
              <li>Restart the server so the new value is read.</li>
              <li>
                Re-open <code className="font-mono text-xs">/platform</code> to sign in or
                finish first-run setup.
              </li>
            </ol>
            <p className="text-xs text-ink-faint">
              Keep the value stable and out of Git: changing it signs every user out.
            </p>
          </div>
        ) : null}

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
  );
}
