/** Next standalone may normalize the internal URL to localhost. The actual
 * request Host and proxy protocol identify the browser-facing origin. */
export function guestMutationAllowed(headers: Headers, requestUrl: URL): boolean {
  if (!/^application\/json(?:\s*;|$)/i.test(headers.get("content-type") ?? "")) return false;
  const origin = headers.get("origin");
  if (!origin) return true; // JSON-only native clients; HTML forms cannot use this media type.
  try {
    const protocol = headers.get("x-forwarded-proto")?.split(",")[0].trim();
    const scheme = protocol === "http" || protocol === "https" ? `${protocol}:` : requestUrl.protocol;
    const expected = new URL(`${scheme}//${headers.get("host") || requestUrl.host}`);
    return new URL(origin).origin === expected.origin;
  } catch { return false; }
}
