// OPS-03 contract-tests: the stateful assertions of `npm run contract:fuzz` that a schema-driven
// run cannot make (specs/19 "## OPS-03" behaviour 4; doc 10 §3 and §4: "repeated POST /quotes
// with same key => one row", "unsupported combinations (zone C for 2W) => 422, never silent 0
// or 500").
//
// Schemathesis checks each response on its own: a second quote for a repeated Idempotency-Key, or
// a 201 for a combination the class does not offer, is a documented status with a schema-valid
// body, so `schemathesis.toml` tolerates both. These scenarios send the requests that must be
// answered in one way and require that answer. `contract-domain/fuzz.mjs` runs them for each role
// against the real server, before the Schemathesis runs (so the rate limiter is not yet spent).
//
// Nothing here is a tariff constant: the valid request is the contract's own example of
// `POST /quotes/calculate`, and the combinations a class does not offer are read from the
// capability schema the server serves (`GET /vehicle-classes/{slug}/schema`, its `capability`).
//
// (confirm: the repeat is asserted for `POST /quotes` only, the case doc 10 §4 names. The other
// creates that take `Idempotency-Key`, `POST /policies` and `POST /payout-batches`, answer a
// repeat with `409` (OQ-71) and need a booking-enabled partner with payable commission, which
// the seeded test database (doc 09) does not hold. The POL-02 handler tests cover a repeated
// booking (`duplicate_policy_number`); a repeated payout create has no test yet.)
// (confirm: the valid save is the contract's example of `POST /quotes/calculate`; it must be
// priced by the seeded tariff on the day of the run, and the scenario fails saying so if not.)
//
// `refusedCredentials` stands in for Schemathesis' `ignored_auth` (OQ-89): that check cannot remove
// the bearer header the run sends on every request, so its "invalid credentials" probe (a made-up
// cookie) still carries the valid token and is answered as the token's request.
//
// Each function resolves to a list of failures (strings); an empty list is a pass.
import { randomUUID } from "node:crypto";

