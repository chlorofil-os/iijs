// WEB-02 api-client tests (specs/19 "## WEB-02" Tests): problem parsing; one retry after step-up,
// none after a second `403`; idempotency key stable across retry. The types drift check is
// api-client.test-d.ts. `fetch`, `document` and `window` are stubbed: no server, no browser.
import type { QuoteCreateRequest } from "@calc-v2/domain-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ABORTED_CODE,
  api,
  configureApiClient,
  IDEMPOTENCY_HEADER,
  isProblem,
  NETWORK_CODE,
  NOT_MODIFIED,
  onSessionExpired,
  onStepUpRequired,
  ProblemError,
  request,
} from "./index";

const fetchMock = vi.fn<typeof fetch>();
const cleanups: Array<() => void> = [];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function problem(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ type: "about:blank", status, ...body }), {
    status,
    headers: { "content-type": "application/problem+json", ...headers },
  });
}

const stepUpRequired = (): Response =>
  problem(403, { title: "Step-up required", code: "step_up_required", action: "payout.approve" });

/** The `init` of the n-th fetch call. */
function initOf(n: number): RequestInit {
  const call = fetchMock.mock.calls[n];
  if (call === undefined) throw new Error(`no fetch call ${String(n)}`);
  return call[1] ?? {};
}

function urlOf(n: number): string {
  const call = fetchMock.mock.calls[n];
  if (call === undefined) throw new Error(`no fetch call ${String(n)}`);
  return String(call[0]);
}

function headerOf(n: number, name: string): string | null {
  return new Headers(initOf(n).headers).get(name);
}

/** The rejection of `promise`, which must be a ProblemError. */
async function rejection(promise: Promise<unknown>): Promise<ProblemError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProblemError);
    return error as ProblemError;
  }
  throw new Error("expected a rejection");
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("document", { cookie: "theme=dark; __Host-calc_csrf=csrf%2Btoken" });
  vi.stubGlobal("window", { location: { pathname: "/w/1", search: "?card=2", hash: "#x", assign: vi.fn() } });
  configureApiClient({ baseUrl: "/api/v1" });
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.unstubAllGlobals();
});

describe("problem parsing (behaviour 3)", () => {
  it("reads an application/problem+json answer into a ProblemError, field errors unchanged", async () => {
    const errors = { "inputs.idv_amount": ["Must be at most 5000000.00"], rounding: ["Not allowed for your role"] };
    fetchMock.mockResolvedValueOnce(
      problem(422, {
        title: "Validation failed",
        detail: "Two fields are invalid",
        code: "validation_failed",
        errors,
        request_id: "req-1",
        hint: "see errors",
      }),
    );

    const error = await rejection(request("POST", "/quotes", { body: {} }));

    expect(error.status).toBe(422);
    expect(error.code).toBe("validation_failed");
    expect(error.message).toBe("Validation failed");
    expect(error.detail).toBe("Two fields are invalid");
    expect(error.errors).toEqual(errors);
    expect(error.requestId).toBe("req-1");
    expect(error.type).toBe("about:blank");
    expect(error.extensions).toEqual({ hint: "see errors" });
    expect(isProblem(error, "validation_failed")).toBe(true);
  });

  it("gives a non-JSON failure the code http_<status> and the request id of the header", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html", "x-request-id": "req-2" } }),
    );

    const error = await rejection(request("GET", "/insurers"));

    expect(error.status).toBe(502);
    expect(error.code).toBe("http_502");
    expect(error.requestId).toBe("req-2");
    expect(error.errors).toBeUndefined();
  });

  it("turns a network failure into code network, never a raw exception", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    const error = await rejection(request("GET", "/insurers"));

    expect(error.status).toBe(0);
    expect(error.code).toBe(NETWORK_CODE);
  });

  it("turns an abort into code aborted", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted.", "AbortError"));

    const error = await rejection(request("GET", "/insurers"));

    expect(error.code).toBe(ABORTED_CODE);
  });
});

describe("request (behaviours 1, 2, 7, 8)", () => {
  it("sends cookies, and the CSRF token on a non-safe request only", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { data: [] })).mockResolvedValueOnce(json(201, { id: "q1" }));

    await request("GET", "/insurers");
    await request("POST", "/quotes", { body: { a: 1 } });

    expect(initOf(0).credentials).toBe("include");
    expect(headerOf(0, "X-CSRF-Token")).toBeNull();
    expect(initOf(1).credentials).toBe("include");
    expect(headerOf(1, "X-CSRF-Token")).toBe("csrf+token");
    expect(headerOf(1, "Content-Type")).toBe("application/json");
    expect(initOf(1).body).toBe(JSON.stringify({ a: 1 }));
    expect(urlOf(1)).toBe("/api/v1/quotes");
  });

  it("sends If-None-Match with an etag and answers a 304 with the not-modified marker", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: '"v1"' } }));

    const response = await request("GET", "/tariff/bundle", { etag: '"v1"', query: { on: "2026-12-23" } });

    expect(headerOf(0, "If-None-Match")).toBe('"v1"');
    expect(urlOf(0)).toBe("/api/v1/tariff/bundle?on=2026-12-23");
    expect(response.status).toBe(304);
    expect(response.data).toBe(NOT_MODIFIED);
    expect(response.etag).toBe('"v1"');
  });

  it("keeps money as the contract's decimal strings", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { totals: { gross_amount: "12345.50" } }, { etag: '"v2"' }));

    const response = await request<{ totals: { gross_amount: string } }>("GET", "/quotes/q1");

    expect(response.data).not.toBe(NOT_MODIFIED);
    if (response.data === NOT_MODIFIED) return;
    expect(response.data.totals.gross_amount).toBe("12345.50");
    expect(response.etag).toBe('"v2"');
  });

  it("fills and encodes path parameters of a typed call", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));

    const response = await api.del("/quotes/{id}", { params: { id: "a/b c" } });

    expect(urlOf(0)).toBe("/api/v1/quotes/a%2Fb%20c");
    expect(initOf(0).method).toBe("DELETE");
    expect(response.status).toBe(204);
  });
});

