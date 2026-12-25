// AP-05 http, the LLD "Tests" (specs/16 "## AP-05"): problem shape and status for each class of
// error; unknown field rejected; CSRF required on cookie POST, not on bearer; body caps;
// ETag 304; no stack trace in any response. The app is driven with Fastify's `inject`, no
// network and no database: the CSRF verifier and the guards are the ports AP-00 fills, faked.
// Every value is a fixture.
import { STATUS_CODES } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Config } from "../config/index.js";
import { logger } from "../observability/index.js";
import {
  API_PREFIX,
  CSRF_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  JSON_BODY_LIMIT_BYTES,
  PROBLEM_CONTENT_TYPE,
  REQUEST_ID_HEADER,
  UPLOAD_LIMIT_BYTES,
  createApp,
  etag,
  etagOf,
  filterShape,
  filtersOf,
  money,
  pageOf,
  pageShape,
  paginate,
  problem,
  route,
  sortParam,
} from "./index.js";
import type { App, CsrfVerifier, RouteGuards } from "./index.js";

const HOST = "calc.example.test";
const ORIGIN = `https://${HOST}`;
const CSRF_TOKEN = "csrf-fixture-token";
const SESSION_COOKIE = "session=fixture-session";
const INTERNAL_MESSAGE = "relation \"iam.secret_fixture\" does not exist";

// Only `http` is read by createApp.
const config = { http: { host: "127.0.0.1", port: 3000, publicOrigin: ORIGIN } } as unknown as Config;

const verify = vi.fn<CsrfVerifier["verify"]>(async ({ cookieHeader, token }) => {
  if (cookieHeader === undefined) return "no_session";
  return token === CSRF_TOKEN ? "valid" : "invalid";
});

// The access guard reads the role of the caller from a test header; the step-up guard wants
// the action named in another.
const guards: RouteGuards = {
  access: (rule) => async (request) => {
    if (rule.public === true) return;
    const role = request.headers["x-test-role"];
    if (typeof role !== "string") throw problem("unauthorized");
    if (!rule.roles.includes(role)) throw problem("forbidden");
  },
  stepUp: (action) => async (request) => {
    if (request.headers["x-test-step-up"] !== action) {
      throw problem("step_up_required", { status: 403, extensions: { action } });
    }
  },
};

const STAFF = { roles: ["staff"] } as const;
const ROWS = ["a", "b", "c", "d", "e"].map((id, index) => ({ id, created_at: `2026-12-0${index + 1}T00:00:00Z` }));

const routes = [
  route({
    method: "POST",
    path: "/things",
    access: STAFF,
    idempotent: true,
    body: z.object({ name: z.string().min(1), premium_amount: money }),
    handler: ({ body, idempotencyKey, requestId, reply }) => {
      void reply.code(201);
      return { name: body.name, premium_amount: body.premium_amount, idempotency_key: idempotencyKey ?? null, request_id: requestId };
    },
  }),
  route({
    method: "GET",
    path: "/things",
    access: STAFF,
    query: z.object({ ...pageShape, ...filterShape({ status: z.enum(["open", "closed"]) }), sort: sortParam(["created_at"]) }),
    handler: ({ query }) => {
      const page = pageOf(query);
      const start = page.after === undefined ? 0 : ROWS.findIndex((row) => row.id === page.after?.id) + 1;
      const fetched = ROWS.slice(start, start + page.limit);
      return { ...paginate(fetched, page, (row) => ({ created_at: row.created_at, id: row.id }), ROWS.length), filters: filtersOf(query), sort: query.sort ?? null };
    },
  }),
  route({
    method: "POST",
    path: "/nested",
    access: { public: true },
    // Plain z.object at every depth, as route schemas of other units declare them; the
    // refinement checks that allowList keeps the checks of the schemas it rebuilds.
    body: z
      .object({
        holder: z.object({ name: z.string(), address: z.object({ city: z.string() }).optional() }),
        vehicles: z.array(z.object({ registration: z.string() })).default([]),
        cover: z.union([z.object({ kind: z.literal("od"), idv_amount: money }), z.object({ kind: z.literal("tp") })]).nullable().optional(),
        extras: z.record(z.string(), z.object({ enabled: z.boolean() })).optional(),
      })
      .refine((body) => body.holder.name !== "refused", { message: "Refused name", path: ["holder", "name"] }),
    handler: ({ body }) => body,
  }),
  route({
    method: "GET",
    path: "/catalog",
    access: { public: true },
    handler: ({ request, reply }) => {
      if (etag(request, reply, etagOf("catalog-v1"))) return undefined;
      return { version: 1 };
    },
  }),
  route({
    method: "DELETE",
    path: "/things/:id",
    access: STAFF,
    stepUp: "delete_thing",
    handler: () => undefined,
  }),
  route({
    method: "POST",
    path: "/uploads",
    access: { public: true },
    upload: true,
    handler: ({ request }) => ({ bytes: (request.body as Buffer).length }),
  }),
  route({
    method: "POST",
    path: "/fail/:kind",
    access: { public: true },
    handler: ({ params }) => {
      switch (params.kind) {
        case "conflict":
          throw problem("conflict", { detail: "Already booked" });
        case "throttled":
          throw problem("too_many_attempts", { retryAfterSeconds: 30.2 });
        case "zero-byte":
        case "json-escape":
          // As the PostgreSQL driver raises them: a zero byte in a text value, `\u0000` in a jsonb document.
          throw Object.assign(new Error(INTERNAL_MESSAGE), { code: params.kind === "zero-byte" ? "22021" : "22P05" });
        case "unknown-code":
          // A programming error of the caller: no status for a code this unit does not own.
          throw problem("no_such_code" as never);
        default: {
          const error = new Error(INTERNAL_MESSAGE) as Error & { statusCode?: number };
          // A database error with a status-looking field is still internal.
          error.statusCode = 400;
          throw error;
        }
      }
    },
  }),
];

