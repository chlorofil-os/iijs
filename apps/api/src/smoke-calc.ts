/**
 * OPS-12 command line: `node dist/smoke-calc.mjs`, run by `deploy/smoke.sh` in the web container after a release.
 * Prices golden vector G1 (doc 10) on the installation's database and exits 1 on any difference (doc 20 §9).
 */
import { loadConfig } from "./platform/config/index.js";
import { createDb } from "./platform/db/index.js";
import { goldenSmoke } from "./wiring/golden-smoke.js";

async function main(): Promise<string> {
  const db = createDb(loadConfig(process.env));
  try {
    const outcome = await goldenSmoke(db);
    if (!outcome.ok) throw new Error(outcome.differences.join("; "));
    return outcome.final_premium;
  } finally {
    await db.close();
  }
}

main().then(
  (premium) => console.log(`smoke-calc: G1 priced ${premium}`),
  (error: unknown) => {
    console.error(`smoke-calc: ${error instanceof Error ? error.message : "failed"}`);
    process.exitCode = 1;
  },
);
