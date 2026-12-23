// WEB-02 api-client (specs/19 "## WEB-02"): the only place in apps/web that calls `fetch` for the
// domain API (`/api/v1`, doc 06). `request` is the untyped core; `api.get/post/patch/put/del` type
// it from the paths of the contract (DT-01), so a change of the contract's shape breaks the build
// of every caller.
//
// Money and percentages stay strings end to end (behaviour 8): bodies are read with
// `Response.json()`, which keeps the contract's decimal strings as strings, and nothing here
// converts them.
import type { paths } from "@calc-v2/domain-types";
import { IDEMPOTENCY_HEADER, idempotencyKeyFor } from "./idempotency";
import { isProblem, ProblemError, problemFromFailure, problemFromResponse } from "./problem";
import { currentStepUpHandler, notifySessionExpired } from "./step-up";

// ---------------------------------------------------------------------------------------------
// Configuration

/** Base of the domain API. `config.json` `apiBase` replaces it at start (WEB-01). */
let baseUrl = "/api/v1";

/**
 * The cookie the CSRF token is read from and the header it is sent in: the names AP-05 and IAM
 * sessions use (apps/api `CSRF_COOKIE` `__Host-calc_csrf`, `CSRF_HEADER` `x-csrf-token`).
 * (confirm: the contract's CsrfToken parameter names the header `X-XSRF-TOKEN`, itself a confirm;
 * the server checks `x-csrf-token`, which is what is sent here.)
 */
let csrf = { cookie: "__Host-calc_csrf", header: "X-CSRF-Token" };

/** Sets the base URL of the domain API (`config.json` `apiBase`) and, optionally, the CSRF cookie and header. */
export function configureApiClient(options: {
  baseUrl: string;
  csrf?: { cookie: string; header: string };
}): void {
  baseUrl = options.baseUrl.replace(/\/+$/, "");
  if (options.csrf !== undefined) csrf = { ...options.csrf };
}

// ---------------------------------------------------------------------------------------------
// The untyped core

/** Marker in `data` of a `304 Not Modified`: the copy the caller holds (named by its `etag`) is current. */
export const NOT_MODIFIED: unique symbol = Symbol("not-modified");

/** A successful answer. */
export interface ApiResponse<T> {
  readonly data: T;
  readonly status: number;
  /** The `ETag` header, when the server sent one. */
  readonly etag?: string;
}

