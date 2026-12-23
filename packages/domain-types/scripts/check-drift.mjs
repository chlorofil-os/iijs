// OPS-03 contract-tests: the types drift check (specs/19 "## OPS-03" behaviour 2; `npm run
// contract:types`, and the `check` script of this package). Runs in the dev environment, never
// on the host.
//
// Regenerates the types from contract-domain/openapi.yaml into a temporary directory with the
// DT-01 generator and fails when they differ from the committed src/generated.ts: a contract
// change without regenerated types fails, and so does a hand edit of the generated file.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GENERATED_URL, generate } from "./generate.mjs";

/** 1-based number of the first line that differs, for the failure message. */
export function firstDifferentLine(a, b) {
  const linesA = a.split("\n");
  const linesB = b.split("\n");
  const length = Math.max(linesA.length, linesB.length);
  for (let i = 0; i < length; i += 1) {
    if (linesA[i] !== linesB[i]) return i + 1;
  }
  return length;
}

/**
 * True when the committed types (`generatedUrl`, by default src/generated.ts) are what the
 * contract generates; prints why not.
 */
export async function checkDrift(generatedUrl = GENERATED_URL) {
  const directory = await mkdtemp(join(tmpdir(), "domain-types-"));
  try {
    const temporaryPath = join(directory, "generated.ts");
    await writeFile(temporaryPath, await generate(), "utf8");
    const fresh = await readFile(temporaryPath, "utf8");

    let committed;
    try {
      committed = await readFile(generatedUrl, "utf8");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      console.error(
        "domain-types: src/generated.ts does not exist. Run `npm run gen -w packages/domain-types` and commit the file.",
      );
      return false;
    }

    if (committed !== fresh) {
      const line = firstDifferentLine(committed, fresh);
      console.error(
        `domain-types: src/generated.ts differs from contract-domain/openapi.yaml (first difference at line ${line}). ` +
          "Run `npm run gen -w packages/domain-types` and commit the file; never edit it by hand.",
      );
      console.error(`  committed: ${committed.split("\n")[line - 1] ?? "(end of file)"}`);
      console.error(`  generated: ${fresh.split("\n")[line - 1] ?? "(end of file)"}`);
      return false;
    }
    console.log("domain-types: src/generated.ts matches the contract");
    return true;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length > 2) {
    console.error(`domain-types: unknown argument ${process.argv.slice(2).join(" ")} (check-drift takes none)`);
    process.exit(2);
  }
  try {
    if (!(await checkDrift())) process.exit(1);
  } catch (error) {
    console.error("domain-types: drift check failed");
    console.error(error);
    process.exit(1);
  }
}
