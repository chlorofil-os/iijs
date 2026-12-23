// WEB-02 api-client (specs/19 "## WEB-02" behaviour 3, Errors): every failure of a domain API call
// is a ProblemError. A non-2xx response is read as RFC 9457 `application/problem+json` (doc 06 §1,
// contract schema Problem); a failure with no response (network, abort) gets a code of its own, so
// the UI never sees a raw exception.
import type { Problem } from "@calc-v2/domain-types";

/** Code of a request that got no response (offline, DNS, TLS, connection reset). */
export const NETWORK_CODE = "network";
/** Code of a request the caller aborted through its `signal`. */
export const ABORTED_CODE = "aborted";

/** A failed domain API call, carrying the problem document the server sent (or one made up for it). */
export class ProblemError extends Error {
  override readonly name = "ProblemError";
  /** HTTP status; 0 when there was no response. */
  readonly status: number;
  /** Stable machine-readable code (`validation_failed`, `step_up_required`, `network`, …). */
  readonly code: string;
  /** Field errors, field path to messages, passed to forms unchanged. */
  readonly errors?: Readonly<Record<string, readonly string[]>>;
  /** Id of the request, also in the server logs. */
  readonly requestId?: string;
  /** Problem `type` URI; `about:blank` when none. */
  readonly type: string;
  /** Explanation specific to this occurrence. */
  readonly detail?: string;
  /** Extension members of the problem other than the standard ones (for example `action` of `step_up_required`). */
  readonly extensions: Readonly<Record<string, unknown>>;

  constructor(
    init: {
      status: number;
      code: string;
      title: string;
      type?: string;
      detail?: string;
      errors?: Readonly<Record<string, readonly string[]>>;
      requestId?: string;
      extensions?: Readonly<Record<string, unknown>>;
    },
    options?: ErrorOptions,
  ) {
    super(init.title, options);
    this.status = init.status;
    this.code = init.code;
    this.type = init.type ?? "about:blank";
    this.extensions = init.extensions ?? {};
    if (init.detail !== undefined) this.detail = init.detail;
    if (init.errors !== undefined) this.errors = init.errors;
    if (init.requestId !== undefined) this.requestId = init.requestId;
  }

  /** The `action` extension member of a `403 step_up_required` (doc 06 §2), when the server sent one. */
  get action(): string | undefined {
    const action = this.extensions["action"];
    return typeof action === "string" ? action : undefined;
  }
}

/** True when `value` is a ProblemError, optionally with the given `code`. */
export function isProblem(value: unknown, code?: string): value is ProblemError {
  return value instanceof ProblemError && (code === undefined || value.code === code);
}

const STANDARD_MEMBERS = new Set(["type", "title", "status", "detail", "instance", "code", "errors", "request_id"]);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` as field errors when it has the shape `{field: string[]}`; otherwise undefined. */
function fieldErrors(value: unknown): Record<string, string[]> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [field, messages] of Object.entries(value)) {
    if (!Array.isArray(messages)) continue;
    out[field] = messages.filter((m): m is string => typeof m === "string");
  }
  return out;
}

const textOr = (value: unknown, fallback: string): string => (typeof value === "string" && value !== "" ? value : fallback);

/**
 * The ProblemError of a non-2xx `response`. The body is read as a problem document when it is JSON
 * (`application/problem+json` or `application/json`); a body of another kind (a proxy's HTML page,
 * an empty 502) still gives a ProblemError, with code `http_<status>`.
 */
export async function problemFromResponse(response: Response): Promise<ProblemError> {
  const fallbackCode = `http_${String(response.status)}`;
  const fallbackTitle = response.statusText || `HTTP ${String(response.status)}`;
  const headerRequestId = response.headers.get("x-request-id") ?? undefined;
  let body: unknown;
  const type = response.headers.get("content-type") ?? "";
  if (/\bjson\b/i.test(type)) {
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
  }
  if (!isRecord(body)) {
    return new ProblemError({
      status: response.status,
      code: fallbackCode,
      title: fallbackTitle,
      ...(headerRequestId === undefined ? {} : { requestId: headerRequestId }),
    });
  }
  const problem = body as Partial<Problem> & Readonly<Record<string, unknown>>;
  const extensions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(problem)) {
    if (!STANDARD_MEMBERS.has(key)) extensions[key] = value;
  }
  const errors = fieldErrors(problem.errors);
  const requestId = typeof problem.request_id === "string" ? problem.request_id : headerRequestId;
  return new ProblemError({
    status: typeof problem.status === "number" ? problem.status : response.status,
    code: textOr(problem.code, fallbackCode),
    title: textOr(problem.title, fallbackTitle),
    type: textOr(problem.type, "about:blank"),
    ...(typeof problem.detail === "string" ? { detail: problem.detail } : {}),
    ...(errors === undefined ? {} : { errors }),
    ...(requestId === undefined ? {} : { requestId }),
    extensions,
  });
}

/** The ProblemError of a request that got no response: `aborted` when the caller aborted it, else `network`. */
export function problemFromFailure(cause: unknown): ProblemError {
  const aborted = cause instanceof DOMException && cause.name === "AbortError";
  return new ProblemError(
    {
      status: 0,
      code: aborted ? ABORTED_CODE : NETWORK_CODE,
      title: aborted ? "The request was cancelled" : "The server could not be reached",
    },
    { cause },
  );
}