/** The answer `304 Not Modified` to a request with `etag`. */
export interface NotModifiedResponse {
  readonly data: typeof NOT_MODIFIED;
  readonly status: 304;
  readonly etag?: string;
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface RequestOptions {
  /** JSON body, or a FormData sent as `multipart/form-data` (file imports, doc 06 §6, §8). */
  readonly body?: unknown;
  /**
   * Sends an `Idempotency-Key`: `true` mints one for this action, a string reuses the caller's key
   * of the same logical action (see idempotency.ts). The step-up retry always reuses the key.
   */
  readonly idempotent?: boolean | string;
  /** The ETag of the copy the caller holds; sent as `If-None-Match`, a `304` gives NOT_MODIFIED. */
  readonly etag?: string;
  /** Query parameters; `undefined` members are left out. */
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** Cancels the request; the rejection is a ProblemError with code `aborted`. */
  readonly signal?: AbortSignal;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** The CSRF token from its cookie, or undefined when the cookie is not set. */
function csrfToken(): string | undefined {
  const prefix = `${csrf.cookie}=`;
  const cookie = document.cookie.split("; ").find((c) => c.startsWith(prefix));
  return cookie === undefined ? undefined : decodeURIComponent(cookie.slice(prefix.length));
}

/**
 * The absolute URL of `path` under the domain API with `query`, for what the browser fetches by
 * itself: a server-generated export or file opened as a link (the session cookie goes with it,
 * same origin). Every call that reads an answer goes through `request`.
 */
export function apiUrl(path: string, query?: RequestOptions["query"]): string {
  return urlOf(path, query);
}

function urlOf(path: string, query: RequestOptions["query"]): string {
  const url = `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  if (query === undefined) return url;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) search.append(key, String(value));
  }
  const text = search.toString();
  return text === "" ? url : `${url}?${text}`;
}

/** One fetch, mapped to a response or a ProblemError. */
async function send<T>(
  method: Method,
  path: string,
  opts: RequestOptions,
  idempotencyKey: string | undefined,
): Promise<ApiResponse<T> | NotModifiedResponse> {
  const headers = new Headers({ Accept: "application/json, application/problem+json" });
  const multipart = opts.body instanceof FormData;
  // A FormData body sets its own multipart boundary; any other body is JSON.
  if (opts.body !== undefined && !multipart) headers.set("Content-Type", "application/json");
  if (!SAFE_METHODS.has(method)) {
    const token = csrfToken();
    if (token !== undefined) headers.set(csrf.header, token);
  }
  if (idempotencyKey !== undefined) headers.set(IDEMPOTENCY_HEADER, idempotencyKey);
  if (opts.etag !== undefined) headers.set("If-None-Match", opts.etag);

  let response: Response;
  try {
    response = await fetch(urlOf(path, opts.query), {
      method,
      headers,
      // Same origin (doc 20 §5); the session is the httpOnly `__Host-` cookie, never a token in
      // JavaScript storage (behaviour 1).
      credentials: "include",
      // Freshness is the server's ETag, not the HTTP cache: a stale copy must never be read as current.
      cache: "no-store",
      ...(opts.body === undefined ? {} : { body: multipart ? (opts.body as FormData) : JSON.stringify(opts.body) }),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    });
  } catch (cause) {
    throw problemFromFailure(cause);
  }

  const etag = response.headers.get("etag") ?? undefined;
  const withEtag = etag === undefined ? {} : { etag };
  if (response.status === 304) return { data: NOT_MODIFIED, status: 304, ...withEtag };
  if (!response.ok) throw await problemFromResponse(response);
  if (response.status === 204 || response.status === 205) {
    return { data: undefined as T, status: response.status, ...withEtag };
  }
  let data: T;
  try {
    const text = await response.text();
    data = (text === "" ? undefined : JSON.parse(text)) as T;
  } catch (cause) {
    throw new ProblemError(
      { status: response.status, code: "invalid_response", title: "The server's answer could not be read" },
      { cause },
    );
  }
  return { data, status: response.status, ...withEtag };
}

/**
 * Calls the domain API. Rejects only with a ProblemError:
 * - non-2xx → the server's problem document (behaviour 3);
 * - `401 session_expired` → the session-expired handler runs, then the rejection (behaviour 6);
 * - `403 step_up_required` → the step-up handler runs with the problem's `action`; on success the
 *   request is retried once with the same idempotency key, and a second `403` is thrown (behaviour 5);
 * - no response → code `network` (or `aborted`).
 * A `304` (only with `etag`) resolves to NotModifiedResponse.
 */
export async function request<T>(
  method: Method,
  path: string,
  opts: RequestOptions = {},
): Promise<ApiResponse<T> | NotModifiedResponse> {
  const idempotencyKey = idempotencyKeyFor(opts.idempotent);
  try {
    return await send<T>(method, path, opts, idempotencyKey);
  } catch (error) {
    if (!(error instanceof ProblemError)) throw error;
    if (error.status === 401 && error.code === "session_expired") {
      notifySessionExpired();
      throw error;
    }
    if (error.status !== 403 || error.code !== "step_up_required") throw error;
    const handler = currentStepUpHandler();
    // (confirm: doc 06 §2 says the 403 carries `{action}`; a problem without it still opens the
    // modal, with an empty action.)
    if (handler === undefined) throw error;
    let confirmed: boolean;
    try {
      confirmed = await handler(error.action ?? "");
    } catch {
      confirmed = false;
    }
    if (!confirmed) throw error;
    // Exactly one retry, with the same idempotency key; a second 403 (or any failure) is the
    // caller's. A session that expired meanwhile still goes to sign-in.
    try {
      return await send<T>(method, path, opts, idempotencyKey);
    } catch (retryError) {
      if (isProblem(retryError, "session_expired") && retryError.status === 401) notifySessionExpired();
      throw retryError;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Typed by the contract (DT-01)

type Lower = "get" | "post" | "put" | "patch" | "delete";

/** The paths of the contract that have an operation for `M`. */
export type PathsWith<M extends Lower> = {
  [P in keyof paths]: [NonNullable<paths[P][M]>] extends [never] ? never : P;
}[keyof paths];

/** The operation of `P` and `M`. */
type Op<P extends keyof paths, M extends Lower> = NonNullable<paths[P][M]>;

type SuccessStatus = 200 | 201 | 202 | 203 | 204;
type JsonOf<R> = R extends { content: { "application/json": infer B } } ? B : undefined;

/** The JSON body of the operation's success answers (`undefined` for `204`). */
export type SuccessBody<O> = O extends { responses: infer R }
  ? { [S in keyof R & SuccessStatus]: JsonOf<R[S]> }[keyof R & SuccessStatus]
  : never;

/** The JSON request body of the operation. */
export type RequestBody<O> = O extends { requestBody: { content: { "application/json": infer B } } } ? B : never;

type PathParams<O> = O extends { parameters: { path: infer PP } } ? { readonly params: PP } : { readonly params?: undefined };

type QueryParams<O> = O extends { parameters: { query: infer Q } }
  ? { readonly query: Q }
  : O extends { parameters: { query?: infer Q } }
    ? [Q] extends [undefined]
      ? { readonly query?: undefined }
      : { readonly query?: Q }
    : { readonly query?: undefined };

type Common = Pick<RequestOptions, "signal">;

/** Options of a typed call: path and query parameters as the contract declares them. */
export type CallOptions<O> = PathParams<O> & QueryParams<O> & Common;

/** Options of a typed write: as CallOptions, with the idempotency key. */
export type WriteOptions<O> = CallOptions<O> & Pick<RequestOptions, "idempotent">;

/** Optional when every member is optional. */
type Args<T> = {} extends T ? [opts?: T] : [opts: T];

/** `template` with each `{name}` replaced by the encoded value of `params[name]`. */
function fillPath(template: string, params: unknown): string {
  if (params === undefined || params === null) return template;
  const values = params as Readonly<Record<string, unknown>>;
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined || value === null) throw new TypeError(`api-client: path parameter ${name} is missing`);
    return encodeURIComponent(String(value));
  });
}

interface LooseOptions {
  readonly params?: unknown;
  readonly query?: unknown;
  readonly signal?: AbortSignal;
  readonly idempotent?: boolean | string;
}

function coreOptions(opts: LooseOptions | undefined, extra: Partial<RequestOptions>): RequestOptions {
  return {
    ...extra,
    ...(opts?.query === undefined ? {} : { query: opts.query as NonNullable<RequestOptions["query"]> }),
    ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
    ...(opts?.idempotent === undefined ? {} : { idempotent: opts.idempotent }),
  };
}

/** The response of a call made without `etag`, which cannot be a 304. */
function fresh<T>(response: ApiResponse<T> | NotModifiedResponse): ApiResponse<T> {
  if (response.data === NOT_MODIFIED) {
    throw new ProblemError({ status: 304, code: "unexpected_not_modified", title: "Unexpected 304 Not Modified" });
  }
  return response as ApiResponse<T>;
}

async function call<T>(method: Method, path: string, opts: LooseOptions | undefined, extra: Partial<RequestOptions> = {}) {
  return fresh(await request<T>(method, fillPath(path, opts?.params), coreOptions(opts, extra)));
}

/** The domain API, typed by the contract. Every call rejects only with ProblemError. */
export const api = {
  get<P extends PathsWith<"get">>(path: P, ...[opts]: Args<CallOptions<Op<P, "get">>>): Promise<ApiResponse<SuccessBody<Op<P, "get">>>> {
    return call<SuccessBody<Op<P, "get">>>("GET", path, opts as LooseOptions | undefined);
  },

  /**
   * GET with `If-None-Match: etag`: NotModifiedResponse when the copy named by `etag` is current
   * (behaviour 7), else the new copy and its ETag.
   */
  async getIfChanged<P extends PathsWith<"get">>(
    path: P,
    etag: string | undefined,
    ...[opts]: Args<CallOptions<Op<P, "get">>>
  ): Promise<ApiResponse<SuccessBody<Op<P, "get">>> | NotModifiedResponse> {
    const loose = opts as LooseOptions | undefined;
    return request<SuccessBody<Op<P, "get">>>(
      "GET",
      fillPath(path, loose?.params),
      coreOptions(loose, etag === undefined ? {} : { etag }),
    );
  },

  post<P extends PathsWith<"post">>(
    path: P,
    body: RequestBody<Op<P, "post">>,
    ...[opts]: Args<WriteOptions<Op<P, "post">>>
  ): Promise<ApiResponse<SuccessBody<Op<P, "post">>>> {
    return call<SuccessBody<Op<P, "post">>>("POST", path, opts as LooseOptions | undefined, body === undefined ? {} : { body });
  },

  put<P extends PathsWith<"put">>(
    path: P,
    body: RequestBody<Op<P, "put">>,
    ...[opts]: Args<WriteOptions<Op<P, "put">>>
  ): Promise<ApiResponse<SuccessBody<Op<P, "put">>>> {
    return call<SuccessBody<Op<P, "put">>>("PUT", path, opts as LooseOptions | undefined, body === undefined ? {} : { body });
  },

  patch<P extends PathsWith<"patch">>(
    path: P,
    body: RequestBody<Op<P, "patch">>,
    ...[opts]: Args<WriteOptions<Op<P, "patch">>>
  ): Promise<ApiResponse<SuccessBody<Op<P, "patch">>>> {
    return call<SuccessBody<Op<P, "patch">>>("PATCH", path, opts as LooseOptions | undefined, body === undefined ? {} : { body });
  },

  del<P extends PathsWith<"delete">>(
    path: P,
    ...[opts]: Args<WriteOptions<Op<P, "delete">>>
  ): Promise<ApiResponse<SuccessBody<Op<P, "delete">>>> {
    return call<SuccessBody<Op<P, "delete">>>("DELETE", path, opts as LooseOptions | undefined);
  },
};
