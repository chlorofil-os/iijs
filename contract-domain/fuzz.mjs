#!/usr/bin/env node
// OPS-03 contract-tests: `npm run contract:fuzz` (specs/19 "## OPS-03" behaviour 3 to 5, doc 10
// §3, doc 13 §6; P3 exit "contract:fuzz green"). Schemathesis against the real server, for both
// surfaces: the domain API at /api/v1 (contract-domain/openapi.yaml with the response schemas
// closed, strict.mjs) and the ChloroFilOS contract at /api/chlorofil (the framework's
// contract/openapi.yaml, bundled to JSON by Redocly and closed the same way: its published
// response schemas are open, so an undocumented member would pass there too). Runs in the dev
// environment or CI, never on the host and never against production. Needs a migrated and seeded
// database (`db:migrate`, `db:seed`) behind DATABASE_URL, and `npm run contract:bundle` first
// (the npm script does it).
//
// Steps:
//  1. Self-check, per surface: a stub answers GET /api/v1/app-config and GET
//     /api/chlorofil/capabilities with a member the contract does not document; the run must fail
//     on each (Tests: "a deliberately undocumented field in a response is caught"). If one
//     passes, the checks cannot see such a field and nothing else runs.
//  2. For each role: start the API in development mode (apps/api/scripts/dev.mjs) with the
//     development sign-in seeded as one test user holding only that role, sign in for a bearer
//     token, seed the role's workspace, run the scenarios of scenarios.mjs (a repeated
//     Idempotency-Key saves one quote; each combination a class does not offer answers 422
//     unsupported_combination; made-up credentials answer 401), then the domain surface, then the framework surface (a fresh
//     token each), stop the server. A role that x-roles does not list gets the documented 403.
//  3. Exit 1 when a self-check, a scenario or any run failed. Schemathesis prints each failing
//     response with the request that reproduces it (Errors: "fails the run with the offending
//     example"); a scenario prints the request and the answer.
//
// The development sign-in exists only outside production (AP-01 refuses its key there, IAM dev
// sign-in), so this script cannot obtain a session from a production server; it also refuses to
// start with NODE_ENV=production.
//
// Environment (all optional):
//   CONTRACT_FUZZ_RUNNER          `docker` (default: the official image, host network) or `uvx`
//                                 (uv's `uvx schemathesis==<version>`, no Docker)
//   CONTRACT_FUZZ_PORT            port of the server under test (default 3190)
//   CONTRACT_FUZZ_FRAMEWORK_SPEC  file path or URL of the framework contract's openapi.yaml;
//                                 default: the tag of the installed @chlorofil-os/core version
// Extra arguments go to every `schemathesis run` of step 2 (for example `--max-examples 20`).
//
// (confirm: the specs name no runner; Docker or uvx with the framework's pinned Schemathesis
// version is the framework's own contract:fuzz setup)
// (confirm: the server under test is the development launcher of apps/api, not the release image:
// the development sign-in is the only way to a session per role without a challenge)
// (confirm: the framework contract source; the npm package ships only its TypeScript types)
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenarios } from "./scenarios.mjs";
import { strictResponses } from "./strict.mjs";

/** The Schemathesis release the framework's contract:fuzz pins (chlorofil-os/scripts/contract-fuzz.mjs). */
export const SCHEMATHESIS_VERSION = "4.31.0";
const IMAGE = `schemathesis/schemathesis:${SCHEMATHESIS_VERSION}@sha256:58a4ffa68cd690a04eb70fd2d1c790acd54cd73986c777ec2556c901b6b707e4`;

/** Roles of doc 05 §2 (apps/api platform/authz ROLE_NAMES); one run each. */
export const ROLES = ["customer", "agent", "partner", "operations", "finance", "tariff_admin", "super_admin"];

/**
 * The framework operations the server mounts (`contractRoutes`, apps/api/src/wiring/contract.ts),
 * by method and contract path. Only these are fuzzed: the framework contract describes levels and
 * features this server does not serve. contract-domain/fuzz.test.mjs keeps the list equal to the
 * route table.
 */
