// OPS-03 contract-tests: the stateful scenarios of `npm run contract:fuzz`
// (contract-domain/scenarios.mjs; specs/19 "## OPS-03" behaviour 4, doc 10 §3). Each scenario
// runs against a stub that answers as the contract says, and against stubs that each break one
// rule: a second quote for a repeated Idempotency-Key, and a saved quote for a combination the
// class does not offer. The scenario must pass the first and fail each of the others; a run that
// only checks each response on its own passes all of them.
//
// Reads the bundled contract: run `npm run contract:bundle` first (`npm run check` does).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { enumOf, idempotentQuoteSave, refusedCredentials, requestExampleOf, rolesOf, runScenarios, sessionOperations,
  unsupportedCombinations, unsupportedRequests } from "./scenarios.mjs";

const contract = JSON.parse(readFileSync(new URL("dist/openapi.json", import.meta.url), "utf8"));
const WORKSPACE = "5c0ffee0-0000-4000-8000-000000c0a000";
const CARD = "7c0e2d0b-1f5e-4a8e-b0c7-2f1d9e6a4b33";

/** `/api/v1` paths of the operations the credential scenario probes. */
const SESSION_PATHS = new Set(sessionOperations(contract).map((path) => `/api/v1${path}`));

/** A capability per class for the stub: one class without own damage, one without zone C. */
function capabilityOf(slug) {
  if (slug === "gcv-four-wheeler") return { variants: ["comprehensive", "liability_only"], zones: ["A", "B", "C"] };
  if (slug === "two-wheeler") return { variants: ["comprehensive", "liability_only", "own_damage_only"], zones: ["A", "B"] };
  return { variants: ["comprehensive", "liability_only", "own_damage_only"], zones: ["A", "B", "C"] };
}

const QUOTE = { rate_card_id: randomUUID(), rate_card_checksum: "c", guideline_id: randomUUID(), engine_version: "2.0.0",
  rounding_policy: "LINE_HALF_UP", lines: [], total_od: "0.00", total_tp: "0.00", disclosure_sections: [],
  net_premium: "0.00", gst_total: "0.00", final_premium: "0.00", pdf: { status: "pending" } };

/**
 * A stub of the quote routes. `breaks` names the rule it breaks: `repeat` saves a second quote
 * for a repeated key, `combination` prices and saves what the capability excludes.
 */
