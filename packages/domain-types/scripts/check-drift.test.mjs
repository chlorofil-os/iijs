// OPS-03 contract-tests: the types drift check (specs/19 "## OPS-03" behaviour 2: generated types
// must equal the committed ones; a hand edit of `domain-types` fails).
//
// Works on copies of src/generated.ts in a temporary directory; the committed file is only read.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { checkDrift, firstDifferentLine } from "./check-drift.mjs";
import { GENERATED_URL } from "./generate.mjs";

let directory;
let committed;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "domain-types-drift-test-"));
  committed = await readFile(GENERATED_URL, "utf8");
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** A copy of generated.ts with `text` as its content; resolves to its URL. */
async function copy(name, text) {
  const path = join(directory, name);
  await writeFile(path, text, "utf8");
  return pathToFileURL(path);
}

test("the committed types are what the contract generates", async () => {
  assert.equal(await checkDrift(), true);
});

test("a hand edit of the generated types fails", async () => {
  const edited = committed.replace("export interface paths {", "export interface paths {\n    \"/hand-edited\": never;");
  assert.notEqual(edited, committed, "the fixture edit applies");
  assert.equal(await checkDrift(await copy("edited.ts", edited)), false);
});

test("a line appended by hand fails", async () => {
  assert.equal(await checkDrift(await copy("appended.ts", `${committed}export type HandWritten = string;\n`)), false);
});

test("missing generated types fail", async () => {
  assert.equal(await checkDrift(pathToFileURL(join(directory, "missing.ts"))), false);
});

test("the failure names the first line that differs", () => {
  assert.equal(firstDifferentLine("a\nb\nc", "a\nx\nc"), 2);
  assert.equal(firstDifferentLine("a\nb", "a\nb\nc"), 3);
});
