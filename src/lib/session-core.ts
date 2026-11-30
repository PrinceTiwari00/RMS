/**
 * Session/token primitives with no Next.js imports.
 *
 * Kept separate from `session.ts` so command-line scripts (seeding, tenant
 * provisioning) and the platform control plane can sign and verify tokens
 * without pulling `next/headers` into a plain Node process.
 *
 * A signed payload carries a subject id, an optional tenant id and a scope.
 * The scope matters: a platform (super-admin) token must never be accepted as a
 * restaurant staff session even if the cookie names were ever confused.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const DEFAULT_SECRET = "rms-development-secret-change-me-0123456789abcdef";

export type TokenScope = "staff" | "platform";

export interface VerifiedToken {
  uid: string;
  tid?: string;
  scope: TokenScope;
  iat: number;
}

/** Minimum length for a production signing/session key. */
export const MIN_SECRET_LENGTH = 32;

/**
 * Why the configured production key is unusable, or null when it is fine.
 *
 * The distinction matters for the operator: an *unset* key almost always means
 * `.env.example` was copied without filling the value in, while a *short* or
 * *development* key means the wrong value was pasted. Both fail closed, but the
 * startup message and the configuration screen must say which one to fix.
 */
export function productionSecretProblem(): "missing" | "development" | "short" | null {
  const configured = (process.env.RMS_SECRET_KEY ?? "").trim();
  if (!configured) return "missing";
  if (configured === DEFAULT_SECRET) return "development";
  if (configured.length < MIN_SECRET_LENGTH) return "short";
  return null;
}

/** Fail closed rather than issuing production sessions with the demo secret. */
export function validateProductionEnvironment(): void {
  if (!isProduction()) return;
  const problem = productionSecretProblem();
  if (problem === null) return;
  // Single line on purpose: the API entry point already returns the first
  // clause to the browser, and the guidance is then appended for operators.
  throw new Error(
    `RMS_SECRET_KEY must be a stable random value of at least 32 characters in production. ${productionSecretGuidance(problem)}`,
  );
}

export function secret(): string {
  validateProductionEnvironment();
  return process.env.RMS_SECRET_KEY || DEFAULT_SECRET;
}

/** Human-readable, secret-free guidance for the current configuration problem. */
export function productionSecretGuidance(problem: "missing" | "development" | "short"): string {
  if (problem === "missing") {
    return "RMS_SECRET_KEY is empty. Generate one with `openssl rand -base64 48` (or `node -e \"console.log(require('node:crypto').randomBytes(48).toString('base64'))\"`) and set it in the environment or .env file, then restart.";
  }
  if (problem === "development") {
    return "RMS_SECRET_KEY is still the public development fallback. Replace it with an independently generated random value before serving clients.";
  }
  return `RMS_SECRET_KEY is shorter than ${MIN_SECRET_LENGTH} characters. Generate a longer random value and restart — changing it signs every user out.`;
}

export function isProduction(): boolean {
  const explicitMode = process.env.RMS_ENV?.toLowerCase();
  // An explicit RMS_ENV=demo supports reviewed demo/preview builds. Otherwise
  // a conventional NODE_ENV=production start must never fall back to demo data.
  return explicitMode === "production" || (process.env.NODE_ENV === "production" && explicitMode !== "demo");
}

export function isDemoMode(): boolean {
  return process.env.RMS_ENV?.toLowerCase() === "demo";
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export interface IssueTokenOptions {
  /** Restaurant (tenant) id. Omitted for platform tokens and legacy installs. */
  tenantId?: string;
  scope?: TokenScope;
}

export function issueToken(subject: string, options: IssueTokenOptions = {}): string {
  const payload = base64url(
    JSON.stringify({
      uid: subject,
      ...(options.tenantId ? { tid: options.tenantId } : {}),
      scope: options.scope ?? "staff",
      iat: Date.now(),
      n: randomBytes(6).toString("hex"),
    }),
  );
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token: string | undefined | null): VerifiedToken | null {
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature || token.split(".").length !== 2) return null;
  const expected = sign(payload);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      uid?: string;
      tid?: string;
      scope?: string;
      iat?: number;
    };
    if (typeof decoded.uid !== "string" || !decoded.uid) return null;
    if (decoded.tid !== undefined && typeof decoded.tid !== "string") return null;
    if (decoded.scope !== "staff" && decoded.scope !== "platform") return null;
    // Cookie expiry is not an authorization boundary: stolen cookies can be replayed.
    const age = Date.now() - Number(decoded.iat);
    if (!Number.isFinite(decoded.iat) || age < -60_000 || age >= (decoded.scope === "platform" ? 8 : 12) * 60 * 60 * 1000) return null;
    const scope: TokenScope = decoded.scope === "platform" ? "platform" : "staff";
    return {
      uid: decoded.uid,
      ...(decoded.tid ? { tid: decoded.tid } : {}),
      scope,
      iat: decoded.iat ?? 0,
    };
  } catch {
    return null;
  }
}

export function newCsrfToken(): string {
  return randomBytes(24).toString("base64url");
}

export interface CookieJar {
  get(name: string): { value: string } | undefined;
}

export function csrfMatches(jar: CookieJar, supplied: string | null, cookieName: string): boolean {
  const expected = jar.get(cookieName)?.value ?? "";
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Validate the double-submit header without ever falling back to Cookie.
 * A browser attaches cookies to cross-site requests automatically, so parsing
 * the token out of that same header would provide no CSRF protection at all.
 */
export function csrfHeaderMatches(
  jar: CookieJar,
  headers: Pick<Headers, "get">,
  cookieName: string,
  headerName = "x-csrf-token",
): boolean {
  return csrfMatches(jar, headers.get(headerName), cookieName);
}
