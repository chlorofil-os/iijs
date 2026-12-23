// CD-01 contract-domain: the expected statuses of schemathesis.toml against the contract.
//
// Schemathesis' `positive_data_acceptance` check fails when a schema-valid request gets a status
// outside its expected list, `negative_data_rejection` when an invalid one does. The contract
// documents refusals its schemas cannot express (422 for the capability rules of doc 03 §11, 429,
// 409, 304), so the lists in schemathesis.toml must cover them or the conformance run of OPS-03
// can never be green against a correct server.
//
// Reads the bundled contract: run `npm run contract:bundle` first (`npm run check` does).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const here = new URL(".", import.meta.url);
const config = readFileSync(new URL("schemathesis.toml", here), "utf8");
const contract = JSON.parse(readFileSync(new URL("dist/openapi.json", here), "utf8"));

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];

// The request could not be read (malformed JSON): never the answer to schema-valid input.
const NOT_FOR_VALID_INPUT = new Set(["400"]);
// The request is well-formed and the resource is in the wrong state: not a rejection of the input.
const NOT_FOR_INVALID_INPUT = new Set(["409", "410"]);

/** The `<check>.expected-statuses = [...]` line of the `[checks]` table (one line, strings). */
function expectedStatuses(check) {
  const line = new RegExp(`^${check}\\.expected-statuses\\s*=\\s*\\[([^\\]]*)\\]\\s*$`, "m").exec(config);
  assert.ok(line, `schemathesis.toml sets no ${check}.expected-statuses`);
  const statuses = [...line[1].matchAll(/"([^"]*)"/g)].map((match) => match[1]);
  assert.ok(statuses.length > 0, `${check}.expected-statuses is empty`);
  return statuses;
}

/** `"4xx"` covers every status of its class, any other entry one status. */
function covers(expected, status) {
  return expected.some((entry) =>
    /^[1-5]xx$/i.test(entry) ? entry[0] === status[0] : entry === status,
  );
}

/** [operationId, documented statuses] of every operation of the contract. */
function operations() {
  const found = [];
  for (const [path, item] of Object.entries(contract.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      found.push([operation.operationId ?? `${method} ${path}`, Object.keys(operation.responses ?? {})]);
    }
  }
  return found;
}

function uncovered(expected, skipped, wanted) {
  const missing = [];
  for (const [operationId, statuses] of operations()) {
    for (const status of statuses) {
      if (!wanted(status) || skipped.has(status) || covers(expected, status)) continue;
      missing.push(`${operationId} ${status}`);
    }
  }
  return missing;
}

test("the contract has operations to check", () => {
  assert.ok(operations().length > 0);
});

test("valid input: every status an operation documents for a readable request is expected", () => {
  const expected = expectedStatuses("positive_data_acceptance");
  assert.deepEqual(uncovered(expected, NOT_FOR_VALID_INPUT, () => true), []);
});

test("valid input: an unsupported combination (422) and the rate limit (429) are expected", () => {
  const expected = expectedStatuses("positive_data_acceptance");
  assert.ok(covers(expected, "422"), "422 unsupported_combination (doc 03 §11, OPS-03 rule 4)");
  assert.ok(covers(expected, "429"), "429 is documented on every operation");
});

test("valid input: a request that cannot be read (400) is not an expected answer", () => {
  const expected = expectedStatuses("positive_data_acceptance");
  assert.ok(!covers(expected, "400"));
});

test("invalid input: every refusal an operation documents is expected", () => {
  const expected = expectedStatuses("negative_data_rejection");
  assert.deepEqual(uncovered(expected, NOT_FOR_INVALID_INPUT, (status) => /^4\d\d$/.test(status)), []);
});

test("invalid input: a success is never an expected answer", () => {
  const expected = expectedStatuses("negative_data_rejection");
  for (const status of ["200", "201", "202", "204", "304"]) assert.ok(!covers(expected, status), status);
});
