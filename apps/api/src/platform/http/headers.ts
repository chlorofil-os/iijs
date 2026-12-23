// AP-05 http, headers (specs/16 "## AP-05", behaviours 3, 8 and 9; doc 06 §1 "Versioning",
// §11; doc 08 "security headers"): the security headers of every response, the request id,
// the `ETag`/`If-None-Match` helper for catalog, schema and bundle, and the
// `Deprecation`/`Sunset` helper.
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { FastifyReply, FastifyRequest } from "fastify";

// --- Request id (behaviour 3) ---------------------------------------------------------------

export const REQUEST_ID_HEADER = "x-request-id";

// The id goes into logs, problems and audit rows, so a client value is taken only in a plain
// token form. (confirm: the accepted form; the specs say "accepted or minted" only)
const REQUEST_ID_FORMAT = /^[A-Za-z0-9._-]{8,128}$/;

/** The `X-Request-Id` of the request when it is well-formed, otherwise a new UUID. */
export function requestIdOf(request: IncomingMessage): string {
  const value = request.headers[REQUEST_ID_HEADER];
  return typeof value === "string" && REQUEST_ID_FORMAT.test(value) ? value : randomUUID();
}

// --- Security headers (behaviour 8) ---------------------------------------------------------

// The responses of this server are JSON, PDFs and downloads, never a page that loads
// resources: nothing may be loaded or framed. The CSP of the PWA shell belongs to whatever
// serves `index.html` (doc 20). (confirm: the specs name the headers, not their values)
const CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'";
// One year. (confirm: the max-age, and whether `includeSubDomains` fits the deployment's host)
const STRICT_TRANSPORT_SECURITY = "max-age=31536000";

/**
 * The headers every response carries. HSTS is sent when the public origin is https: a
 * browser ignores it over plain http, which only the development stack uses.
 */
export function securityHeaders(publicOrigin: string): Readonly<Record<string, string>> {
  const headers: Record<string, string> = {
    "content-security-policy": CONTENT_SECURITY_POLICY,
    "x-content-type-options": "nosniff",
  };
  if (publicOrigin.startsWith("https://")) headers["strict-transport-security"] = STRICT_TRANSPORT_SECURITY;
  return Object.freeze(headers);
}

// --- ETag (behaviour 8) ---------------------------------------------------------------------

/**
 * The entity tag of a response body or of a version marker (a rate-card checksum, a bundle
 * hash). It is weak (`W/`): responses are gzipped on the way out, so the bytes on the wire
 * differ from what was tagged.
 */
export function etagOf(content: string | Uint8Array): string {
  return `W/"${createHash("sha256").update(content).digest("base64url").slice(0, 32)}"`;
}

function opaqueTag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed;
}

/** `If-None-Match` against the tag, with the weak comparison of RFC 9110 §13.1.2. */
function matchesIfNoneMatch(header: string, tag: string): boolean {
  if (header.trim() === "*") return true;
  const wanted = opaqueTag(tag);
  return header.split(",").some((candidate) => opaqueTag(candidate) === wanted);
}

/**
 * Sets `ETag` on the reply. Returns true when the request's `If-None-Match` matches: the
 * reply is then a `304` and the handler returns without a body.
 *
 *   const tag = etagOf(card.checksum);
 *   if (etag(request, reply, tag)) return;
 *   return body;
 */
export function etag(request: FastifyRequest, reply: FastifyReply, tag: string): boolean {
  void reply.header("etag", tag);
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const ifNoneMatch = request.headers["if-none-match"];
  if (typeof ifNoneMatch !== "string" || !matchesIfNoneMatch(ifNoneMatch, tag)) return false;
  void reply.code(304);
  return true;
}

// --- Deprecation and Sunset (behaviour 9, doc 06 §1 "Versioning") ---------------------------

/**
 * Marks the response of a deprecated endpoint: `Deprecation` (RFC 9745, the instant the
 * deprecation took or takes effect) and, when a removal date is set, `Sunset` (RFC 8594).
 */
export function deprecated(reply: FastifyReply, at: { deprecatedAt: Date; sunsetAt?: Date }): void {
  void reply.header("deprecation", `@${Math.floor(at.deprecatedAt.getTime() / 1000)}`);
  if (at.sunsetAt !== undefined) void reply.header("sunset", at.sunsetAt.toUTCString());
}

// --- Caps (behaviour 9, doc 06 §11) ---------------------------------------------------------

/** JSON request bodies: 256 KB. */
export const JSON_BODY_LIMIT_BYTES = 256 * 1024;
/** Uploads: 5 MB. */
export const UPLOAD_LIMIT_BYTES = 5 * 1024 * 1024;
