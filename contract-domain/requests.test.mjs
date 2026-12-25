// CD-01 contract-domain: the server refuses an unknown field at every depth of a JSON request
// (AP-05, doc 08 S10), so every object of a JSON request body must say so: an object that is
// silent on other members tells a client, and the generated input of `npm run contract:fuzz`, that
// they are taken. `additionalProperties` or `unevaluatedProperties` in any form counts as saying it;
// a schema that composes parts (`allOf`) is left to its parts.
//
// Reads the bundled contract: run `npm run contract:bundle` first (`npm run check` does).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const contract = JSON.parse(readFileSync(new URL("dist/openapi.json", import.meta.url), "utf8"));

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];

/** Adds to `found` the place of every object under `schema` that says nothing about other members. */
function openObjects(schema, where, seen, found) {
  const name = typeof schema?.$ref === "string" ? schema.$ref.split("/").pop() : undefined;
  const node = name === undefined ? schema : contract.components?.schemas?.[name];
  const at = name ?? where;
  if (node === null || typeof node !== "object" || seen.has(at)) return;
  seen.add(at);
  const isObject = node.type === "object" || (node.properties !== undefined && node.type === undefined);
  if (isObject && node.allOf === undefined && node.additionalProperties === undefined && node.unevaluatedProperties === undefined) {
    found.push(at);
  }
  for (const [key, child] of Object.entries(node.properties ?? {})) openObjects(child, `${at}.${key}`, seen, found);
  if (node.items !== undefined) openObjects(node.items, `${at}[]`, seen, found);
  if (typeof node.additionalProperties === "object") openObjects(node.additionalProperties, `${at}{}`, seen, found);
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    (node[key] ?? []).forEach((child, index) => openObjects(child, `${at}.${key}${String(index)}`, seen, found));
  }
}

/** The JSON request body schemas of the contract, by `method path`. */
function jsonBodies() {
  const bodies = [];
  for (const [path, item] of Object.entries(contract.paths ?? {})) {
    for (const method of METHODS) {
      const schema = item?.[method]?.requestBody?.content?.["application/json"]?.schema;
      if (schema !== undefined) bodies.push([`${method} ${path}`, schema]);
    }
  }
  return bodies;
}

test("the contract has JSON request bodies to check", () => {
  assert.ok(jsonBodies().length > 0);
});

test("every object of a JSON request body says whether it takes other members", () => {
  const found = [];
  const seen = new Set();
  for (const [where, schema] of jsonBodies()) openObjects(schema, where, seen, found);
  assert.deepEqual(found, []);
});