export const FRAMEWORK_OPERATIONS = {
  "GET /capabilities": "getCapabilities",
  "GET /me": "getMe",
  "GET /workspaces": "listWorkspaces",
  "POST /workspaces": "createWorkspace",
  "GET /workspaces/{ws}": "getWorkspace",
  "DELETE /workspaces/{ws}": "deleteWorkspace",
  "GET /workspaces/{ws}/document": "getDocument",
  "PUT /workspaces/{ws}/document": "putDocument",
  "POST /workspaces/{ws}/cards": "createCard",
  "GET /workspaces/{ws}/cards/{id}": "getCard",
  "PATCH /workspaces/{ws}/cards/{id}": "patchCard",
  "DELETE /workspaces/{ws}/cards/{id}": "deleteCard",
  "POST /workspaces/{ws}/cards/{id}/move": "moveCard",
  "GET /workspaces/{ws}/sync/pull": "syncPull",
  "POST /workspaces/{ws}/sync/push": "syncPush",
  "GET /workspaces/{ws}/cards/{id}/permissions": "getEffectivePermissions",
  "GET /workspaces/{ws}/cards/{id}/grants": "listGrants",
  "POST /workspaces/{ws}/cards/{id}/grants": "createGrant",
  "DELETE /workspaces/{ws}/cards/{id}/grants/{grantId}": "deleteGrant",
  "GET /workspaces/{ws}/cards/{id}/links": "listLinkTokens",
  "POST /workspaces/{ws}/cards/{id}/links": "createLinkToken",
  "DELETE /workspaces/{ws}/cards/{id}/links/{linkId}": "revokeLinkToken",
  "POST /links/{token}": "redeemLinkToken",
};

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const DOMAIN_BASE = "/api/v1";
const FRAMEWORK_BASE = "/api/chlorofil";

/** The closed copies the runs validate against, in contract-domain/dist/. */
export const STRICT = { domain: "openapi.strict.json", framework: "framework.strict.json" };

/** Per surface, the operation and member the self-check stub answers wrongly. */
export const SELF_CHECKS = [
  { surface: "domain", file: STRICT.domain, base: DOMAIN_BASE, path: "/app-config", operationId: "authGetAppConfig", member: "undocumented_field" },
  { surface: "framework", file: STRICT.framework, base: FRAMEWORK_BASE, path: "/capabilities", operationId: "getCapabilities", member: "undocumented_field" },
];

/** The id of the note card `seedWorkspace` puts in each role's workspace. */
export const SEEDED_CARD = "7c0e2d0b-1f5e-4a8e-b0c7-2f1d9e6a4b33";

/** The `schemathesis` arguments of the domain run of one role. */
export function domainRunArgs(extra = []) {
  return ["--config-file", { dir: here, name: "schemathesis.toml" }, "--no-color", "run",
    { dir: join(here, "dist"), name: STRICT.domain }, ...extra];
}

/** The `schemathesis` arguments of the framework run of one role: the closed copy, the mounted routes. */
export function frameworkRunArgs(extra = []) {
  return ["--config-file", { dir: here, name: "schemathesis-framework.toml" }, "--no-color", "run",
    { dir: join(here, "dist"), name: STRICT.framework },
    ...Object.values(FRAMEWORK_OPERATIONS).flatMap((id) => ["--include-operation-id", id]), ...extra];
}

/** The two workspace ids of role number `index`: lower-case version-4 UUIDs, fixed per role. */
export function workspacesOf(index) {
  const id = (n) => `5c0ffee0-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  return { workspace: id(0xc0a000 + index * 2), scratch: id(0xc0a000 + index * 2 + 1) };
}

/** The test user of a role: a reserved `.test` address, no real person. */
export function emailOf(role) {
  return `contract-fuzz.${role.replaceAll("_", "-")}@calc-v2.test`;
}

/** The framework contract the pinned @chlorofil-os/core implements. */
function frameworkSpec() {
  const given = process.env.CONTRACT_FUZZ_FRAMEWORK_SPEC;
  if (given !== undefined && given !== "") return given;
  const require = createRequire(join(root, "apps", "web", "package.json"));
  const { version } = JSON.parse(readFileSync(require.resolve("@chlorofil-os/core/package.json"), "utf8"));
  // (confirm: the framework repository and its tag naming, `v<version>`)
  return `https://raw.githubusercontent.com/chlorofil-os/chlorofil/v${version}/contract/openapi.yaml`;
}

