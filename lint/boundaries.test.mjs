// OPS-02 check: the boundary and cycle rules of eslint.config.js, run on the fixture trees.
//
// Each folder of lint/fixtures is a small copy of the repository layout (apps/api/src/<module>/<unit>,
// packages/calc-core/src/<unit>, apps/web/src/app/<unit>). ESLint runs on it with the repository's
// own eslint.config.js, so a rule that stops failing on a deliberate deep import or a deliberate
// cycle (specs/19 "## OPS-02", Tests) fails `npm run check` here.
//
// The fixtures are kept out of `npm run lint` (they are meant to fail) and out of every tsconfig.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const here = path.dirname(fileURLToPath(import.meta.url));
const configFile = path.join(here, "..", "eslint.config.js");

/** Lints one fixture tree; returns the number of files linted and the findings as "file rule messageId". */
async function lint(fixture) {
  const cwd = path.join(here, "fixtures", fixture);
  const eslint = new ESLint({ cwd, overrideConfigFile: configFile });
  const results = await eslint.lintFiles(["."]);
  const findings = results.flatMap((result) =>
    result.messages.map((message) => {
      const file = path.relative(cwd, result.filePath).split(path.sep).join("/");
      return `${file} ${message.ruleId} ${message.messageId}`;
    }),
  );
  return { files: results.length, findings: findings.sort() };
}

test("a deliberate deep import fails the check", async () => {
  const { findings } = await lint("deep-import");
  assert.deepEqual(findings, ["apps/api/src/platform/beta/index.ts calc-boundaries/unit-imports deepUnit"]);
});

test("a deliberate cycle fails the check, in every file of the cycle", async () => {
  const { findings } = await lint("cycle");
  assert.deepEqual(findings, [
    "packages/calc-core/src/alpha/index.ts calc-boundaries/no-cycle fileCycle",
    "packages/calc-core/src/beta/index.ts calc-boundaries/no-cycle fileCycle",
  ]);
});

test("two units that depend on each other through different files are a cycle", async () => {
  const { findings } = await lint("unit-cycle");
  assert.deepEqual(findings, [
    "apps/api/src/platform/alpha/one.ts calc-boundaries/no-cycle unitCycle",
    "apps/api/src/platform/beta/other.ts calc-boundaries/no-cycle unitCycle",
  ]);
});

test("an upward import, a same-layer import with no edge and an import of the composition root fail", async () => {
  const { findings } = await lint("layers");
  assert.deepEqual(findings, [
    "apps/api/src/catalog/items/index.ts calc-boundaries/unit-imports layer",
    "apps/api/src/platform/alpha/index.ts calc-boundaries/unit-imports layer",
    "apps/api/src/tariff/bundle/index.ts calc-boundaries/unit-imports compositionRoot",
  ]);
});

test("apps/web and apps/api never import each other; calc-core imports nothing from the repo", async () => {
  const { findings } = await lint("packages");
  assert.deepEqual(findings, [
    "apps/api/src/platform/alpha/index.ts calc-boundaries/unit-imports packageImport",
    "apps/api/src/platform/beta/index.ts calc-boundaries/unit-imports deepPackage",
    "apps/web/src/app/host/index.ts calc-boundaries/unit-imports packageImport",
    "packages/calc-core/src/alpha/index.ts calc-boundaries/unit-imports packageImport",
  ]);
});

test("an import type is judged like an import: deep import, upward layer, package rule and cycle", async () => {
  const { findings } = await lint("import-type");
  assert.deepEqual(findings, [
    "apps/api/src/platform/alpha/index.ts calc-boundaries/unit-imports layer",
    "apps/api/src/platform/beta/index.ts calc-boundaries/unit-imports deepUnit",
    "packages/calc-core/src/alpha/index.ts calc-boundaries/unit-imports packageImport",
    "packages/calc-core/src/delta/index.ts calc-boundaries/no-cycle fileCycle",
    "packages/calc-core/src/gamma/index.ts calc-boundaries/no-cycle fileCycle",
  ]);
});

test("imports the rules allow produce no finding", async () => {
  const { files, findings } = await lint("clean");
  assert.deepEqual(findings, []);
  assert.equal(files, 14, "every source file of the fixture is linted");
});