describe("step-up (behaviour 5)", () => {
  it("calls the handler with the action and retries the request once on success", async () => {
    const handler = vi.fn(async (_action: string) => true);
    cleanups.push(onStepUpRequired(handler));
    fetchMock.mockResolvedValueOnce(stepUpRequired()).mockResolvedValueOnce(json(200, { status: "approved" }));

    const response = await request("POST", "/payout-batches/b1/approve", { body: {} });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith("payout.approve");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(urlOf(1)).toBe(urlOf(0));
    expect(initOf(1).method).toBe("POST");
    expect(response.data).toEqual({ status: "approved" });
  });

  it("does not retry again after a second 403", async () => {
    const handler = vi.fn(async (_action: string) => true);
    cleanups.push(onStepUpRequired(handler));
    fetchMock.mockResolvedValueOnce(stepUpRequired()).mockResolvedValueOnce(stepUpRequired()).mockResolvedValue(json(200, {}));

    const error = await rejection(request("POST", "/payout-batches/b1/approve", { body: {} }));

    expect(error.status).toBe(403);
    expect(error.code).toBe("step_up_required");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry when the user cancels the step-up", async () => {
    cleanups.push(onStepUpRequired(async () => false));
    fetchMock.mockResolvedValueOnce(stepUpRequired()).mockResolvedValue(json(200, {}));

    const error = await rejection(request("POST", "/payout-batches/b1/approve", { body: {} }));

    expect(error.code).toBe("step_up_required");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws the 403 to the caller when no handler is registered", async () => {
    fetchMock.mockResolvedValueOnce(stepUpRequired()).mockResolvedValue(json(200, {}));

    const error = await rejection(request("POST", "/payout-batches/b1/approve", { body: {} }));

    expect(error.code).toBe("step_up_required");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not ask for a step-up on a 403 of another code", async () => {
    const handler = vi.fn(async (_action: string) => true);
    cleanups.push(onStepUpRequired(handler));
    fetchMock.mockResolvedValueOnce(problem(403, { title: "Forbidden", code: "forbidden" }));

    const error = await rejection(request("POST", "/payout-batches/b1/approve", { body: {} }));

    expect(error.code).toBe("forbidden");
    expect(handler).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("idempotency key (behaviour 4)", () => {
  it("mints a UUID key and sends the same key on the step-up retry", async () => {
    cleanups.push(onStepUpRequired(async () => true));
    fetchMock.mockResolvedValueOnce(stepUpRequired()).mockResolvedValueOnce(json(201, { id: "q1" }));

    await api.post("/quotes", {} as QuoteCreateRequest, { idempotent: true });

    const first = headerOf(0, IDEMPOTENCY_HEADER);
    expect(first).toMatch(UUID);
    expect(headerOf(1, IDEMPOTENCY_HEADER)).toBe(first);
  });

  it("reuses the caller's key when the same logical action is tried again", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(json(201, { id: "q1" }));
    const key = "7f0c2a4e-1b3d-4c5e-8f9a-0b1c2d3e4f50";

    const error = await rejection(request("POST", "/quotes", { body: {}, idempotent: key }));
    expect(error.code).toBe(NETWORK_CODE);
    await request("POST", "/quotes", { body: {}, idempotent: key });

    expect(headerOf(0, IDEMPOTENCY_HEADER)).toBe(key);
    expect(headerOf(1, IDEMPOTENCY_HEADER)).toBe(key);
  });

  it("gives two separate actions two keys, and a request without idempotent none", async () => {
    fetchMock.mockImplementation(async () => json(201, { id: "q" }));

    await request("POST", "/quotes", { body: {}, idempotent: true });
    await request("POST", "/quotes", { body: {}, idempotent: true });
    await request("POST", "/quotes/calculate", { body: {} });

    expect(headerOf(0, IDEMPOTENCY_HEADER)).not.toBe(headerOf(1, IDEMPOTENCY_HEADER));
    expect(headerOf(2, IDEMPOTENCY_HEADER)).toBeNull();
  });
});

describe("session expired (behaviour 6)", () => {
  it("runs the session-expired handler with the current location and rejects", async () => {
    const handler = vi.fn((_returnTo: string) => undefined);
    cleanups.push(onSessionExpired(handler));
    fetchMock.mockResolvedValueOnce(problem(401, { title: "Session expired", code: "session_expired" }));

    const error = await rejection(request("GET", "/me"));

    expect(error.status).toBe(401);
    expect(error.code).toBe("session_expired");
    expect(handler).toHaveBeenCalledWith("/w/1?card=2#x");
  });
});
