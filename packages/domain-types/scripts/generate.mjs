// DT-01 domain-types: generates src/generated.ts from contract-domain/openapi.yaml
// (specs/15 "## DT-01" behaviour 1 and 2). Runs in the dev environment, never on the host.
//
//   node scripts/generate.mjs           bundle the contract and write src/generated.ts
//   node scripts/generate.mjs --check   drift check (OPS-03, scripts/check-drift.mjs)
//
// The generator is openapi-typescript (types only, no runtime). It resolves every $ref of the
// document itself, so the bundle step needs no file of its own.
// (confirm: the specs name no generator; openapi-typescript is the P0 choice, pinned to an
// exact version in package.json because another version may print the same contract differently)
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const CONTRACT_URL = new URL("../../../contract-domain/openapi.yaml", import.meta.url);
export const GENERATED_URL = new URL("../src/generated.ts", import.meta.url);

const HEADER = `// DT-01 domain-types: GENERATED from contract-domain/openapi.yaml. Never edit by hand.
// Regenerate with \`npm run gen -w packages/domain-types\` in the dev environment; the drift
// check of \`npm run check\` fails when this file differs from the contract.

`;

/** The text of generated.ts for the contract as it is now. */
export async function generate() {
  const ast = await openapiTS(CONTRACT_URL);
  return HEADER + astToString(ast);
}

async function write() {
  await writeFile(GENERATED_URL, await generate(), "utf8");
  console.log(`domain-types: wrote ${fileURLToPath(GENERATED_URL)}`);
}

// Run as a script; imported (by check-drift.mjs) it only exports.
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--check");
  if (unknown.length > 0) {
    console.error(`domain-types: unknown argument ${unknown.join(" ")} (only --check is accepted)`);
    process.exit(2);
  }
  try {
    if (args.includes("--check")) {
      const { checkDrift } = await import("./check-drift.mjs");
      if (!(await checkDrift())) process.exit(1);
    } else {
      await write();
    }
  } catch (error) {
    console.error("domain-types: generation failed");
    console.error(error);
    process.exit(1);
  }
}
