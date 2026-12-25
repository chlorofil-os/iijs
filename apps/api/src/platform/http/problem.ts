// AP-05 http, problems (specs/16 "## AP-05", behaviour 1; doc 06 §1 "Errors"; S10, S12):
// every failure is an RFC 9457 `application/problem+json` body with the real HTTP status.
// `code`, `errors` and `request_id` are extension members. Nothing of an internal exception
// (message, stack, SQL) ever reaches a response: an error that is not a ProblemError becomes
// a bare 500.
import { STATUS_CODES } from "node:http";

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  code: string;
  errors?: Record<string, string[]>;
  request_id: string;
}

export const PROBLEM_CONTENT_TYPE = "application/problem+json; charset=utf-8";

// (confirm: the specs give no problem type URIs; "about:blank" is the RFC 9457 default and
// makes `title` the HTTP status phrase)
const PROBLEM_TYPE = "about:blank";

/**
 * The codes this unit owns (LLD "Errors"): `validation_failed`, `too_many_attempts` and one
 * generic code per status. (confirm: the names of the generic codes; the specs list the
 * statuses only. 415 is added because Fastify answers it for an unsupported content type.)
 */
const KNOWN_STATUS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  validation_failed: 422,
  too_many_attempts: 429,
  internal_error: 500,
} as const;

export type KnownProblemCode = keyof typeof KNOWN_STATUS;

export interface ProblemInit {
  /** Required for a code this unit does not own (`session_expired`, `step_up_required`, …). */
  status?: number;
  /** Text for the caller. Never an exception message. */
  detail?: string;
  /** Field path → messages. */
  errors?: Record<string, string[]>;
  /** Sent as `Retry-After` (whole seconds); required with `too_many_attempts` (doc 06 §1). */
  retryAfterSeconds?: number;
  /** Further members of the problem document (RFC 9457 §3.2), such as `action` of `step_up_required`. */
  extensions?: Readonly<Record<string, string>>;
}

/** A failure a handler, hook or guard throws; the app turns it into the problem response. */
export class ProblemError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string | undefined;
  readonly errors: Record<string, string[]> | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly extensions: Readonly<Record<string, string>>;

  constructor(code: string, status: number, init: ProblemInit = {}) {
    super(code);
    this.name = "ProblemError";
    this.code = code;
    this.status = status;
    this.detail = init.detail;
    this.errors = init.errors;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.extensions = init.extensions ?? {};
  }
}

function isKnownCode(code: string): code is KnownProblemCode {
  return Object.hasOwn(KNOWN_STATUS, code);
}

/**
 * Builds the error to throw: `throw problem("not_found")`,
 * `throw problem("too_many_attempts", { retryAfterSeconds })`,
 * `throw problem("session_expired", { status: 401 })`.
 */
export function problem(code: "too_many_attempts", init: ProblemInit & { retryAfterSeconds: number }): ProblemError;
export function problem(code: Exclude<KnownProblemCode, "too_many_attempts">, init?: ProblemInit): ProblemError;
export function problem(code: string, init: ProblemInit & { status: number }): ProblemError;
export function problem(code: string, init: ProblemInit = {}): ProblemError {
  const status = init.status ?? (isKnownCode(code) ? KNOWN_STATUS[code] : undefined);
  if (status === undefined || !Number.isInteger(status) || status < 400 || status > 599) {
    // A programming error of the calling unit; it surfaces as a 500 like any other exception.
    throw new TypeError(`problem("${code}") needs an HTTP error status`);
  }
  return new ProblemError(code, status, init);
}

/** The response body of a ProblemError. */
export function toProblem(error: ProblemError, requestId: string): Problem {
  const body: Problem = {
    ...error.extensions,
    type: PROBLEM_TYPE,
    title: STATUS_CODES[error.status] ?? "Error",
    status: error.status,
    code: error.code,
    request_id: requestId,
  };
  if (error.detail !== undefined) body.detail = error.detail;
  if (error.errors !== undefined) body.errors = error.errors;
  return body;
}

// Fastify's own client errors (malformed JSON, body over the cap, unsupported content type,
// unknown route) carry a `statusCode`; the generic code of that status is answered, never
// Fastify's message.
const GENERIC_BY_STATUS: Readonly<Record<number, KnownProblemCode>> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
};

/** What PostgreSQL raises for text it cannot store: a zero byte in a value (22021), `\u0000` in a JSON document (22P05). */
const UNSTORABLE_TEXT: ReadonlySet<unknown> = new Set(["22021", "22P05"]);

/** The error is PostgreSQL refusing text of the request it cannot store: the client's input, not a fault of the server. */
export function isUnstorableText(error: unknown): boolean {
  return typeof error === "object" && error !== null && UNSTORABLE_TEXT.has((error as { code?: unknown }).code);
}

/**
 * Any thrown value → the ProblemError to answer. A ProblemError passes through; a Fastify
 * client error becomes the generic problem of its status (400 when the status has none);
 * everything else is `internal_error` (500) with no detail.
 */
export function asProblemError(error: unknown): ProblemError {
  if (error instanceof ProblemError) return error;
  if (isUnstorableText(error)) {
    return new ProblemError("validation_failed", KNOWN_STATUS.validation_failed, { detail: "The request holds a character that cannot be stored" });
  }
  if (typeof error === "object" && error !== null) {
    const { statusCode, code } = error as { statusCode?: unknown; code?: unknown };
    // Fastify's JSON parser answers a malformed body with the parser's own SyntaxError, only
    // `statusCode = 400` set on it and no `FST_` code; it is a client error all the same.
    const isFastifyError = (typeof code === "string" && code.startsWith("FST_")) || (error instanceof SyntaxError && statusCode === 400);
    if (isFastifyError && typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      const generic = GENERIC_BY_STATUS[statusCode] ?? "bad_request";
      return new ProblemError(generic, KNOWN_STATUS[generic]);
    }
  }
  return new ProblemError("internal_error", KNOWN_STATUS.internal_error);
}
