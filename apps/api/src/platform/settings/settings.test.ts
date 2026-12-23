/** AP-11: every key the application can write is known to the database with the same type, against the migrated dev database. */
import { sql } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loadConfig } from "../config/index.js";
import { createDb } from "../db/index.js";
import type { Database } from "../db/index.js";
import { SETTINGS } from "./keys.js";
import { quoteShareLinks, SettingValidationError } from "./index.js";
import { validateSetting } from "./service.js";

let db: Database;
beforeAll(() => {
  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };
  db = createDb(loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000", DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "2",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1", STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  }));
});
afterAll(() => db.close());

it("knows every setting of the application, with its type", async () => {
  const { rows } = await db.withTransaction({ kind: "system" }, (trx) => sql<{ setting_key: string; expected_json_type: string }>`select setting_key, expected_json_type from platform.setting_definitions`.execute(trx));
  const known = new Map(rows.map((row) => [row.setting_key, row.expected_json_type]));
  expect(SETTINGS.filter((def) => known.get(def.key) !== def.jsonType).map((def) => def.key)).toEqual([]);
});

it("refuses a default link life above the maximum", () => {
  expect(validateSetting(quoteShareLinks, { default_days: 5, max_days: 5 })).toEqual({ default_days: 5, max_days: 5 });
  expect(() => validateSetting(quoteShareLinks, { default_days: 6, max_days: 5 })).toThrow(SettingValidationError);
});
