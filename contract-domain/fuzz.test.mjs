// OPS-03 contract-tests: what `npm run contract:fuzz` (contract-domain/fuzz.mjs) runs against,
// checked without a server or Schemathesis (specs/19 "## OPS-03"). The run itself needs the dev
// environment or CI; these keep its inputs in step with the server and the contract.
//
// Reads the bundled contract: run `npm run contract:bundle` first (`npm run check` does).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FRAMEWORK_OPERATIONS, ROLES, SELF_CHECKS, STRICT, domainRunArgs, emailOf, frameworkRunArgs,
  workspacesOf } from "./fuzz.mjs";
import { strictResponses } from "./strict.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const contract = JSON.parse(read("dist/openapi.json"));

/** `METHOD /path/{param}` of every route of `contractRoutes` (apps/api/src/wiring/contract.ts). */
function mountedFrameworkRoutes() {
  const source = read("../apps/api/src/wiring/contract.ts");
  const table = /export function contractRoutes[\s\S]*?return \[([\s\S]*?)\];/.exec(source);
  assert.ok(table, "contractRoutes has a route table");
  return [...table[1].matchAll(/method:\s*"([A-Z]+)",\s*path:\s*"([^"]+)"/g)]
    .map(([, method, path]) => `${method} ${path.replace(/:([A-Za-z]+)/g, "{$1}")}`)
    .sort();
}

test("the framework operations fuzzed are the routes the server mounts", () => {
  assert.deepEqual(Object.keys(FRAMEWORK_OPERATIONS).sort(), mountedFrameworkRoutes());
});

test("each framework operation is fuzzed once", () => {
  const ids = Object.values(FRAMEWORK_OPERATIONS);
  assert.equal(new Set(ids).size, ids.length);
});

test("one run per role of the server", () => {
  const source = read("../apps/api/src/platform/authz/principal.ts");
  const names = /export const ROLE_NAMES = \[([^\]]*)\]/.exec(source);
  assert.ok(names, "principal.ts declares ROLE_NAMES");
  assert.deepEqual(ROLES, [...names[1].matchAll(/"([a-z_]+)"/g)].map((match) => match[1]));
});

test("each role has its own test user and workspaces, ids the server accepts", () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = ROLES.flatMap((_role, index) => Object.values(workspacesOf(index)));
  for (const id of ids) assert.match(id, uuid);
  assert.equal(new Set(ids).size, ids.length);
  const emails = ROLES.map(emailOf);
  for (const email of emails) assert.match(email, /^[a-z0-9.-]+@calc-v2\.test$/, "a reserved .test address");
  assert.equal(new Set(emails).size, emails.length);
});

test("each surface has a self-check, against the closed copy its run validates against", () => {
  assert.deepEqual(SELF_CHECKS.map(({ surface }) => surface).sort(), ["domain", "framework"]);
  for (const check of SELF_CHECKS) assert.equal(check.file, STRICT[check.surface]);
  const framework = SELF_CHECKS.find(({ surface }) => surface === "framework");
  assert.equal(FRAMEWORK_OPERATIONS[`GET ${framework.path}`], framework.operationId, "the framework self-check is a mounted route");
});

test("the domain self-check operation has a 200 example to answer with an undocumented member", () => {
  const check = SELF_CHECKS.find(({ surface }) => surface === "domain");
  const operation = contract.paths[check.path]?.get;
  assert.equal(operation?.operationId, check.operationId);
  const examples = Object.values(operation.responses["200"].content["application/json"].examples ?? {});
  assert.ok(examples.length > 0);
  assert.ok(!(check.member in examples[0].value), "the member is not documented");
});

/** The contract files of a run's arguments (`{ dir, name }`). */
const filesOf = (args) => args.filter((arg) => typeof arg !== "string").map(({ name }) => name);

test("both surfaces run on their closed copy, never on the published contract", () => {
  assert.deepEqual(filesOf(domainRunArgs()), ["schemathesis.toml", STRICT.domain]);
  assert.deepEqual(filesOf(frameworkRunArgs()), ["schemathesis-framework.toml", STRICT.framework]);
  assert.ok(!frameworkRunArgs().some((arg) => typeof arg === "string" && /openapi\.ya?ml|^https?:/.test(arg)));
});

test("the framework run is limited to the mounted routes", () => {
  const ids = frameworkRunArgs().flatMap((arg, i, all) => (all[i - 1] === "--include-operation-id" ? [arg] : []));
  assert.deepEqual(ids.sort(), Object.values(FRAMEWORK_OPERATIONS).sort());
});

test("a framework response schema left open, as the framework's Workspace is, is closed for the run", () => {
  // The framework contract's Workspace at v0.4.1: members listed, nothing said of others.
  const framework = {
    openapi: "3.1.0",
    info: { title: "framework", version: "0.4.1" },
    paths: {
      "/workspaces/{ws}": {
        get: { operationId: "getWorkspace", responses: { 200: { description: "ok",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Workspace" } } } } } },
      },
    },
    components: { schemas: { Workspace: { type: "object", required: ["id", "title", "rev", "updatedAt"],
      properties: { id: { type: "string" }, title: { type: "string" }, rev: { type: "string" }, updatedAt: { type: "string" } } } } },
  };
  const schema = strictResponses(framework).paths["/workspaces/{ws}"].get.responses[200].content["application/json"].schema;
  assert.equal(schema.unevaluatedProperties, false, "an extra member such as owner_email fails the run");
  assert.equal(framework.components.schemas.Workspace.unevaluatedProperties, undefined, "the framework contract is not changed");
});

test("both Schemathesis configs take the server and the token from the run, never a fixed host", () => {
  const domain = read("schemathesis.toml");
  const framework = read("schemathesis-framework.toml");
  assert.match(domain, /^base-url = "\$\{CONTRACT_FUZZ_BASE_URL\}"$/m);
  assert.match(framework, /^base-url = "\$\{CONTRACT_FUZZ_FRAMEWORK_URL\}"$/m);
  for (const config of [domain, framework]) {
    assert.match(config, /^headers = \{ Authorization = "Bearer \$\{CONTRACT_FUZZ_TOKEN\}" \}$/m);
    assert.doesNotMatch(config, /https?:\/\//, "no URL in the config");
  }
  assert.match(framework, /"path\.ws" = "\$\{CONTRACT_FUZZ_WORKSPACE\}"/);
  assert.match(framework, /"path\.ws" = "\$\{CONTRACT_FUZZ_SCRATCH_WORKSPACE\}"/);
});
