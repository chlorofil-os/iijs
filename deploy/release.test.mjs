// OPS-12 check: the release path of deploy/ against doc 20 §9 (specs/20 "## 13", OPS-12).
//
// - the release history (deploy/lib/releases.sh): what is recorded, which commit a rollback goes to, and that a
//   rollback goes only to a commit released here before
// - the order of a release: migrate, then the worker, then web, then the smoke check; a rollback runs no migration
// - the SBOM: deploy/sbom.mjs, which the image is built with, gives a CycloneDX document of the production packages
// - the smoke check prices a golden vector through the release's own command
//
// The scripts that drive Docker are read as text; only the history functions are run, in a scratch folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { purlOf, sbomOf } from "./sbom.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
/** The lines of a script that run something: comments and blank lines left out. */
const code = (file) => read(file).split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("#")).join("\n");

/** Runs a function of releases.sh in `dir`; returns its stdout and exit status. */
function history(dir, call) {
  try {
    return { out: execFileSync("bash", ["-c", `set -euo pipefail; . "$1"; ${call}`, "releases", path.join(here, "lib/releases.sh")], { cwd: dir, encoding: "utf8" }), status: 0 };
  } catch (error) {
    return { out: String(error.stdout ?? ""), status: error.status };
  }
}

function scratch(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "release-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

test("a release is recorded as the one running now and appended to the history", () => scratch((dir) => {
  assert.equal(history(dir, `record_release . ${A} deploy; record_release . ${B} deploy`).status, 0);
  assert.equal(readFileSync(path.join(dir, "release"), "utf8"), `${B}\n`);
  const lines = readFileSync(path.join(dir, "releases"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`^${A} \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z deploy$`));
  assert.match(lines[1], new RegExp(`^${B} \\S+ deploy$`));
}));

test("a rollback goes to the release before the running one, and a second one further back", () => scratch((dir) => {
  history(dir, `record_release . ${A} deploy; record_release . ${B} deploy; record_release . ${C} deploy`);
  assert.deepEqual(history(dir, "previous_release ."), { out: `${B}\n`, status: 0 });
  // After going back to B, the next rollback goes to A, not to C, which was given up.
  history(dir, `record_release . ${B} rollback`);
  assert.deepEqual(history(dir, "previous_release ."), { out: `${A}\n`, status: 0 });
  history(dir, `record_release . ${A} rollback`);
  assert.equal(history(dir, "previous_release .").status, 1);
}));

test("an installation from before the history goes back to the commit it ran then", () => scratch((dir) => {
  writeFileSync(path.join(dir, "releases"), `${A} - deploy\n`);
  history(dir, `record_release . ${B} deploy`);
  assert.deepEqual(history(dir, "previous_release ."), { out: `${A}\n`, status: 0 });
}));

test("there is nothing to go back to before a second release", () => scratch((dir) => {
  assert.equal(history(dir, "previous_release .").status, 1);
  history(dir, `record_release . ${A} deploy`);
  assert.equal(history(dir, "previous_release .").status, 1);
}));

test("a rollback is taken only to a commit released here before", () => scratch((dir) => {
  writeFileSync(path.join(dir, "releases"), `${A} 2026-12-01T00:00:00Z deploy\n${B} 2026-12-02T00:00:00Z deploy\n`);
  assert.equal(history(dir, `was_released . ${A}`).status, 0);
  assert.equal(history(dir, `was_released . ${C}`).status, 1);
  assert.equal(history(dir, `was_released . ${A.slice(0, 12)}`).status, 1);
}));

test("a release migrates, then rolls the worker, then web, then runs the smoke check", () => {
  const deploy = code("deploy/deploy.sh");
  const at = (pattern) => {
    const index = deploy.search(pattern);
    assert.notEqual(index, -1, `deploy.sh: ${pattern}`);
    return index;
  };
  const steps = [at(/compose run --rm -T migrate/), at(/up -d --wait --wait-timeout 90 worker &&/), at(/up -d --wait --wait-timeout 90 web edge/), at(/\.\/smoke\.sh/), at(/record_release "\$ENV_DIR" "\$IMAGE_TAG" deploy/)];
  assert.deepEqual([...steps].sort((a, b) => a - b), steps);
  assert.match(deploy, /refused: uncommitted changes/);
});

test("a rollback runs no migration and records itself", () => {
  const rollback = code("deploy/rollback.sh");
  assert.doesNotMatch(rollback, /migrate/);
  assert.match(rollback, /was_released "\$ENV_DIR" "\$target"/);
  assert.match(rollback, /\.\/smoke\.sh "\$ENV_DIR"/);
  assert.match(rollback, /record_release "\$ENV_DIR" "\$IMAGE_TAG" rollback/);
});

test("the smoke check prices a golden vector with the release's own command", () => {
  assert.match(code("deploy/smoke.sh"), /node apps\/api\/dist\/smoke-calc\.mjs/);
  assert.match(read("apps/api/scripts/build.mjs"), /src\/smoke-calc\.ts/);
});

test("every image carries the SBOM made by the command tested here, and a release keeps it", () => {
  const dockerfile = read("Dockerfile");
  assert.match(dockerfile, /COPY deploy\/sbom\.mjs \/sbom\.mjs\nRUN node \/sbom\.mjs package-lock\.json > \/sbom\.cdx\.json/);
  assert.match(dockerfile, /COPY --from=build \/sbom\.cdx\.json sbom\.cdx\.json/);
  assert.match(code("deploy/deploy.sh"), /\/app\/sbom\.cdx\.json > "\$ENV_DIR\/sbom\/\$IMAGE_TAG\.cdx\.json"/);
});

test("the SBOM lists the production packages of the lockfile, not the development tools", () => {
  const sbom = JSON.parse(execFileSync(process.execPath, [path.join(here, "sbom.mjs"), path.join(root, "package-lock.json")], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(sbom.specVersion, "1.5");
  const names = new Set(sbom.components.map((component) => component.name));
  for (const runtime of ["fastify", "kysely", "react", "zod", "pg-boss"]) assert.ok(names.has(runtime), `SBOM lacks ${runtime}`);
  for (const tool of ["vitest", "eslint", "typescript"]) assert.ok(!names.has(tool), `SBOM holds the development tool ${tool}`);
  assert.ok(!names.has("@calc-v2/api"), "the repository's own workspaces are not packages of the SBOM");
  for (const component of sbom.components) {
    assert.equal(component.purl, purlOf(component.name, component.version));
    assert.equal(component["bom-ref"], component.purl);
  }
  assert.equal(new Set(sbom.components.map((component) => component.purl)).size, sbom.components.length);
});

test("an SBOM entry carries the package URL, the licence and the hash of the lockfile", () => {
  const integrity = `sha512-${Buffer.from("x".repeat(64)).toString("base64")}`;
  const lock = { name: "app", version: "1.0.0", lockfileVersion: 3, packages: {
    "": { name: "app", version: "1.0.0" },
    "apps/api": { name: "@calc-v2/api", version: "0.0.0" },
    "node_modules/@calc-v2/api": { resolved: "apps/api", link: true },
    "node_modules/@scope/lib": { version: "2.1.0", license: "MIT", integrity },
    "node_modules/tool": { version: "1.0.0", dev: true },
    "node_modules/opt": { version: "3.0.0", optional: true },
    "apps/api/node_modules/@scope/lib": { version: "2.1.0", license: "MIT", integrity },
  } };
  assert.deepEqual(sbomOf(lock).components, [
    { type: "library", "bom-ref": "pkg:npm/%40scope/lib@2.1.0", name: "@scope/lib", version: "2.1.0", purl: "pkg:npm/%40scope/lib@2.1.0",
      licenses: [{ expression: "MIT" }], hashes: [{ alg: "SHA-512", content: Buffer.from("x".repeat(64)).toString("hex") }], scope: "required" },
    { type: "library", "bom-ref": "pkg:npm/opt@3.0.0", name: "opt", version: "3.0.0", purl: "pkg:npm/opt@3.0.0", scope: "optional" },
  ]);
  assert.throws(() => sbomOf({ lockfileVersion: 1, dependencies: {} }), /version 2 or later/);
});
