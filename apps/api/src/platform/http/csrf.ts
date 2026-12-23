// AP-05 http, CSRF (specs/16 "## AP-05", behaviour 7; doc 06 §1 "Auth"; S15): on a cookie
// session every state-changing method needs the CSRF token, which is checked against
// `iam.sessions.csrf_token_hash`. Bearer requests skip the check.
//
// This unit may import AP-01 and AP-15 only (doc 14 §3.2): it can neither read `iam.sessions`
// (IAM-04) nor hash a token (AP-06). The comparison is therefore a port (doc 14 §6 pattern):
// AP-00 hands the implementation of IAM-04 to `createApp`.
// (confirm: the port and its shape; the specs name the rule, not how it reaches this unit)
import type { FastifyRequest } from "fastify";
import { problem } from "./problem.js";

// (confirm: the header name; doc 19 WEB-02 leaves it to this unit)
export const CSRF_HEADER = "x-csrf-token";

/**
 * - `valid`: the request has a cookie session and the token matches its `csrf_token_hash`.
 * - `invalid`: the request has a cookie session and the token is missing or does not match.
 * - `no_session`: the request carries no session cookie, so there is no ambient credential
 *   to forge (sign-in start, OTP request). The access rule of the route decides what an
 *   anonymous caller may do.
 */
export type CsrfOutcome = "valid" | "invalid" | "no_session";

/** Implemented by IAM-04, registered by AP-00. The comparison must be constant-time (AP-06). */
export interface CsrfVerifier {
  verify(input: { cookieHeader: string | undefined; token: string | undefined }): Promise<CsrfOutcome>;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** True when the request authenticates with `Authorization: Bearer …`. */
function isBearer(request: FastifyRequest): boolean {
  const authorization = request.headers.authorization;
  return typeof authorization === "string" && /^Bearer /i.test(authorization);
}

/**
 * The hook that `route()` puts in front of every route.
 *
 * A bearer request skips the check: a browser cannot be made to send an `Authorization`
 * header across sites. This holds only while the session layer (IAM-04) never falls back to
 * the cookie on a request that carries an `Authorization` header.
 */
export function requireCsrf(verifier: CsrfVerifier): (request: FastifyRequest) => Promise<void> {
  return async (request) => {
    if (SAFE_METHODS.has(request.method) || isBearer(request)) return;
    const header = request.headers[CSRF_HEADER];
    const token = typeof header === "string" && header !== "" ? header : undefined;
    const outcome = await verifier.verify({ cookieHeader: request.headers.cookie, token });
    if (outcome === "valid" || outcome === "no_session") return;
    // (confirm: the code; the specs list no CSRF error code, so the generic 403 is answered)
    throw problem("forbidden", { detail: "CSRF token missing or invalid" });
  };
}