const isUrl = (location) => /^https?:\/\//.test(location);

/**
 * Runs a command to its end; resolves to the exit status and its output. Asynchronous, so a stub
 * served from this process can answer it.
 */
function run(command, commandArgs, options) {
  return new Promise((done, fail) => {
    const child = spawn(command, commandArgs, options);
    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    child.on("error", fail);
    child.on("close", (code) => done({ status: code ?? 1, output }));
  });
}

/**
 * Runs `schemathesis <args>`. A file argument is `{ dir, name }`; `files` maps each such host
 * directory to the path it is mounted at in the container. Resolves to the exit status and, with
 * `capture`, the output. Asynchronous: the self-check stub answers from this process meanwhile.
 */
function schemathesis({ args, env = {}, files = {}, capture = false }) {
  const runner = process.env.CONTRACT_FUZZ_RUNNER ?? "docker";
  const options = { env: { ...process.env, ...env }, stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit" };
  let command;
  let commandArgs;
  if (runner === "uvx") {
    command = "uvx";
    commandArgs = [`schemathesis==${SCHEMATHESIS_VERSION}`, ...args.map((arg) => (typeof arg === "string" ? arg : join(arg.dir, arg.name)))];
    // Outside the repository, so no schemathesis.toml is picked up from the working directory.
    options.cwd = tmpdir();
  } else if (runner === "docker") {
    const mounts = Object.entries(files).flatMap(([dir, mount]) => ["-v", `${dir}:${mount}:ro`]);
    const passed = Object.keys(env).flatMap((name) => ["-e", name]);
    command = "docker";
    commandArgs = ["run", "--rm", "--network", "host", ...mounts, ...passed, IMAGE,
      ...args.map((arg) => (typeof arg === "string" ? arg : `${files[arg.dir]}/${arg.name}`))];
  } else {
    return Promise.reject(new Error(`CONTRACT_FUZZ_RUNNER must be docker or uvx, not ${runner}`));
  }
  return run(command, commandArgs, options);
}

/** Writes `dist/<name>`, the closed copy of a bundled contract. */
function writeStrict(bundled, name) {
  mkdirSync(join(here, "dist"), { recursive: true });
  writeFileSync(join(here, "dist", name), `${JSON.stringify(strictResponses(bundled), null, 2)}\n`);
}

/**
 * Bundles the framework contract (a URL or a file, YAML) into dist/framework.json with the
 * repository's Redocly, and returns it parsed. Redocly runs in dist/, so no redocly.yaml of the
 * repository applies to a contract it does not own.
 */
async function bundleFramework(spec) {
  const location = isUrl(spec) || isAbsolute(spec) ? spec : resolve(process.cwd(), spec);
  const dist = join(here, "dist");
  mkdirSync(dist, { recursive: true });
  const out = join(dist, "framework.json");
  const { status, output } = await run(join(root, "node_modules", ".bin", "redocly"), ["bundle", location, "--output", out], {
    cwd: dist, env: { ...process.env, REDOCLY_TELEMETRY: "off" }, stdio: ["ignore", "pipe", "pipe"],
  });
  if (status !== 0) {
    process.stdout.write(output);
    throw new Error(`bundling the framework contract ${location} failed`);
  }
  return JSON.parse(readFileSync(out, "utf8"));
}

/** Step 1, one surface: the run must fail on a response member the contract does not document. */
async function selfCheck(check, bundled) {
  const dist = join(here, "dist");
  const response = bundled.paths?.[check.path]?.get?.responses?.["200"]?.content?.["application/json"];
  const first = Object.values(response?.examples ?? {})[0];
  // A bundled example may be a reference to `components/examples`.
  const entry = typeof first?.$ref === "string"
    ? first.$ref.replace(/^#\//, "").split("/").reduce((at, key) => at?.[key], bundled)
    : first;
  const example = entry?.value;
  if (example === undefined) throw new Error(`self-check: GET ${check.path} has no 200 example in the ${check.surface} contract`);
  const body = JSON.stringify({ ...example, [check.member]: "not in the contract" });
  const stub = createServer((request, reply) => {
    if (request.method === "GET" && new URL(request.url ?? "/", "http://stub").pathname === check.base + check.path) {
      reply.writeHead(200, { "content-type": "application/json" }).end(body);
      return;
    }
    reply.writeHead(404, { "content-type": "application/problem+json" }).end(JSON.stringify({ type: "about:blank", title: "Not Found", status: 404 }));
  });
  await new Promise((done) => stub.listen(0, "127.0.0.1", done));
  const { port } = stub.address();
  try {
    const { status, output } = await schemathesis({
      args: ["--no-color", "run", { dir: dist, name: check.file }, "--url", `http://127.0.0.1:${port}${check.base}`,
        "--include-operation-id", check.operationId, "--checks", "response_schema_conformance", "--max-examples", "1"],
      files: { [dist]: "/dist" },
      capture: true,
    });
    const caught = status !== 0 && output.includes(check.member);
    if (!caught) {
      process.stdout.write(output);
      console.error(`contract:fuzz: ${check.surface} self-check failed: an undocumented response member (${check.member}) was not reported`);
    } else {
      console.log(`contract:fuzz: ${check.surface} self-check passed: the undocumented member ${check.member} fails the run`);
    }
    return caught;
  } finally {
    await new Promise((done) => stub.close(done));
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The API in development mode, the development sign-in holding only `role`. */
async function startServer(role, port) {
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [join(root, "apps", "api", "scripts", "dev.mjs")], {
    env: {
      ...process.env,
      NODE_ENV: "development",
      HTTP_HOST: "127.0.0.1",
      HTTP_PORT: String(port),
      API_PORT: String(port),
      // The Host check of AP-05 accepts only the public origin's authority.
      PUBLIC_ORIGIN: origin,
      DEV_WORKER: "0",
      DEV_SIGN_IN_EMAIL: emailOf(role),
      DEV_SIGN_IN_ROLES: role,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  let exited = null;
  child.on("exit", (code, signal) => {
    exited = code ?? signal ?? "unknown";
  });
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`the API exited before it was ready (${exited})`);
    try {
      if ((await fetch(`${origin}/readyz`)).status === 200) return { child, origin, isRunning: () => exited === null };
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  child.kill("SIGTERM");
  throw new Error("the API was not ready within 180 s");
}

async function stopServer(server) {
  if (!server.isRunning()) return;
  const gone = new Promise((done) => server.child.once("exit", done));
  server.child.kill("SIGTERM");
  const timeout = sleep(15_000).then(() => "timeout");
  if ((await Promise.race([gone, timeout])) === "timeout") server.child.kill("SIGKILL");
}

/** A bearer access token of the development sign-in user. */
async function signIn(origin) {
  const response = await fetch(`${origin}${DOMAIN_BASE}/auth/dev/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "bearer" }),
  });
  const body = await response.json().catch(() => ({}));
  if (response.status !== 200 || typeof body.access_token !== "string") {
    throw new Error(`development sign-in answered ${response.status}`);
  }
  return body.access_token;
}

/** Creates the role's workspace (a root and one note), as the framework's contract:fuzz seeds it. */
async function seedWorkspace(origin, token, ws) {
  const tree = {
    id: "root",
    title: "Contract fuzz",
    type: "container",
    autoTitle: false,
    data: {},
    capabilities: { canDelete: false, canMove: false, canResize: false },
    children: [
      { id: SEEDED_CARD, title: "Note", type: "note", autoTitle: false, data: { text: "hello" }, capabilities: {}, children: [] },
    ],
  };
  const response = await fetch(`${origin}${FRAMEWORK_BASE}/workspaces/${ws}/document`, {
    method: "PUT",
    headers: { "content-type": "application/json", "if-none-match": "*", authorization: `Bearer ${token}` },
    body: JSON.stringify({ tree }),
  });
  // 412: it exists from an earlier run.
  if (response.status !== 201 && response.status !== 200 && response.status !== 412) {
    throw new Error(`seeding workspace ${ws} answered ${response.status}`);
  }
}

/** Step 2 for one role; resolves to the failed parts. `bundled` is the domain contract. */
async function fuzzRole(role, index, port, bundled, extra) {
  const failed = [];
  const server = await startServer(role, port);
  try {
    const { workspace, scratch } = workspacesOf(index);
    await seedWorkspace(server.origin, await signIn(server.origin), workspace);

    console.log(`contract:fuzz: ${role}: scenarios (credentials, Idempotency-Key repeat, unsupported combinations)`);
    const failures = await runScenarios({ role, origin: server.origin, token: await signIn(server.origin), contract: bundled,
      workspace, card: SEEDED_CARD });
    for (const failure of failures) console.error(`contract:fuzz: ${role}: ${failure}`);
    if (failures.length > 0) failed.push(`${role} scenarios`);

    console.log(`contract:fuzz: ${role}: domain API ${DOMAIN_BASE}`);
    const domain = await schemathesis({
      args: domainRunArgs(extra),
      env: { CONTRACT_FUZZ_BASE_URL: `${server.origin}${DOMAIN_BASE}`, CONTRACT_FUZZ_TOKEN: await signIn(server.origin) },
      files: { [here]: "/contract", [join(here, "dist")]: "/dist" },
    });
    if (domain.status !== 0) failed.push(`${role} domain`);

    console.log(`contract:fuzz: ${role}: ChloroFilOS contract ${FRAMEWORK_BASE}`);
    const contract = await schemathesis({
      args: frameworkRunArgs(extra),
      env: {
        CONTRACT_FUZZ_FRAMEWORK_URL: `${server.origin}${FRAMEWORK_BASE}`,
        CONTRACT_FUZZ_TOKEN: await signIn(server.origin),
        CONTRACT_FUZZ_WORKSPACE: workspace,
        CONTRACT_FUZZ_SCRATCH_WORKSPACE: scratch,
      },
      files: { [here]: "/contract", [join(here, "dist")]: "/dist" },
    });
    if (contract.status !== 0) failed.push(`${role} framework`);
  } finally {
    await stopServer(server);
  }
  return failed;
}

async function main() {
  if (process.env.NODE_ENV === "production") {
    console.error("contract:fuzz: refused, NODE_ENV is production (the run never targets production)");
    return 1;
  }
  const port = Number(process.env.CONTRACT_FUZZ_PORT ?? "3190");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("contract:fuzz: CONTRACT_FUZZ_PORT must be a port number");
    return 2;
  }
  const extra = process.argv.slice(2);
  const contracts = {
    domain: JSON.parse(readFileSync(join(here, "dist", "openapi.json"), "utf8")),
    framework: await bundleFramework(frameworkSpec()),
  };
  for (const surface of Object.keys(STRICT)) writeStrict(contracts[surface], STRICT[surface]);
  for (const check of SELF_CHECKS) {
    if (!(await selfCheck(check, contracts[check.surface]))) return 1;
  }

  const failed = [];
  for (const [index, role] of ROLES.entries()) {
    try {
      failed.push(...(await fuzzRole(role, index, port, contracts.domain, extra)));
    } catch (error) {
      console.error(`contract:fuzz: ${role}: ${error instanceof Error ? error.message : String(error)}`);
      failed.push(`${role} (not run)`);
    }
  }
  if (failed.length > 0) {
    console.error(`contract:fuzz: failed: ${failed.join(", ")}`);
    return 1;
  }
  console.log(`contract:fuzz: both surfaces conform for ${ROLES.length} roles`);
  return 0;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await main());
}