const DOMAIN_BASE = "/api/v1";
const OD_VARIANTS = ["comprehensive", "own_damage_only"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** The value at a local `$ref`, followed until it is not a reference. */
function resolve(contract, node) {
  let at = node;
  const seen = new Set();
  while (isObject(at) && typeof at.$ref === "string") {
    if (seen.has(at.$ref)) throw new Error(`${at.$ref} refers to itself`);
    seen.add(at.$ref);
    at = at.$ref.replace(/^#\//, "").split("/").reduce((value, key) => value?.[key], contract);
  }
  return at;
}

/** The operation of the bundled contract with this id, and its path. */
function operationOf(contract, operationId) {
  for (const [path, item] of Object.entries(contract.paths ?? {})) {
    for (const operation of Object.values(item ?? {})) {
      if (isObject(operation) && operation.operationId === operationId) return { path, operation };
    }
  }
  throw new Error(`the contract has no operation ${operationId}`);
}

/** The roles `x-roles` lets call the operation. */
export function rolesOf(contract, operationId) {
  return operationOf(contract, operationId).operation["x-roles"] ?? [];
}

/** The first request example of an operation, as the contract writes it. */
export function requestExampleOf(contract, operationId) {
  const { operation } = operationOf(contract, operationId);
  const media = resolve(contract, operation.requestBody)?.content?.["application/json"];
  const example = Object.values(media?.examples ?? {}).map((entry) => resolve(contract, entry)?.value)[0];
  if (!isObject(example)) throw new Error(`${operationId} has no request example in the contract`);
  return structuredClone(example);
}

/** The `enum` of a named component schema. */
export function enumOf(contract, name) {
  const values = contract.components?.schemas?.[name]?.enum;
  if (!Array.isArray(values)) throw new Error(`components.schemas.${name} has no enum`);
  return [...values];
}

/** The values the contract allows for `QuoteInputs.zone`. */
function zonesOf(contract) {
  const values = resolve(contract, contract.components?.schemas?.QuoteInputs)?.properties?.zone?.enum;
  if (!Array.isArray(values)) throw new Error("QuoteInputs.zone has no enum");
  return [...values];
}

async function call(origin, token, method, path, { body, headers = {} } = {}) {
  const response = await fetch(`${origin}${DOMAIN_BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json;
  try {
    json = text === "" ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, body: json, text };
}

const brief = (answer) => `${answer.status} ${answer.text.slice(0, 300)}`;

/** The members of a saved quote that a repeat must answer unchanged (the `pdf` state may move on). */
const SNAPSHOT = ["id", "rate_card_id", "rate_card_checksum", "guideline_id", "engine_version", "rounding_policy",
  "lines", "total_od", "total_tp", "disclosure_sections", "net_premium", "gst_total", "final_premium"];

/**
 * Behaviour 4, idempotency-key behaviour: `POST /quotes` sent twice with one `Idempotency-Key`
 * saves one quote. The first answer is `201`, the repeat `200` with the same quote (same id and
 * the same snapshot), as the contract says of the operation.
 * `workspace` and `card` are the role's seeded workspace and card (the quote's source).
 */
export async function idempotentQuoteSave({ origin, token, contract, workspace, card }) {
  const failures = [];
  const key = randomUUID();
  const body = { ...requestExampleOf(contract, "quotesCalculateQuote"), client_request_id: key,
    source_workspace_id: workspace, source_card_id: card };
  const first = await call(origin, token, "POST", "/quotes", { body, headers: { "idempotency-key": key } });
  if (first.status !== 201) {
    failures.push(`POST /quotes with a new Idempotency-Key answered ${brief(first)}, not 201 (the request is the contract's example of POST /quotes/calculate)`);
    return failures;
  }
  const repeat = await call(origin, token, "POST", "/quotes", { body, headers: { "idempotency-key": key } });
  if (repeat.status !== 200) {
    failures.push(`POST /quotes repeated with the same Idempotency-Key answered ${brief(repeat)}, not 200 with the original quote`);
    return failures;
  }
  for (const member of SNAPSHOT) {
    if (JSON.stringify(first.body?.[member]) !== JSON.stringify(repeat.body?.[member])) {
      failures.push(`POST /quotes repeated with the same Idempotency-Key answered a different ${member}: ${JSON.stringify(first.body?.[member])} then ${JSON.stringify(repeat.body?.[member])}`);
    }
  }
  return failures;
}

/**
 * The combinations a class does not offer, from its served capability: each policy variant of the
 * contract that the class does not list, and each zone it does not list (with an own damage
 * variant it offers, the only variants that take a zone).
 */
export function unsupportedRequests(contract, vehicleClass, capability) {
  const requests = [];
  const variants = Array.isArray(capability?.variants) ? capability.variants : [];
  const zones = Array.isArray(capability?.zones) ? capability.zones : [];
  for (const variant of enumOf(contract, "PolicyVariant")) {
    if (variants.includes(variant)) continue;
    requests.push({ field: "policy_variant", body: { vehicle_class: vehicleClass, policy_variant: variant, inputs: { vehicle_age: "new" } } });
  }
  const od = variants.find((variant) => OD_VARIANTS.includes(variant));
  if (od !== undefined) {
    for (const zone of zonesOf(contract)) {
      if (zones.includes(zone)) continue;
      requests.push({ field: "inputs.zone", body: { vehicle_class: vehicleClass, policy_variant: od, inputs: { vehicle_age: "new", zone } } });
    }
  }
  return requests;
}

/**
 * Behaviour 4, `422` for unsupported combinations: for each vehicle class of the contract, every
 * combination its capability excludes is refused by `POST /quotes/calculate` and by `POST /quotes`
 * with `422` `unsupported_combination` and an error under the offending field; nothing is saved.
 * Fails as well when no class excludes anything, since then nothing was asserted.
 */
export async function unsupportedCombinations({ origin, token, contract, workspace, card }) {
  const failures = [];
  let asserted = 0;
  for (const vehicleClass of enumOf(contract, "VehicleClassCode")) {
    const schema = await call(origin, token, "GET", `/vehicle-classes/${vehicleClass}/schema`);
    if (schema.status !== 200 || !isObject(schema.body?.capability)) {
      failures.push(`GET /vehicle-classes/${vehicleClass}/schema answered ${brief(schema)}, not 200 with its capability`);
      continue;
    }
    for (const { field, body } of unsupportedRequests(contract, vehicleClass, schema.body.capability)) {
      const what = `${vehicleClass} ${body.policy_variant}${body.inputs.zone === undefined ? "" : ` zone ${body.inputs.zone}`}`;
      const key = randomUUID();
      const attempts = [
        ["POST /quotes/calculate", await call(origin, token, "POST", "/quotes/calculate", { body })],
        ["POST /quotes", await call(origin, token, "POST", "/quotes", {
          body: { ...body, client_request_id: key, source_workspace_id: workspace, source_card_id: card },
          headers: { "idempotency-key": key },
        })],
      ];
      for (const [operation, answer] of attempts) {
        asserted += 1;
        if (answer.status !== 422 || answer.body?.code !== "unsupported_combination") {
          failures.push(`${operation} for ${what}, a combination the class does not offer, answered ${brief(answer)}, not 422 unsupported_combination`);
        } else if (!isObject(answer.body.errors) || !Array.isArray(answer.body.errors[field])) {
          failures.push(`${operation} for ${what} answered 422 without an error under ${field}`);
        }
      }
    }
  }
  if (asserted === 0 && failures.length === 0) {
    failures.push("no vehicle class excludes a policy variant or a zone, so no unsupported combination was asserted");
  }
  return failures;
}

/** A token no session has: long enough for the bearer syntax IAM-04 accepts. */
const MADE_UP_TOKEN = "made-up-token-0000000000000000";

/**
 * The GET operations without path parameters that need a session (no `security: []`), in path
 * order, at most `limit`: the targets of the credential scenario.
 */
export function sessionOperations(contract, limit = 5) {
  const found = [];
  for (const [path, item] of Object.entries(contract.paths ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const operation = item?.get;
    if (!isObject(operation) || path.includes("{")) continue;
    if (Array.isArray(operation.security) && operation.security.length === 0) continue;
    found.push(path);
  }
  return found.slice(0, limit);
}

/** The session cookie the contract names (`components.securitySchemes.cookieSession`). */
function cookieNameOf(contract) {
  const name = contract.components?.securitySchemes?.cookieSession?.name;
  if (typeof name !== "string") throw new Error("components.securitySchemes.cookieSession has no name");
  return name;
}

/**
 * Replaces Schemathesis' `ignored_auth` (OQ-89), which cannot drop the run's own bearer header:
 * on each session operation, no credential, a made-up bearer token and a made-up session cookie
 * alone each answer `401`; the role's real token with a made-up cookie beside it is the token's
 * request (any answer but `401`), as IAM-04 reads only the token of a bearer request.
 */
export async function refusedCredentials({ origin, token, contract }) {
  const failures = [];
  const cookie = `${cookieNameOf(contract)}=${MADE_UP_TOKEN}`;
  const paths = sessionOperations(contract);
  if (paths.length === 0) return ["the contract has no GET operation that needs a session"];
  const send = async (path, headers) => {
    const response = await fetch(`${origin}${DOMAIN_BASE}${path}`, { headers });
    return { status: response.status, text: await response.text() };
  };
  for (const path of paths) {
    const probes = [
      ["no credential", {}],
      ["a made-up bearer token", { authorization: `Bearer ${MADE_UP_TOKEN}` }],
      ["a made-up session cookie", { cookie }],
    ];
    for (const [what, headers] of probes) {
      const answer = await send(path, headers);
      if (answer.status !== 401) failures.push(`GET ${path} with ${what} answered ${brief(answer)}, not 401`);
    }
    const both = await send(path, { authorization: `Bearer ${token}`, cookie });
    if (both.status === 401) failures.push(`GET ${path} with the role's token and a made-up cookie answered 401: the token alone authenticates a bearer request`);
  }
  return failures;
}

/** The scenarios a role runs: those of operations `x-roles` lets it call. */
export async function runScenarios({ role, ...context }) {
  const failures = [...(await refusedCredentials(context))];
  const roles = rolesOf(context.contract, "quotesCreateQuote");
  if (roles.includes(role)) failures.push(...(await idempotentQuoteSave(context)));
  if (roles.includes(role) && rolesOf(context.contract, "quotesCalculateQuote").includes(role)) {
    failures.push(...(await unsupportedCombinations(context)));
  }
  return failures;
}
