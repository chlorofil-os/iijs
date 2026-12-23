// CD-01 contract-domain: what the contract promises for a repeated create (convention 5,
// doc 06 §1 "Idempotency").
//
// There is no key store: each create that accepts `Idempotency-Key` is kept from repeating by a
// business key, and the handler answers a repeat either with the original record (`200`, as
// `POST /quotes` does) or with a `409` (as `POST /policies` and `POST /payout-batches` do,
// OQ-71). The contract must say which, per operation, and must not promise the original record
// where the server answers `409`.
//
// Reads the bundled contract: run `npm run contract:bundle` first (`npm run check` does).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const contract = JSON.parse(readFileSync(new URL("dist/openapi.json", import.meta.url), "utf8"));

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];
const RETURNS_ORIGINAL = /\brepeat\b[^.]*\breturns the original\b/i;
const REPEAT_CONFLICT = /\brepeat\b[^.]*`409`/i;

function resolve(node) {
  if (node?.$ref === undefined) return node;
  const path = node.$ref.replace(/^#\//, "").split("/");
  return resolve(path.reduce((at, key) => at?.[key], contract));
}

/** Every operation that accepts the `Idempotency-Key` header. */
function idempotentCreates() {
  const found = [];
  for (const [path, item] of Object.entries(contract.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const parameters = [...(item.parameters ?? []), ...(operation.parameters ?? [])].map(resolve);
      if (!parameters.some((p) => p?.in === "header" && p.name?.toLowerCase() === "idempotency-key")) continue;
      found.push({ id: operation.operationId ?? `${method} ${path}`, operation });
    }
  }
  return found;
}

test("the creates doc 06 names accept Idempotency-Key", () => {
  const ids = idempotentCreates().map(({ id }) => id).sort();
  assert.deepEqual(ids, ["financeCreatePayoutBatch", "policiesBookPolicy", "quotesCreateQuote"]);
});

test("each create states what a repeat answers, and documents that status", () => {
  for (const { id, operation } of idempotentCreates()) {
    const text = operation.description ?? "";
    const statuses = Object.keys(operation.responses ?? {});
    if (RETURNS_ORIGINAL.test(text)) {
      assert.ok(statuses.includes("200"), `${id} returns the original record on a repeat but documents no 200`);
    } else {
      assert.ok(REPEAT_CONFLICT.test(text), `${id} does not say what a repeat answers`);
      assert.ok(statuses.includes("409"), `${id} answers a repeat with 409 but documents no 409`);
    }
  }
});

test("a create whose repeat answers 409 is not called idempotent", () => {
  for (const { id, operation } of idempotentCreates()) {
    if (RETURNS_ORIGINAL.test(operation.description ?? "")) continue;
    assert.doesNotMatch(operation.description ?? "", /\bidempotent\b/i, id);
  }
});

test("the conventions do not promise the original record for every create", () => {
  const conflicting = idempotentCreates().some(({ operation }) => !RETURNS_ORIGINAL.test(operation.description ?? ""));
  if (!conflicting) return;
  assert.doesNotMatch(contract.info?.description ?? "", /returns the original record/i);
});
