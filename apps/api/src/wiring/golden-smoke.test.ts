/**
 * OPS-12 smoke check against the migrated and seeded dev database (doc 20 §9): golden vector G1 prices on the
 * installation's own bundle, the copy in the check is the vector of doc 10, and a difference or a failure is named.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../platform/config/index.js";
import { createDb } from "../platform/db/index.js";
import type { Database } from "../platform/db/index.js";
import { goldenSmoke, SMOKE_VECTOR } from "./golden-smoke.js";

let folder: string;
let db: Database;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "smoke-"));
  await writeFile(join(folder, "kek.json"), JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  db = createDb(loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "2",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: join(folder, "kek.json"), KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: folder, OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  }));
});

afterAll(async () => {
  await db.close();
  await rm(folder, { recursive: true, force: true });
});

describe("the golden smoke check", () => {
  it("carries doc 10 vector G1 as calc-core holds it", async () => {
    const file = JSON.parse(await readFile(new URL("../../../../packages/calc-core/test/vectors/G1.json", import.meta.url), "utf8")) as {
      id: string; as_of: string; rate_card: string; request: unknown; expected: { lines: unknown[]; totals: Record<string, string> };
    };
    expect({ id: SMOKE_VECTOR.id, as_of: SMOKE_VECTOR.as_of, rate_card: SMOKE_VECTOR.rate_card, request: SMOKE_VECTOR.request, lines: SMOKE_VECTOR.lines, final_premium: SMOKE_VECTOR.final_premium })
      .toEqual({ id: file.id, as_of: file.as_of, rate_card: file.rate_card, request: file.request, lines: file.expected.lines, final_premium: file.expected.totals["final_premium"] });
  });

  it("prices G1 on the seeded installation to the vector's figures", async () => {
    expect(await goldenSmoke(db)).toEqual({ ok: true, final_premium: "8634.95" });
  });

  it("names a difference from the vector", async () => {
    const outcome = await goldenSmoke(db, { ...SMOKE_VECTOR, final_premium: "8634.96" });
    expect(outcome).toEqual({ ok: false, differences: ["final premium 8634.95, expected 8634.96"] });
  });

  it("reports a calculation that cannot be made as a failure, not a figure", async () => {
    const outcome = await goldenSmoke(db, { ...SMOKE_VECTOR, as_of: "2001-01-01" });
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? [] : outcome.differences).toEqual([expect.stringMatching(/^G1 could not be priced: /)]);
  });
});
