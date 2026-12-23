// Shared by the WS-* units: the HTTP-agnostic request and response of a contract handler, the
// RFC 9457 problem body and the entity-tag helpers. The handlers of WS-01 and WS-07 are plain
// functions `(request) => Promise<response>`; the HTTP base (AP-05) mounts them as routes and
// copies status, headers and body to the wire. Nothing here knows Fastify.
//
// Problem types and shapes follow the ChloroFilOS contract (`@chlorofil-os/core`
// dist/contract/openapi.d.ts, components.responses).
import type { Actor } from "../platform/db/index.js";

/** Contract Role: what a caller may do on a card subtree (L4). */
export type Role = "viewer" | "editor" | "owner";

export const ROLE_RANK: Readonly<Record<Role, number>> = { viewer: 1, editor: 2, owner: 3 };

export function isRole(value: unknown): value is Role {
  return value === "viewer" || value === "editor" || value === "owner";
}

/**
 * Who calls a contract route, resolved by AP-00 from the IAM-04 session (WS-07). `actor` is the
 * AP-02 actor every workspace statement of the request runs as.
 */
export interface Caller {
  /** `iam.users.user_id`; as text it is the contract's `user` principal id (doc 05 §2). */
  readonly userId: string;
  /** Role names of the user (IAM-01). */
  readonly roles: readonly string[];
  readonly actor: Actor;
  /** The IAM-04 session; null for the development stand-in (no session). */
  readonly sessionId: string | null;
  /** How the caller authenticated. */
  readonly via: "cookie" | "bearer" | "ticket" | "development";
  /** Holds a staff role (operations, finance, tariff admin, super admin). */
  readonly staff: boolean;
}

/** One request as a handler sees it. Header names are lower case. */
export interface HandlerRequest {
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string | undefined>>;
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The parsed JSON body; undefined when there is none. */
  readonly body?: unknown;
  /**
   * The authenticated caller. Undefined where the route layer resolves none (the handlers' own
   * tests: no access check), null for an anonymous request.
   */
  readonly caller?: Caller | null;
}

/** What the route sends: `body` undefined means no body (204, 304). */
export interface HandlerResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export type Handler = (request: HandlerRequest) => Promise<HandlerResponse>;

export const PROBLEM_CONTENT_TYPE = "application/problem+json";
export const JSON_CONTENT_TYPE = "application/json";

/** The contract's problem type URIs (x-chlorofil-problem-types) the WS units use. */
export const ProblemType = {
  validationFailed: "urn:chlorofil:problem:validation-failed",
  notFound: "urn:chlorofil:problem:not-found",
  idConflict: "urn:chlorofil:problem:id-conflict",
  preconditionFailed: "urn:chlorofil:problem:precondition-failed",
  preconditionRequired: "urn:chlorofil:problem:precondition-required",
  payloadTooLarge: "urn:chlorofil:problem:payload-too-large",
} as const;

export interface FieldError {
  /** JSON Pointer (RFC 6901) into the body. */
  pointer: string;
  detail: string;
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): HandlerResponse {
  return { status, headers: { "content-type": JSON_CONTENT_TYPE, ...headers }, body };
}

export function problem(
  status: number,
  type: string,
  title: string,
  extra: Record<string, unknown> = {},
): HandlerResponse {
  return { status, headers: { "content-type": PROBLEM_CONTENT_TYPE }, body: { type, title, status, ...extra } };
}

export function notFound(): HandlerResponse {
  return problem(404, ProblemType.notFound, "Not found");
}

export function unauthenticated(): HandlerResponse {
  return problem(401, "urn:chlorofil:problem:unauthenticated", "Authentication required");
}

export function forbidden(detail: string): HandlerResponse {
  return problem(403, "urn:chlorofil:problem:forbidden", "Not allowed", { detail });
}

export function validationFailed(errors: FieldError[]): HandlerResponse {
  return problem(400, ProblemType.validationFailed, "Request is invalid", { errors });
}

export function preconditionFailed(currentRev: string | null): HandlerResponse {
  return problem(412, ProblemType.preconditionFailed, "Resource changed", { currentRev });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The workspace id in canonical (lower-case) form, or null when it is not a UUID. */
export function workspaceIdOf(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

/** The strong entity tag of a revision: `"<rev>"`. */
export function etagOf(rev: string): string {
  return `"${rev}"`;
}

/**
 * The entity tags of an If-Match / If-None-Match header (RFC 9110 §13.1): `"*"` for the wildcard,
 * otherwise each tag with its weakness. Unparseable members are dropped.
 */
export type EntityTags = "*" | { opaque: string; weak: boolean }[];

export function parseEntityTags(header: string): EntityTags {
  if (header.trim() === "*") return "*";
  const tags: { opaque: string; weak: boolean }[] = [];
  for (const match of header.matchAll(/(W\/)?"([^"]*)"/g)) {
    tags.push({ opaque: match[2] ?? "", weak: match[1] !== undefined });
  }
  return tags;
}
