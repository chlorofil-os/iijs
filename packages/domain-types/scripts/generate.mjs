// DT-01 domain-types: generates src/generated.ts from contract-domain/openapi.yaml
// (specs/15 "## DT-01" behaviour 1 and 2). Runs in the dev environment, never on the host.
//
//   node scripts/generate.mjs           bundle the contract and write src/generated.ts
//   node scripts/generate.mjs --check   drift check: regenerate into a temporary file and
//                                       compare it with the committed src/generated.ts
//
// The generator is openapi-typescript (types only, no runtime). It resolves every $ref of the
// document itself, so the bundle step needs no file of its own.
// (confirm: the specs name no generator; openapi-typescript is the P0 choice, pinned to an
// exact version in package.json because another version may print the same contract differently)
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const CONTRACT_URL = new URL("../../../contract-domain/openapi.yaml", import.meta.url);
const GENERATED_URL = new URL("../src/generated.ts", import.meta.url);

const HEADER = `// DT-01 domain-types: GENERATED from contract-domain/openapi.yaml. Never edit by hand.
// Regenerate with \`npm run gen -w packages/domain-types\` in the dev environment; the drift
// check of \`npm run check\` fails when this file differs from the contract.

`;

/** The text of generated.ts for the contract as it is now. */
async function generate() {
  const ast = await openapiTS(CONTRACT_URL);
  return HEADER + astToString(ast);
}

/** 1-based number of the first line that differs, for the failure message. */
function firstDifferentLine(a, b) {
  const linesA = a.split("\n");
  const linesB = b.split("\n");
  const length = Math.max(linesA.length, linesB.length);
  for (let i = 0; i < length; i += 1) {
    if (linesA[i] !== linesB[i]) return i + 1;
  }
  return length;
}

async function write() {
  await writeFile(GENERATED_URL, await generate(), "utf8");
  console.log(`domain-types: wrote ${fileURLToPath(GENERATED_URL)}`);
}

async function check() {
  const directory = await mkdtemp(join(tmpdir(), "domain-types-"));
  try {
    const temporaryPath = join(directory, "generated.ts");
    await writeFile(temporaryPath, await generate(), "utf8");
    const fresh = await readFile(temporaryPath, "utf8");

    let committed;
    try {
      committed = await readFile(GENERATED_URL, "utf8");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      console.error(
        "domain-types: src/generated.ts does not exist. Run `npm run gen -w packages/domain-types` and commit the file.",
      );
      return false;
    }

    if (committed !== fresh) {
      console.error(
        `domain-types: src/generated.ts differs from contract-domain/openapi.yaml (first difference at line ${firstDifferentLine(committed, fresh)}). ` +
          "Run `npm run gen -w packages/domain-types` and commit the file.",
      );
      return false;
    }
    console.log("domain-types: src/generated.ts matches the contract");
    return true;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== "--check");
if (unknown.length > 0) {
  console.error(`domain-types: unknown argument ${unknown.join(" ")} (only --check is accepted)`);
  process.exit(2);
}

try {
  if (args.includes("--check")) {
    if (!(await check())) process.exit(1);
  } else {
    await write();
  }
} catch (error) {
  console.error("domain-types: generation failed");
  console.error(error);
  process.exit(1);
}
