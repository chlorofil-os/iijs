// IAM-04 sessions, cookies (specs/16 "## IAM-04", behaviour 1; doc 06 §1 "Auth"; S3, S15).
// The PWA's session is an httpOnly `__Host-` cookie; the CSRF token reaches the client in a
// readable `__Host-` cookie (and in the sign-in response) and comes back in the AP-05 header,
// where it is checked against `iam.sessions.csrf_token_hash`. A page of another site can neither
// read the cookie nor set the header. `__Host-` forces Secure, Path=/ and no Domain.
// No cookie plugin is installed: the parser and the Set-Cookie writer are the few lines here.
//
// (confirm: the cookie names, SameSite=Lax, and the readable CSRF cookie as the way the client
// learns the token after a reload; doc 19 WEB-02 leaves the transport to AP-05 / IAM-04)
export const SESSION_COOKIE = "__Host-calc_session";
export const CSRF_COOKIE = "__Host-calc_csrf";
/** The client-held random device id (doc 05: `device_id` is a client-held random uuid). */
export const DEVICE_COOKIE = "__Host-calc_device";

/** One year. (confirm: lifetime of the device id cookie) */
const DEVICE_MAX_AGE_SECONDS = 365 * 24 * 3600;
const TOKEN_VALUE = /^[A-Za-z0-9_.-]{16,512}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every `name=value` pair of a Cookie header; the first of a repeated name wins. */
export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (header === undefined) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!cookies.has(name)) cookies.set(name, value);
  }
  return cookies;
}

/** The session token of a Cookie header, if it has the shape of one. */
export function sessionTokenOf(header: string | undefined): string | undefined {
  const value = parseCookies(header).get(SESSION_COOKIE);
  return value !== undefined && TOKEN_VALUE.test(value) ? value : undefined;
}

export function deviceIdOf(header: string | undefined): string | undefined {
  const value = parseCookies(header).get(DEVICE_COOKIE);
  return value !== undefined && UUID.test(value) ? value.toLowerCase() : undefined;
}

export function hostCookie(name: string, value: string, maxAgeSeconds: number, httpOnly: boolean): string {
  const parts = [`${name}=${value}`, "Path=/", "Secure", "SameSite=Lax", `Max-Age=${String(Math.max(0, Math.floor(maxAgeSeconds)))}`];
  if (httpOnly) parts.push("HttpOnly");
  return parts.join("; ");
}

/** Set-Cookie values of a new cookie session. Both cookies end with the session's absolute expiry. */
export function sessionCookies(input: { token: string; csrfToken: string; deviceId: string; maxAgeSeconds: number }): string[] {
  return [
    hostCookie(SESSION_COOKIE, input.token, input.maxAgeSeconds, true),
    hostCookie(CSRF_COOKIE, input.csrfToken, input.maxAgeSeconds, false),
    hostCookie(DEVICE_COOKIE, input.deviceId, DEVICE_MAX_AGE_SECONDS, true),
  ];
}

/** Set-Cookie values that delete the session cookies (logout). The device id stays. */
export function clearedSessionCookies(): string[] {
  return [hostCookie(SESSION_COOKIE, "", 0, true), hostCookie(CSRF_COOKIE, "", 0, false)];
}