async function stub(breaks = []) {
  const saved = new Map();
  const server = createServer(async (request, reply) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw === "" ? undefined : JSON.parse(raw);
    const send = (status, value, type = "application/json") => reply.writeHead(status, { "content-type": type }).end(JSON.stringify(value));
    const path = new URL(request.url ?? "/", "http://stub").pathname;
    if (request.method === "GET" && SESSION_PATHS.has(path)) {
      const authorization = request.headers.authorization;
      const cookie = request.headers.cookie;
      if (authorization === "Bearer t") return cookie !== undefined && breaks.includes("cookie-beside-token") ? send(401, { status: 401 }) : send(200, {});
      if (authorization !== undefined && breaks.includes("made-up-token")) return send(200, {});
      if (cookie !== undefined && breaks.includes("made-up-cookie")) return send(200, {});
      return send(401, { status: 401 });
    }
    const schema = /^\/api\/v1\/vehicle-classes\/([^/]+)\/schema$/.exec(path);
    if (request.method === "GET" && schema) return send(200, { capability: capabilityOf(schema[1]), fields: [] });
    const refusal = () => {
      if (breaks.includes("combination")) return undefined;
      const capability = capabilityOf(body.vehicle_class);
      if (!capability.variants.includes(body.policy_variant)) return { policy_variant: ["not offered"] };
      if (body.inputs.zone !== undefined && !capability.zones.includes(body.inputs.zone)) return { "inputs.zone": ["not offered"] };
      return undefined;
    };
    if (request.method === "POST" && (path === "/api/v1/quotes/calculate" || path === "/api/v1/quotes")) {
      const errors = refusal();
      if (errors) return send(422, { type: "about:blank", title: "Unprocessable", status: 422, code: "unsupported_combination", errors }, "application/problem+json");
      if (path.endsWith("/calculate")) return send(200, { lines: [] });
      const known = saved.get(body.client_request_id);
      if (known && !breaks.includes("repeat")) return send(200, known);
      const quote = { id: randomUUID(), ...QUOTE };
      saved.set(body.client_request_id, quote);
      return send(201, quote);
    }
    return send(404, { status: 404 });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

async function withStub(breaks, run) {
  const server = await stub(breaks);
  try {
    return await run({ origin: server.origin, token: "t", contract, workspace: WORKSPACE, card: CARD });
  } finally {
    await server.close();
  }
}

test("the valid request is the contract's example of POST /quotes/calculate", () => {
  const example = requestExampleOf(contract, "quotesCalculateQuote");
  assert.equal(typeof example.vehicle_class, "string");
  assert.ok(enumOf(contract, "VehicleClassCode").includes(example.vehicle_class));
  assert.ok(!("rounding" in example), "a role that may not set rounding can save it");
});

test("a repeated POST /quotes with one Idempotency-Key that returns the original quote passes", async () => {
  assert.deepEqual(await withStub([], idempotentQuoteSave), []);
});

test("a repeated POST /quotes with one Idempotency-Key that saves a second quote fails", async () => {
  const failures = await withStub(["repeat"], idempotentQuoteSave);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /not 200 with the original quote/);
});

test("the unsupported combinations are read from the capability, not written here", () => {
  const variants = unsupportedRequests(contract, "gcv-four-wheeler", capabilityOf("gcv-four-wheeler"));
  assert.deepEqual(variants.map(({ body }) => body.policy_variant), ["own_damage_only"]);
  const zones = unsupportedRequests(contract, "two-wheeler", capabilityOf("two-wheeler"));
  assert.deepEqual(zones.map(({ field, body }) => [field, body.inputs.zone]), [["inputs.zone", "C"]]);
  assert.deepEqual(unsupportedRequests(contract, "private-car", capabilityOf("private-car")), []);
});

test("unsupported combinations refused with 422 unsupported_combination pass", async () => {
  assert.deepEqual(await withStub([], unsupportedCombinations), []);
});

test("an unsupported combination that is priced and saved fails, for both operations", async () => {
  const failures = await withStub(["combination"], unsupportedCombinations);
  assert.ok(failures.some((failure) => /^POST \/quotes\/calculate for gcv-four-wheeler own_damage_only/.test(failure)));
  assert.ok(failures.some((failure) => /^POST \/quotes for two-wheeler comprehensive zone C/.test(failure)));
});

test("every role that may save a quote runs both scenarios", async () => {
  for (const role of rolesOf(contract, "quotesCreateQuote")) {
    assert.deepEqual(await withStub([], (context) => runScenarios({ role, ...context })), []);
    const failures = await withStub(["repeat", "combination"], (context) => runScenarios({ role, ...context }));
    assert.ok(failures.some((failure) => /Idempotency-Key/.test(failure)), role);
    assert.ok(failures.some((failure) => /unsupported_combination/.test(failure)), role);
  }
});

test("the credential scenario probes GET operations that need a session", () => {
  const paths = sessionOperations(contract);
  assert.ok(paths.length > 0);
  for (const path of paths) {
    assert.ok(!path.includes("{"), path);
    assert.notDeepEqual(contract.paths[path].get.security, [], path);
  }
});

test("a server that refuses made-up credentials and reads only the token of a bearer request passes", async () => {
  assert.deepEqual(await withStub([], refusedCredentials), []);
});

test("a server that accepts a made-up token, a made-up cookie, or refuses a token beside a cookie fails", async () => {
  assert.ok((await withStub(["made-up-token"], refusedCredentials)).some((failure) => /made-up bearer token answered 200/.test(failure)));
  assert.ok((await withStub(["made-up-cookie"], refusedCredentials)).some((failure) => /made-up session cookie answered 200/.test(failure)));
  assert.ok((await withStub(["cookie-beside-token"], refusedCredentials)).some((failure) => /the token alone authenticates/.test(failure)));
});