let app: App;

beforeAll(async () => {
  app = await createApp({ config, csrf: { verify }, guards });
  app.server.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_request, body, done) => {
    done(null, body);
  });
  app.register(API_PREFIX, routes);
  await app.server.ready();
});

afterAll(async () => {
  await app.server.close();
});

beforeEach(() => {
  verify.mockClear();
  vi.restoreAllMocks();
});

interface Call {
  method: "GET" | "POST" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  payload?: string | object | Buffer;
}

async function call({ method, url, headers = {}, payload }: Call) {
  return app.server.inject({ method, url, headers: { host: HOST, ...headers }, ...(payload === undefined ? {} : { payload }) });
}

type Response = Awaited<ReturnType<typeof call>>;

const staff = { "x-test-role": "staff" };

/** The response is an RFC 9457 problem of this status and code; its body is returned. */
function expectProblem(response: Response, status: number, code: string): Record<string, unknown> {
  expect(response.statusCode, response.body).toBe(status);
  expect(response.headers["content-type"]).toBe(PROBLEM_CONTENT_TYPE);
  const body = response.json<Record<string, unknown>>();
  expect(body).toMatchObject({ type: "about:blank", title: STATUS_CODES[status], status, code });
  expect(body.request_id).toBe(response.headers[REQUEST_ID_HEADER]);
  expect(typeof body.request_id).toBe("string");
  return body;
}

/** Nothing of an internal exception in the response: no stack frame, no message, no `stack` member. */
function expectNoInternals(response: Response): void {
  expect(response.body).not.toMatch(/\n\s+at /);
  expect(response.body).not.toMatch(/"stack"/);
  expect(response.body).not.toContain("secret_fixture");
  expect(response.body).not.toContain("FST_");
}

