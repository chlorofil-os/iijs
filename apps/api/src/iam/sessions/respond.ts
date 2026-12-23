// IAM-04 sessions, what a sign-in answers (doc 06 §2: "Successful login endpoints return a
// session (cookie, or `{access_token, refresh_token, expires_in, user, is_new, auth_level}` for
// bearer clients)"). Used by every sign-in unit (IAM-05 to IAM-08) and the development sign-in.
import type { FastifyReply, FastifyRequest } from "fastify";
import { deviceIdOf, sessionCookies } from "./cookies.js";
import type { DeviceInfo, IssuedSession } from "./sessions.js";

/** (confirm: cap of the stored user agent; the column is free text) */
const USER_AGENT_MAX = 512;

/** The device of a sign-in request: the device cookie (or a new id), the user agent and the address. */
export function deviceInfoOf(request: FastifyRequest, deviceLabel?: string): DeviceInfo {
  const device: DeviceInfo = { ipAddress: request.ip };
  const deviceId = deviceIdOf(request.headers.cookie);
  if (deviceId !== undefined) device.deviceId = deviceId;
  const userAgent = request.headers["user-agent"];
  if (typeof userAgent === "string" && userAgent !== "") device.userAgent = userAgent.slice(0, USER_AGENT_MAX);
  if (deviceLabel !== undefined && deviceLabel.trim() !== "") device.deviceLabel = deviceLabel.trim().slice(0, 100);
  return device;
}

/**
 * Sets the cookies of a cookie session and returns the response body; `extra` adds the
 * caller's members (`user`, `is_new`). The CSRF token is in the body as well as in its cookie.
 */
export function sessionResponse(reply: FastifyReply, issued: IssuedSession, extra: Record<string, unknown> = {}): Record<string, unknown> {
  if (issued.kind === "cookie") {
    if (issued.cookieToken === undefined || issued.csrfToken === undefined) throw new Error("sessionResponse: cookie session without tokens");
    void reply.header(
      "set-cookie",
      sessionCookies({ token: issued.cookieToken, csrfToken: issued.csrfToken, deviceId: issued.deviceId, maxAgeSeconds: issued.absoluteSeconds }),
    );
    void reply.header("cache-control", "no-store");
    return {
      ...extra,
      auth_level: issued.authLevel,
      csrf_token: issued.csrfToken,
      idle_expires_at: issued.idleExpiresAt,
      absolute_expires_at: issued.absoluteExpiresAt,
    };
  }
  void reply.header("cache-control", "no-store");
  return {
    ...extra,
    access_token: issued.accessToken,
    refresh_token: issued.refreshToken,
    expires_in: issued.expiresIn,
    auth_level: issued.authLevel,
  };
}
