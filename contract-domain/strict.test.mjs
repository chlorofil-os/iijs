// OPS-03 contract-tests: the closed response schemas of contract-domain/strict.mjs
// (specs/19 "## OPS-03", Tests: "a deliberately undocumented field in a response is caught").
//
// Schemathesis can only refuse an undocumented response member when the schema it validates
// against is closed. These tests check the copy `contract:fuzz` validates against: a response
// schema that lists members is closed, a composed one is closed once at the top, a request schema
// and the published contract stay as written. The run itself proves the same end to end on a
// stub that answers an undocumented field (`contract-domain/fuzz.mjs`, self-check).
//
// Reads the bundled contract: run `npm run contract:bundle` first (`npm run check` does).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strictResponses } from "./strict.mjs";

const bundled = JSON.parse(readFileSync(new URL("dist/openapi.json", import.meta.url), "utf8"));

/** A small contract: one response schema of each shape, and one schema shared with a request. */
function fixture() {
  return {
    openapi: "3.1.0",
    info: { title: "fixture", version: "1" },
    paths: {
      "/things": {
        post: {
          requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } } },
          responses: {
            201: { description: "plain", content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } } },
            200: { description: "composed", content: { "application/json": { schema: { $ref: "#/components/schemas/Composed" } } } },
            202: { description: "list", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Thing" } } } } },
            203: { description: "open", content: { "application/json": { schema: { $ref: "#/components/schemas/Open" } } } },
            204: { description: "free-form", content: { "application/json": { schema: { type: "object" } } } },
            205: { description: "either", content: { "application/json": { schema: { oneOf: [{ $ref: "#/components/schemas/Thing" }, { type: "null" }] } } } },
            206: { description: "branches beside members", content: { "application/json": { schema: { $ref: "#/components/schemas/Branched" } } } },
            400: { $ref: "#/components/responses/Problem" },
          },
        },
      },
    },
    components: {
      responses: {
        Problem: { description: "problem", content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } } },
      },
      schemas: {
        Thing: { type: "object", required: ["id"], properties: { id: { type: "string" }, inner: { type: "object", properties: { a: { type: "string" } } } } },
        Composed: { allOf: [{ $ref: "#/components/schemas/Thing" }, { type: "object", properties: { extra: { type: "string" } } }] },
        Open: { type: "object", properties: { id: { type: "string" } }, additionalProperties: true },
        Problem: { type: "object", properties: { type: { type: "string" }, title: { type: "string" } } },
        Branched: { type: "object", properties: { kind: { type: "string" } }, oneOf: [{ properties: { a: { type: "string" } } }, { properties: { b: { type: "string" } } }] },
      },
    },
  };
}

const schemaOf = (contract, status, media = "application/json") =>
  contract.paths["/things"].post.responses[status].content[media].schema;

test("a response schema that lists members is closed, and so are its nested objects", () => {
  const schema = schemaOf(strictResponses(fixture()), 201);
  assert.equal(schema.$ref, undefined, "the response schema is inlined");
  assert.equal(schema.unevaluatedProperties, false);
  assert.equal(schema.properties.inner.unevaluatedProperties, false);
});

test("a composed response schema is closed at the top and its allOf parts stay open", () => {
  const schema = schemaOf(strictResponses(fixture()), 200);
  assert.equal(schema.unevaluatedProperties, false);
  for (const part of schema.allOf) assert.equal(part.unevaluatedProperties, undefined);
  // A member object inside a part is a value of its own and is closed.
  assert.equal(schema.allOf[0].properties.inner.unevaluatedProperties, false);
});

test("array items, oneOf branches that stand alone and responses by $ref are closed", () => {
  const strict = strictResponses(fixture());
  assert.equal(schemaOf(strict, 202).items.unevaluatedProperties, false);
  assert.equal(schemaOf(strict, 205).oneOf[0].unevaluatedProperties, false);
  assert.equal(schemaOf(strict, 205).oneOf[1].unevaluatedProperties, undefined, "not an object");
  assert.equal(schemaOf(strict, 400, "application/problem+json").unevaluatedProperties, false);
});

test("oneOf branches beside members of their own schema stay open; the schema is closed", () => {
  const schema = schemaOf(strictResponses(fixture()), 206);
  assert.equal(schema.unevaluatedProperties, false);
  for (const branch of schema.oneOf) assert.equal(branch.unevaluatedProperties, undefined);
});

test("a schema that says what happens to other members, or lists none, is left as written", () => {
  const strict = strictResponses(fixture());
  assert.equal(schemaOf(strict, 203).additionalProperties, true);
  assert.equal(schemaOf(strict, 203).unevaluatedProperties, undefined);
  assert.deepEqual(schemaOf(strict, 204), { type: "object" });
});

test("request bodies, components and the input are not changed", () => {
  const input = fixture();
  const before = structuredClone(input);
  const strict = strictResponses(input);
  assert.deepEqual(input, before, "the input is not changed");
  assert.deepEqual(strict.components, before.components);
  assert.deepEqual(strict.paths["/things"].post.requestBody, before.paths["/things"].post.requestBody);
});

test("a $ref that does not resolve is an error, not an open schema", () => {
  const input = fixture();
  input.paths["/things"].post.responses[201].content["application/json"].schema = { $ref: "#/components/schemas/Missing" };
  assert.throws(() => strictResponses(input), /Missing does not resolve/);
});

test("the domain contract: an undocumented member of /app-config is refused by the run's schema", () => {
  const strict = strictResponses(bundled);
  const schema = strict.paths["/app-config"].get.responses["200"].content["application/json"].schema;
  assert.equal(schema.unevaluatedProperties, false);
  assert.ok(!("undocumented_field" in schema.properties));
});

test("the domain contract: every JSON response schema with members is closed or says what others are", () => {
  const strict = strictResponses(bundled);
  const open = [];
  for (const [path, item] of Object.entries(strict.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      for (const [status, response] of Object.entries(operation?.responses ?? {})) {
        for (const [type, media] of Object.entries(response.content ?? {})) {
          const schema = media.schema;
          if (!type.endsWith("json") || schema?.properties === undefined) continue;
          if (!("unevaluatedProperties" in schema) && !("additionalProperties" in schema)) open.push(`${method} ${path} ${status}`);
        }
      }
    }
  }
  assert.deepEqual(open, []);
});

test("the domain contract: request bodies are the published ones", () => {
  const strict = strictResponses(bundled);
  for (const [path, item] of Object.entries(bundled.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (operation?.requestBody === undefined) continue;
      assert.deepEqual(strict.paths[path][method].requestBody, operation.requestBody, `${method} ${path}`);
    }
  }
});