describe("problem shape and status for each class of error", () => {
  it("400 for a malformed JSON body", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, "content-type": "application/json" }, payload: "{\"name\":" });
    const body = expectProblem(response, 400, "bad_request");
    expect(body).not.toHaveProperty("detail");
  });

  it("400 for a malformed Idempotency-Key", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, [IDEMPOTENCY_KEY_HEADER]: "has a space" }, payload: { name: "x", premium_amount: "1.00" } });
    expectProblem(response, 400, "bad_request");
  });

  it("401 when the access guard finds no caller", async () => {
    expectProblem(await call({ method: "GET", url: "/api/v1/things" }), 401, "unauthorized");
  });

  it("403 when the caller's role is not allowed", async () => {
    expectProblem(await call({ method: "GET", url: "/api/v1/things", headers: { "x-test-role": "partner" } }), 403, "forbidden");
  });

  it("403 with the extension members of a code another unit owns", async () => {
    const body = expectProblem(await call({ method: "DELETE", url: "/api/v1/things/1", headers: staff }), 403, "step_up_required");
    expect(body.action).toBe("delete_thing");
  });

  it("404 for an unknown route", async () => {
    expectProblem(await call({ method: "GET", url: "/api/v1/nothing-here" }), 404, "not_found");
  });

  it("405 method_not_allowed with Allow for a method a known path does not have (OQ-89)", async () => {
    const put = await app.server.inject({ method: "PUT", url: "/api/v1/things", headers: { host: HOST } });
    expectProblem(put, 405, "method_not_allowed");
    expect(put.headers["allow"]).toBe("GET, HEAD, POST");
    // A path with a parameter, and a method the guards never see: no session is needed to learn it.
    const get = await call({ method: "GET", url: "/api/v1/things/b7c1" });
    expectProblem(get, 405, "method_not_allowed");
    expect(get.headers["allow"]).toBe("DELETE");
    const patch = await app.server.inject({ method: "PATCH", url: "/api/v1/catalog", headers: { host: HOST } });
    expect(patch.headers["allow"]).toBe("GET, HEAD");
    expectNoInternals(patch);
  });

  it("404, not 405, for a path no route has, also one segment deeper than a known one", async () => {
    expectProblem(await call({ method: "GET", url: "/api/v1/things/b7c1/more" }), 404, "not_found");
    expect((await call({ method: "GET", url: "/api/v1/nothing-here" })).headers["allow"]).toBeUndefined();
  });

  it("404 not_found problem for a Host that is not the public origin (TEN-01)", async () => {
    const response = await call({ method: "GET", url: "/api/v1/catalog", headers: { host: "other.example.test" } });
    const body = expectProblem(response, 404, "not_found");
    expect(body).not.toHaveProperty("message");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("409 with the detail the handler gave", async () => {
    const body = expectProblem(await call({ method: "POST", url: "/api/v1/fail/conflict" }), 409, "conflict");
    expect(body.detail).toBe("Already booked");
  });

  it("413 for a JSON body over 256 KB", async () => {
    const payload = JSON.stringify({ name: "x".repeat(JSON_BODY_LIMIT_BYTES), premium_amount: "1.00" });
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, "content-type": "application/json" }, payload });
    expectProblem(response, 413, "payload_too_large");
  });

  it("415 for a content type no parser accepts", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, "content-type": "application/xml" }, payload: "<thing/>" });
    expectProblem(response, 415, "unsupported_media_type");
  });

  it("422 validation_failed with the field errors", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: staff, payload: { name: "", premium_amount: 12.5 } });
    const body = expectProblem(response, 422, "validation_failed");
    const errors = body.errors as Record<string, string[]>;
    expect(Object.keys(errors).sort()).toEqual(["name", "premium_amount"]);
    expect(errors.premium_amount?.length).toBeGreaterThan(0);
  });

  it("422 validation_failed for text the database cannot store, not logged as a fault", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    for (const kind of ["zero-byte", "json-escape"]) {
      const response = await call({ method: "POST", url: `/api/v1/fail/${kind}` });
      const body = expectProblem(response, 422, "validation_failed");
      expect(body.detail).toBe("The request holds a character that cannot be stored");
      expectNoInternals(response);
    }
    expect(logged).not.toHaveBeenCalled();
  });

  it("429 too_many_attempts carries Retry-After in whole seconds", async () => {
    const response = await call({ method: "POST", url: "/api/v1/fail/throttled" });
    expectProblem(response, 429, "too_many_attempts");
    expect(response.headers["retry-after"]).toBe("31");
  });

  it("500 internal_error for any other exception, logged and not echoed", async () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const response = await call({ method: "POST", url: "/api/v1/fail/boom" });
    const body = expectProblem(response, 500, "internal_error");
    expect(Object.keys(body).sort()).toEqual(["code", "request_id", "status", "title", "type"]);
    expectNoInternals(response);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("500 for a problem() call with a code that has no status", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const response = await call({ method: "POST", url: "/api/v1/fail/unknown-code" });
    expectProblem(response, 500, "internal_error");
    expectNoInternals(response);
  });
});

