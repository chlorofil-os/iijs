// OPS-03 contract-tests: the closed response schemas the conformance run validates against
// (specs/19 "## OPS-03", Errors and Tests: "a deliberately undocumented field in a response is
// caught").
//
// JSON Schema leaves an object open unless it says otherwise, so a response schema that lists
// `properties` without `additionalProperties` accepts any extra member, and Schemathesis'
// `response_schema_conformance` would pass a response carrying a field the contract does not
// document. `strictResponses` returns a copy of the bundled contract in which every response
// schema is inlined (local `$ref`s resolved, so a schema shared with a request body stays as
// written for the request) and every object schema that declares members and says nothing about
// others gets `unevaluatedProperties: false`.
//
// `unevaluatedProperties` (JSON Schema 2020-12, the dialect of OpenAPI 3.1) sees the members that
// `allOf`, `anyOf` and `oneOf` evaluate, so a composed schema is closed once, at the top: its
// `allOf` and `anyOf` parts, and the `oneOf` branches of a schema with members of its own, stay
// open. A schema that says `additionalProperties` or `unevaluatedProperties` itself, declares
// `patternProperties`, or lists no members (a free-form `type: object`) is left as written.
// Request bodies, parameters and headers are not changed: the run generates its input from them.
// (confirm: the specs ask for the undocumented field to be caught, not how; closing the response
// schemas for the run is the smallest way that does not change the published contract)
//
// The committed contract and the generated types (DT-01) are not touched: the copy is written to
// `contract-domain/dist/` by `contract-domain/fuzz.mjs`.

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];
const COMPOSITIONS = ["allOf", "anyOf", "oneOf"];
/** Keywords whose value is one subschema that describes a value of its own (an array item). */
const SINGLE = ["items", "additionalItems", "contains"];
/** Keywords whose value is a map of subschemas that each describe a value of their own. */
const MAPS = ["properties", "patternProperties", "$defs", "definitions"];
// Not entered: `then`, `else` and `dependentSchemas` apply together with the schema around them
// (closing them alone would refuse its members), `if`, `not` and `propertyNames` decide or invert
// a match, so closing them would change what the contract accepts.
/** Annotations a `$ref` may carry beside it without changing what the target accepts. */
const ANNOTATIONS = new Set(["description", "summary", "title", "deprecated", "readOnly", "writeOnly", "example", "examples"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** The value at a local JSON pointer (`#/components/schemas/Name`), or undefined. */
function pointer(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined;
  return ref
    .slice(2)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((at, key) => (isObject(at) || Array.isArray(at) ? at[key] : undefined), root);
}

/**
 * A copy of `schema` with every local `$ref` replaced by a copy of its target. A `$ref` that is
 * already being resolved further up (a recursive schema) is kept as a reference, so that branch
 * stays as the contract wrote it.
 */
function inline(root, schema, resolving = []) {
  if (Array.isArray(schema)) return schema.map((item) => inline(root, item, resolving));
  if (!isObject(schema)) return schema;
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/")) {
    const target = pointer(root, schema.$ref);
    if (target === undefined) throw new Error(`strictResponses: ${schema.$ref} does not resolve`);
    if (resolving.includes(schema.$ref)) return { ...schema };
    const resolved = inline(root, target, [...resolving, schema.$ref]);
    const siblings = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$ref"));
    const siblingKeys = Object.keys(siblings);
    if (siblingKeys.every((key) => ANNOTATIONS.has(key))) {
      return isObject(resolved) ? { ...resolved, ...siblings } : resolved;
    }
    // A `$ref` with constraints beside it: both apply, so the target becomes an `allOf` part.
    return { ...inline(root, siblings, resolving), allOf: [resolved, ...(inline(root, siblings.allOf, resolving) ?? [])] };
  }
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, inline(root, value, resolving)]));
}

/** The schema lists members of its own (`properties`), or composes parts that do. */
function declaresMembers(schema) {
  if (!isObject(schema)) return false;
  if (isObject(schema.properties) && Object.keys(schema.properties).length > 0) return true;
  return COMPOSITIONS.some((keyword) => Array.isArray(schema[keyword]) && schema[keyword].some(declaresMembers));
}

/** The schema already says what happens to members it does not list. */
function saysOthers(schema) {
  return "additionalProperties" in schema || "unevaluatedProperties" in schema || "patternProperties" in schema;
}

/**
 * Closes `schema` in place. `part` is true when a parent composes it with members found elsewhere
 * (an `allOf` or `anyOf` part, or a `oneOf` branch beside members of the parent): the parent is
 * closed instead, and closing the part would refuse the members the other parts declare.
 */
function close(schema, part = false) {
  if (Array.isArray(schema)) {
    for (const item of schema) close(item, part);
    return;
  }
  if (!isObject(schema) || "$ref" in schema) return;

  if (!part && declaresMembers(schema) && !saysOthers(schema)) schema.unevaluatedProperties = false;

  const ownMembers = isObject(schema.properties) && Object.keys(schema.properties).length > 0;
  for (const keyword of COMPOSITIONS) {
    if (!Array.isArray(schema[keyword])) continue;
    const branchStandsAlone = keyword === "oneOf" && !ownMembers;
    for (const member of schema[keyword]) close(member, !branchStandsAlone || part);
  }
  for (const keyword of MAPS) {
    if (isObject(schema[keyword])) for (const value of Object.values(schema[keyword])) close(value);
  }
  for (const keyword of SINGLE) close(schema[keyword]);
  if (Array.isArray(schema.prefixItems)) close(schema.prefixItems);
  if (isObject(schema.additionalProperties)) close(schema.additionalProperties);
  if (isObject(schema.unevaluatedProperties)) close(schema.unevaluatedProperties);
}

/** The response objects of one operation, `$ref`s to `components/responses` resolved. */
function responsesOf(root, operation) {
  const out = {};
  for (const [status, response] of Object.entries(operation.responses ?? {})) {
    let resolved = response;
    const seen = new Set();
    while (isObject(resolved) && typeof resolved.$ref === "string") {
      if (seen.has(resolved.$ref)) throw new Error(`strictResponses: ${resolved.$ref} refers to itself`);
      seen.add(resolved.$ref);
      const target = pointer(root, resolved.$ref);
      if (target === undefined) throw new Error(`strictResponses: ${resolved.$ref} does not resolve`);
      resolved = target;
    }
    out[status] = resolved;
  }
  return out;
}

/**
 * A copy of the bundled contract `contract` (parsed JSON) whose response schemas are inlined and
 * closed. The input is not changed.
 */
export function strictResponses(contract) {
  const copy = structuredClone(contract);
  for (const item of Object.values(copy.paths ?? {})) {
    if (!isObject(item)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (!isObject(operation)) continue;
      const responses = responsesOf(contract, operation);
      for (const [status, response] of Object.entries(responses)) {
        const strict = structuredClone(response);
        for (const media of Object.values(strict.content ?? {})) {
          if (!isObject(media) || media.schema === undefined) continue;
          media.schema = inline(contract, media.schema);
          close(media.schema);
        }
        responses[status] = strict;
      }
      operation.responses = responses;
    }
  }
  return copy;
}
