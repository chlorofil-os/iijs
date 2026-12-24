// AP-07 audit, LLD test "every mutating route in the matrix produces a row (generated test)"
// (specs/16 "## AP-07"; doc 14 §2 rule 5: each state change and its audit row are in one
// transaction).
//
// Generated from the AP-18 route × role matrix: one case per POST, PUT, PATCH and DELETE key.
// Each case finds the unit that serves the route and requires that unit to write audit rows
// through `audit(trx, entry)`. A route that changes no state is listed with the reason; a route
// no unit serves yet is listed too, so serving it makes this test check it.
//
// The matrix and the units are read as source text, not imported: AP-07 sits below AP-18 and
// every module, and its tests run without the units above it (doc 14). Running every route end
// to end needs the fixtures of every module, which belong to their own tests.
// (confirm: a source-level check per serving unit stands in for a request per route)
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const MATRIX_FILE = join(SRC, "platform/authz/matrix.ts");

/** Mutating routes that change no state, so write no audit row. (confirm: the list) */
const NO_STATE_CHANGE: Readonly<Record<string, string>> = {
  "POST /quotes/calculate": "preview calculation; nothing is stored (ADR-05)",
  "POST /comparisons/calculate": "preview comparison; nothing is stored (ADR-05)",
};

/** Matrix keys no unit serves yet. */
const NOT_SERVED_YET: readonly string[] = ["POST /extract/policy"];

/**
 * Routes whose path is built at run time or adapted by the composition root, with the unit
 * folder (relative to `src/`) that serves them.
 */
const SERVED_BY: Readonly<Record<string, string>> = {
  "POST /rate-cards": "tariff/card-lifecycle",
  "POST /rate-cards/:id/validate": "tariff/card-lifecycle",
  "POST /rate-cards/:id/publish": "tariff/card-lifecycle",
  "POST /tariff/guidelines": "tariff/card-lifecycle",
  "POST /tariff/guidelines/:id/validate": "tariff/card-lifecycle",
  "POST /tariff/guidelines/:id/publish": "tariff/card-lifecycle",
  "POST /tariff/insurer-overrides": "tariff/card-lifecycle",
  "POST /tariff/insurer-overrides/:id/validate": "tariff/card-lifecycle",
  "POST /tariff/insurer-overrides/:id/publish": "tariff/card-lifecycle",
  "PUT /tariff/insurer-overrides/:id/rows": "tariff/insurer-overrides",
  // wiring/routes.ts adapts the AP-11 route object; AP-11 writes the row.
  "PATCH /settings": "platform/settings",
};

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

const files = sourceFiles(SRC)
  .filter((path) => path !== MATRIX_FILE && relative(SRC, path) !== join("db", "types.ts"))
  .map((path) => ({ path, folder: relative(SRC, dirname(path)), text: readFileSync(path, "utf8") }));

/** The mutating keys of the matrix (the step-up table repeats some keys: each is taken once). */
const MUTATING = [...new Set([...readFileSync(MATRIX_FILE, "utf8").matchAll(/^\s*"((?:POST|PUT|PATCH|DELETE) \/[^"]*)":/gm)].map((match) => match[1] ?? ""))];

/** A unit folder writes audit rows when one of its files calls `audit(` (also as an injected port). */
function writesAudit(folder: string): boolean {
  return files.some((file) => file.folder === folder && /\baudit\(/.test(file.text));
}

/** The unit folders that declare the route: a guarded route definition naming its path. */
function servingFolders(key: string): string[] {
  const fixed = SERVED_BY[key];
  if (fixed !== undefined) return [fixed];
  const path = key.slice(key.indexOf(" ") + 1);
  return [...new Set(files.filter((file) => file.text.includes(`"${path}"`) && file.text.includes("accessFor(")).map((file) => file.folder))];
}

describe("every mutating route in the AP-18 matrix writes an audit row", () => {
  it("reads the mutating routes of the matrix", () => {
    expect(MUTATING.length).toBeGreaterThan(50);
    expect(MUTATING).toContain("PATCH /settings");
  });

  it("lists only matrix keys as exempt, unserved or served by a fixed unit", () => {
    const stale = [...Object.keys(NO_STATE_CHANGE), ...NOT_SERVED_YET, ...Object.keys(SERVED_BY)].filter((key) => !MUTATING.includes(key));
    expect(stale).toEqual([]);
  });

  for (const key of MUTATING) {
    if (NO_STATE_CHANGE[key] !== undefined) continue;
    it(key, () => {
      const folders = servingFolders(key);
      if (NOT_SERVED_YET.includes(key)) {
        expect(folders, `${key} is served now: remove it from NOT_SERVED_YET`).toEqual([]);
        return;
      }
      expect(folders, `no unit serves ${key}: add it to SERVED_BY or NOT_SERVED_YET`).not.toEqual([]);
      for (const folder of SERVED_BY[key] === undefined ? [] : folders) expect(files.some((file) => file.folder === folder), `${folder} does not exist`).toBe(true);
      expect(folders.filter(writesAudit), `${key}: none of ${folders.join(", ")} calls audit()`).not.toEqual([]);
    });
  }
});