describe("no stack trace in any response", () => {
  it("holds for every error class", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const calls: Call[] = [
      { method: "POST", url: "/api/v1/things", headers: { ...staff, "content-type": "application/json" }, payload: "{oops" },
      { method: "POST", url: "/api/v1/things", headers: { ...staff, "content-type": "application/json" }, payload: "" },
      { method: "POST", url: "/api/v1/things", headers: staff, payload: { name: 1 } },
      { method: "POST", url: "/api/v1/things", headers: { ...staff, "content-type": "application/xml" }, payload: "<x/>" },
      { method: "GET", url: "/api/v1/things?page[after]=%%%" },
      { method: "GET", url: "/api/v1/missing" },
      { method: "POST", url: "/api/v1/fail/boom" },
      { method: "POST", url: "/api/v1/fail/unknown-code" },
      { method: "POST", url: "/api/v1/fail/throttled" },
      { method: "GET", url: "/api/v1/catalog", headers: { host: "other.example.test" } },
      { method: "POST", url: "/api/v1/nested", payload: { holder: { name: "x", is_admin: true } } },
    ];
    for (const item of calls) {
      const response = await call(item);
      expect(response.statusCode, `${item.method} ${item.url}`).toBeGreaterThanOrEqual(400);
      expect(response.headers["content-type"]).toBe(PROBLEM_CONTENT_TYPE);
      expectNoInternals(response);
    }
  });
});

describe("unknown fields are rejected (S10)", () => {
  it("in the body", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: staff, payload: { name: "x", premium_amount: "1.00", is_admin: true } });
    const body = expectProblem(response, 422, "validation_failed");
    expect(body.errors).toEqual({ is_admin: ["Unknown field"] });
  });

  it("in the query", async () => {
    const response = await call({ method: "GET", url: "/api/v1/things?bogus=1", headers: staff });
    const body = expectProblem(response, 422, "validation_failed");
    expect(body.errors).toEqual({ bogus: ["Unknown field"] });
  });

  it("in a nested object of the body", async () => {
    const response = await call({ method: "POST", url: "/api/v1/nested", payload: { holder: { name: "x", is_admin: true } } });
    const body = expectProblem(response, 422, "validation_failed");
    expect(body.errors).toEqual({ "holder.is_admin": ["Unknown field"] });
  });

  it("in an optional nested object, an array item, a union member and a record value", async () => {
    const payload = {
      holder: { name: "x", address: { city: "Cuttack", pin: "753001" } },
      vehicles: [{ registration: "OD00AA0000" }, { registration: "OD00AA0001", owner: "y" }],
      cover: { kind: "tp", extra: 1 },
      extras: { towing: { enabled: true, cap_amount: "1.00" } },
    };
    const response = await call({ method: "POST", url: "/api/v1/nested", payload });
    const body = expectProblem(response, 422, "validation_failed");
    const errors = body.errors as Record<string, string[]>;
    expect(errors["holder.address.pin"]).toEqual(["Unknown field"]);
    expect(errors["vehicles.1.owner"]).toEqual(["Unknown field"]);
    expect(errors["extras.towing.cap_amount"]).toEqual(["Unknown field"]);
    // A union member is strict too: the member that matched up to the unknown field reports it.
    expect(errors["cover.extra"]).toEqual(["Unknown field"]);
  });

  it("a nested body with only known fields passes, and the schema's refinement still runs", async () => {
    const payload = { holder: { name: "x", address: { city: "Cuttack" } }, vehicles: [{ registration: "OD00AA0000" }], cover: { kind: "od", idv_amount: "350000.00" }, extras: { towing: { enabled: true } } };
    const passed = await call({ method: "POST", url: "/api/v1/nested", payload });
    expect(passed.statusCode, passed.body).toBe(200);
    expect(passed.json()).toEqual(payload);

    const refused = await call({ method: "POST", url: "/api/v1/nested", payload: { holder: { name: "refused" } } });
    const body = expectProblem(refused, 422, "validation_failed");
    expect(body.errors).toEqual({ "holder.name": ["Refused name"] });
  });

  it("a known body passes, money as a 2-dp string, with the idempotency key and request id", async () => {
    const response = await call({
      method: "POST",
      url: "/api/v1/things",
      headers: { ...staff, [IDEMPOTENCY_KEY_HEADER]: "6f1c0a52-2b7e-4f8e-9d0a-1c2b3d4e5f60", [REQUEST_ID_HEADER]: "req-fixture-0001" },
      payload: { name: "x", premium_amount: "8634.95" },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toEqual({ name: "x", premium_amount: "8634.95", idempotency_key: "6f1c0a52-2b7e-4f8e-9d0a-1c2b3d4e5f60", request_id: "req-fixture-0001" });
  });
});

describe("CSRF (behaviour 7)", () => {
  const payload = { name: "x", premium_amount: "1.00" };

  it("a cookie POST without the token is refused", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, cookie: SESSION_COOKIE }, payload });
    expectProblem(response, 403, "forbidden");
    expect(verify).toHaveBeenCalledWith({ cookieHeader: SESSION_COOKIE, token: undefined });
  });

  it("a cookie POST with a wrong token is refused", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, cookie: SESSION_COOKIE, [CSRF_HEADER]: "wrong" }, payload });
    expectProblem(response, 403, "forbidden");
  });

  it("a cookie POST with the token passes", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, cookie: SESSION_COOKIE, [CSRF_HEADER]: CSRF_TOKEN }, payload });
    expect(response.statusCode, response.body).toBe(201);
  });

  it("a cookie DELETE without the token is refused before the guards run", async () => {
    const response = await call({ method: "DELETE", url: "/api/v1/things/1", headers: { ...staff, cookie: SESSION_COOKIE, "x-test-step-up": "delete_thing" } });
    expectProblem(response, 403, "forbidden");
  });

  it("a bearer POST skips the check, even with a cookie", async () => {
    const response = await call({ method: "POST", url: "/api/v1/things", headers: { ...staff, authorization: "Bearer fixture-token", cookie: SESSION_COOKIE }, payload });
    expect(response.statusCode, response.body).toBe(201);
    expect(verify).not.toHaveBeenCalled();
  });

  it("a GET with a cookie needs no token", async () => {
    const response = await call({ method: "GET", url: "/api/v1/things", headers: { ...staff, cookie: SESSION_COOKIE } });
    expect(response.statusCode, response.body).toBe(200);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("body caps (behaviour 9)", () => {
  it("a JSON body just under 256 KB is parsed", async () => {
    const filler = "x".repeat(JSON_BODY_LIMIT_BYTES - 100);
    const response = await call({ method: "POST", url: "/api/v1/things", headers: staff, payload: { name: filler, premium_amount: "1.00" } });
    expect(response.statusCode).toBe(201);
  });

  it("an upload route accepts more than 256 KB, up to 5 MB", async () => {
    const response = await call({ method: "POST", url: "/api/v1/uploads", headers: { "content-type": "application/octet-stream" }, payload: Buffer.alloc(UPLOAD_LIMIT_BYTES) });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ bytes: UPLOAD_LIMIT_BYTES });
  });

  it("an upload over 5 MB is a 413", async () => {
    const response = await call({ method: "POST", url: "/api/v1/uploads", headers: { "content-type": "application/octet-stream" }, payload: Buffer.alloc(UPLOAD_LIMIT_BYTES + 1) });
    expectProblem(response, 413, "payload_too_large");
  });
});

describe("ETag (behaviour 8)", () => {
  it("answers 304 without a body when If-None-Match matches", async () => {
    const first = await call({ method: "GET", url: "/api/v1/catalog" });
    expect(first.statusCode).toBe(200);
    const tag = first.headers.etag;
    expect(tag).toBe(etagOf("catalog-v1"));
    expect(String(tag)).toMatch(/^W\/".+"$/);

    for (const ifNoneMatch of [String(tag), String(tag).slice(2), `"other", ${String(tag)}`, "*"]) {
      const again = await call({ method: "GET", url: "/api/v1/catalog", headers: { "if-none-match": ifNoneMatch } });
      expect(again.statusCode, ifNoneMatch).toBe(304);
      expect(again.body).toBe("");
      expect(again.headers.etag).toBe(tag);
    }
  });

  it("answers 200 with the body when the tag differs", async () => {
    const response = await call({ method: "GET", url: "/api/v1/catalog", headers: { "if-none-match": "W/\"stale\"" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ version: 1 });
  });
});

describe("request id, headers and pagination", () => {
  it("accepts a well-formed X-Request-Id and mints one otherwise", async () => {
    const given = await call({ method: "GET", url: "/api/v1/missing", headers: { [REQUEST_ID_HEADER]: "req-fixture-0002" } });
    expect(given.headers[REQUEST_ID_HEADER]).toBe("req-fixture-0002");
    expect(given.json()).toMatchObject({ request_id: "req-fixture-0002" });

    const minted = await call({ method: "GET", url: "/api/v1/missing", headers: { [REQUEST_ID_HEADER]: "bad id with spaces" } });
    expect(String(minted.headers[REQUEST_ID_HEADER])).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("sends the security headers on success and on problems", async () => {
    for (const response of [await call({ method: "GET", url: "/api/v1/catalog" }), await call({ method: "GET", url: "/api/v1/missing" })]) {
      expect(response.headers["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(response.headers["strict-transport-security"]).toMatch(/^max-age=\d+/);
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  it("allows the public origin only for CORS", async () => {
    const allowed = await call({ method: "GET", url: "/api/v1/catalog", headers: { origin: ORIGIN } });
    expect(allowed.headers["access-control-allow-origin"]).toBe(ORIGIN);
    const foreign = await call({ method: "GET", url: "/api/v1/catalog", headers: { origin: "https://evil.example.test" } });
    expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("pages with page[size] and page[after], filters and sort", async () => {
    const first = await call({ method: "GET", url: "/api/v1/things?page[size]=2&filter[status]=open&sort=-created_at", headers: staff });
    expect(first.statusCode, first.body).toBe(200);
    const one = first.json<{ data: { id: string }[]; meta: { next: string | null; total: number }; filters: object; sort: object }>();
    expect(one.data.map((row) => row.id)).toEqual(["a", "b"]);
    expect(one.meta.total).toBe(5);
    expect(one.filters).toEqual({ status: "open" });
    expect(one.sort).toEqual({ field: "created_at", direction: "desc" });
    expect(one.meta.next).not.toBeNull();

    const second = await call({ method: "GET", url: `/api/v1/things?page[size]=3&page[after]=${String(one.meta.next)}`, headers: staff });
    const two = second.json<{ data: { id: string }[]; meta: { next: string | null } }>();
    expect(two.data.map((row) => row.id)).toEqual(["c", "d", "e"]);
    expect(two.meta.next).toBeNull();
  });

  it("uses 25 rows by default and refuses a size or cursor out of range", async () => {
    expect(pageOf({})).toEqual({ size: 25, after: undefined, limit: 26 });
    expectProblem(await call({ method: "GET", url: "/api/v1/things?page[size]=0", headers: staff }), 422, "validation_failed");
    expectProblem(await call({ method: "GET", url: "/api/v1/things?page[size]=101", headers: staff }), 422, "validation_failed");
    expectProblem(await call({ method: "GET", url: "/api/v1/things?page[after]=bm90LWpzb24", headers: staff }), 422, "validation_failed");
    expectProblem(await call({ method: "GET", url: "/api/v1/things?sort=name", headers: staff }), 422, "validation_failed");
  });
});

describe("route()", () => {
  const handler = () => undefined;

  it("refuses a route without an access rule", () => {
    expect(() => route({ method: "GET", path: "/x", access: undefined as never, handler })).toThrow(TypeError);
    expect(() => route({ method: "GET", path: "/x", access: { roles: [] }, handler })).toThrow(TypeError);
  });

  it("refuses idempotent on anything but a POST, and a body on a GET", () => {
    expect(() => route({ method: "PUT", path: "/x", access: STAFF, idempotent: true, handler })).toThrow(TypeError);
    expect(() => route({ method: "GET", path: "/x", access: STAFF, body: z.object({}), handler })).toThrow(TypeError);
  });

  it("lists every registered route with its access rule", () => {
    expect(app.routes()).toContainEqual({ method: "POST", path: "/api/v1/things", access: STAFF });
    expect(app.routes()).toHaveLength(routes.length);
  });
});
