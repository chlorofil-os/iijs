/**
 * TAR-03 insurer-overrides against the migrated and seeded dev database (specs/17 "## TAR-03" tests). The routes,
 * the guard and row level security are the real ones; step-up is passed and events are kept in memory.
 *
 * Fixtures, so a run leaves the shared tariff timeline as it found it:
 * - every override is made for an insurer created by this run (deactivated again in afterAll), on dates far in the
 *   future, so no bundle or quote of another suite ever picks one up;
 * - the rules of the seeded guideline in force (IRDAI-2026-4LAYER, `guidelines.json`) give the locked `cpa_amount`
 *   and the overridable `('*', parameter, '*')` add-on row;
 * - the seeded guidelines allow OD discounts up to 100 %, which the column check (0 to 100) already bounds, so a
 *   "discount above the guideline maximum" needs a guideline with a lower bound: one is published once, by SQL, on a
 *   day in 1990 where no other guideline is in force (no rate card is either, so no bundle can resolve it).
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInsurer, updateInsurer } from "../../catalog/catalog/index.js";
import { createUsers } from "../../iam/users/index.js";
import { createAccessGuard } from "../../platform/authz/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { createApp } from "../../platform/http/index.js";
import type { App } from "../../platform/http/index.js";
import { findPublishedOverridesOn, loadOverride, overrideRoutes } from "./index.js";

/** The fixture guideline with an OD discount bound of 25 % (see the header). */
const CAP_CODE = "TAR03-TEST-DISCOUNT-CAP-25";
const CAP_DAY = "[1990-01-01,1990-01-02)";

const published: { name: string; [key: string]: unknown }[] = [];
const principals = new Map<string, Principal>();
const insurers: string[] = [];
let db: Database;
let app: App;
let maker: string;
let checker: string;
let agent: string;
/** The seeded guideline that is open ended (in force from its start, with no end). */
let current: string;
let capGuide: string;
let draftGuide: string;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}
const system = <T>(fn: (tx: Db) => Promise<T>): Promise<T> => db.withTransaction({ kind: "system" }, fn);
/** CAT-01 writes are audited under a staff actor. */
const asStaff = <T>(fn: (tx: Db) => Promise<T>): Promise<T> => db.withTransaction({ kind: "staff", userId: maker }, fn);
const call = (as: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.server.inject({ method, url: `/api/v1${url}`, headers: { host: "localhost:3000", "x-test-user": as },
    ...(payload === undefined ? {} : { payload }) });

async function person(roles: RoleName[]): Promise<string> {
  const user = await system((tx) =>
    createUsers().createUser(tx, { fullName: "Test staff", status: "active", roles, mobile: `+919${String(randomInt(1e8, 1e9))}` }));
  principals.set(user.userId, { userId: user.userId, roles } as unknown as Principal);
  return user.userId;
}

async function insurer(): Promise<string> {
  const slug = `tar03-${randomUUID()}`;
  const made = await asStaff((tx) => createInsurer(tx, { slug, insurerName: `Insurer ${slug}`, linesOfBusiness: ["motor"] }));
  insurers.push(made.insurerId);
  return made.insurerId;
}

interface OdRow { vehicle_class_code: string; registration_zone?: string; powertrain?: string; tariff_subclass?: string;
  vehicle_age_slab?: string; band_code?: string; override_mode: "rate_percent" | "discount_percent"; override_value: string }
interface ParameterRow { vehicle_class_code: string; parameter_key: string; parameter_value: string; value_unit: string }

/** A draft override for `insurerId` against `guidelineId`, with its rows; answers the draft's id. */
async function draft(insurerId: string, guidelineId: string, rows: { od?: OdRow[]; parameters?: ParameterRow[] }) {
  const created = await call(maker, "POST", "/tariff/insurer-overrides",
    { override_code: `TAR03-${randomUUID()}`, insurer_id: insurerId, guideline_id: guidelineId });
  expect(created.statusCode, created.body).toBe(201);
  const header = created.json<{ id: string; status: string }>();
  expect(header.status).toBe("draft");
  const put = await call(maker, "PUT", `/tariff/insurer-overrides/${header.id}/rows`, { od: rows.od ?? [], parameters: rows.parameters ?? [] });
  expect(put.statusCode, put.body).toBe(204);
  return header.id;
}
const validate = (id: string) => call(maker, "POST", `/tariff/insurer-overrides/${id}/validate`, {});
const publish = (id: string, validFrom: string, validTo?: string) =>
  call(checker, "POST", `/tariff/insurer-overrides/${id}/publish`, { valid_from: validFrom, ...(validTo ? { valid_to: validTo } : {}) });

/** A draft that validates: a 10 % OD discount on every private car in zone A. */
async function validated(insurerId: string) {
  const id = await draft(insurerId, current, { od: [{ vehicle_class_code: "private-car", registration_zone: "A",
    override_mode: "discount_percent", override_value: "10.000" }] });
  const answer = await validate(id);
  expect(answer.statusCode, answer.body).toBe(200);
  return id;
}

beforeAll(async () => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/nonexistent", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const events = { publish: async (_tx: unknown, event: { name: string }) => { published.push(event); return randomUUID(); },
    subscribe: () => undefined } as unknown as Events;
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null), stepUp: () => async () => undefined },
  });
  app.register("/api/v1", overrideRoutes({ db, events }));
  await app.server.ready();
  await system((tx) => sql`update platform.module_access set enabled = array_append(enabled, 'calculator')
    where not 'calculator' = any (enabled)`.execute(tx));
  [maker, checker, agent] = [await person(["tariff_admin"]), await person(["tariff_admin"]), await person(["agent"])];

  current = await system(async (tx) => {
    const { rows } = await sql<{ guideline_id: string }>`select guideline_id from tariff.guideline_cards
      where status = 'published' and upper_inf(valid_during)`.execute(tx);
    return rows[0]?.guideline_id ?? "";
  });
  expect(current).not.toBe("");

  capGuide = await system(async (tx) => {
    const found = await sql<{ guideline_id: string }>`select guideline_id from tariff.guideline_cards
      where guideline_code = ${CAP_CODE}`.execute(tx);
    if (found.rows[0]) return found.rows[0].guideline_id;
    const { rows: [card] } = await sql<{ guideline_id: string }>`insert into tariff.guideline_cards
      (guideline_code, source_reference, created_by_user_id) values (${CAP_CODE}, 'TAR-03 test fixture', ${maker}::uuid)
      returning guideline_id`.execute(tx);
    const id = card?.guideline_id ?? "";
    await sql`insert into tariff.guideline_override_rules
      (guideline_id, vehicle_class_code, target_kind, target_key, mutability, min_value, max_value, rule_note) values
      (${id}::uuid, '*', 'od_discount_percent', '*', 'bounded', 0, 25, 'TAR-03 test: OD discounts up to 25 %'),
      (${id}::uuid, '*', 'own_damage_rate', '*', 'bounded', 0, 100, null),
      (${id}::uuid, '*', 'parameter', '*', 'overridable', null, null, null)`.execute(tx);
    await sql`update tariff.guideline_cards set status = 'validated', checksum = ${"0".repeat(64)}
      where guideline_id = ${id}::uuid`.execute(tx);
    await sql`update tariff.guideline_cards set status = 'published', valid_during = ${CAP_DAY}::daterange,
      approved_by_user_id = ${checker}::uuid where guideline_id = ${id}::uuid`.execute(tx);
    return id;
  });

  draftGuide = await system(async (tx) => {
    const { rows: [card] } = await sql<{ guideline_id: string }>`insert into tariff.guideline_cards
      (guideline_code, created_by_user_id) values (${`TAR03-DRAFT-${randomUUID()}`}, ${maker}::uuid)
      returning guideline_id`.execute(tx);
    return card?.guideline_id ?? "";
  });
});

afterAll(async () => {
  await system(async (tx) => {
    await sql`delete from tariff.guideline_cards where guideline_id = ${draftGuide}::uuid and status = 'draft'`.execute(tx);
  });
  await asStaff(async (tx) => {
    for (const id of insurers) await updateInsurer(tx, id, { isActive: false });
  });
  await app.server.close();
  await db.close();
});

describe("TAR-03 validation against the guideline", () => {
  it("refuses a row that sets an OD discount above the guideline maximum with guideline_violation", async () => {
    const id = await draft(await insurer(), capGuide, { od: [{ vehicle_class_code: "private-car", registration_zone: "A",
      override_mode: "discount_percent", override_value: "30.000" }] });
    const answer = await validate(id);
    expect([answer.statusCode, answer.json<{ code: string }>().code]).toEqual([422, "guideline_violation"]);
    expect(answer.body).toMatch(/od_discount_percent/);
    // The card stays a draft: it cannot leave draft with an error.
    const after = await call(maker, "GET", `/tariff/insurer-overrides/${id}`);
    expect(after.json<{ status: string }>().status).toBe("draft");

    // At the bound itself the same row is accepted.
    const atMax = await draft(await insurer(), capGuide, { od: [{ vehicle_class_code: "private-car", registration_zone: "A",
      override_mode: "discount_percent", override_value: "25.000" }] });
    expect((await validate(atMax)).statusCode).toBe(200);
  });

  it("refuses a parameter the guideline marks locked", async () => {
    const id = await draft(await insurer(), current, { parameters: [{ vehicle_class_code: "private-car",
      parameter_key: "cpa_amount", parameter_value: "400.00", value_unit: "rupees" }] });
    const answer = await validate(id);
    expect([answer.statusCode, answer.json<{ code: string }>().code]).toEqual([422, "guideline_violation"]);
    expect(answer.body).toMatch(/cpa_amount/);
  });

  it("accepts an overridable add-on parameter and freezes the card with a checksum", async () => {
    const id = await draft(await insurer(), current, { parameters: [{ vehicle_class_code: "private-car",
      parameter_key: "addons.zero_dep.pct_of_idv", parameter_value: "0.350", value_unit: "percent" }] });
    const answer = await validate(id);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json<{ checksum: string; errors: unknown[] }>()).toMatchObject({ checksum: expect.stringMatching(/^[0-9a-f]{64}$/), errors: [] });
    const after = (await call(maker, "GET", `/tariff/insurer-overrides/${id}`)).json<{ status: string; checksum: string }>();
    expect(after).toMatchObject({ status: "validated", checksum: answer.json<{ checksum: string }>().checksum });
    // Frozen: the rows of a validated card cannot be replaced.
    const put = await call(maker, "PUT", `/tariff/insurer-overrides/${id}/rows`, { od: [], parameters: [] });
    expect([put.statusCode, put.json<{ code: string }>().code]).toEqual([409, "card_not_draft"]);
  });

  it("rejects two wildcard rows that match the same cell with equal specificity", async () => {
    const tie = [
      { vehicle_class_code: "private-car", registration_zone: "A", vehicle_age_slab: "upto5", override_mode: "discount_percent", override_value: "5.000" },
      { vehicle_class_code: "private-car", registration_zone: "A", band_code: "1", override_mode: "discount_percent", override_value: "7.000" },
    ] as const;
    const id = await draft(await insurer(), current, { od: [...tie] });
    const answer = await validate(id);
    expect([answer.statusCode, answer.json<{ code: string }>().code]).toEqual([422, "validation_failed"]);

    // A more specific row for the shared cell decides it: exact row first, then rows with more wildcards.
    const decided = await draft(await insurer(), current, { od: [...tie, { vehicle_class_code: "private-car", registration_zone: "A",
      vehicle_age_slab: "upto5", band_code: "1", override_mode: "discount_percent", override_value: "6.000" }] });
    expect((await validate(decided)).statusCode).toBe(200);
  });
});

describe("TAR-03 drafts", () => {
  it("cannot create an override that references a draft guideline", async () => {
    const answer = await call(maker, "POST", "/tariff/insurer-overrides",
      { override_code: `TAR03-${randomUUID()}`, insurer_id: await insurer(), guideline_id: draftGuide });
    expect([answer.statusCode, answer.json<{ code: string }>().code]).toEqual([422, "validation_failed"]);
    expect(answer.body).toMatch(/guideline_id/);
  });

  it("is for the tariff_admin role only", async () => {
    expect((await call(agent, "GET", "/tariff/insurer-overrides")).statusCode).toBe(403);
  });
});

describe("TAR-03 publication", () => {
  it("forbids two published overrides of one insurer that overlap, allows them for two insurers", async () => {
    const [first, second] = [await insurer(), await insurer()];
    const a = await validated(first);
    expect((await call(maker, "POST", `/tariff/insurer-overrides/${a}/publish`, { valid_from: "2101-01-01", valid_to: "2101-07-01" })).json<{ code: string }>().code)
      .toBe("maker_checker_violation");
    const one = await publish(a, "2101-01-01", "2101-07-01");
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json()).toMatchObject({ status: "published", valid_from: "2101-01-01", valid_to: "2101-07-01", approved_by_user_id: checker });
    expect(published).toContainEqual(expect.objectContaining({ name: "InsurerOverridePublished", insurerOverrideId: a, insurerId: first,
      validFrom: "2101-01-01", checksum: expect.stringMatching(/^[0-9a-f]{64}$/) }));

    const b = await validated(first);
    const overlap = await publish(b, "2101-03-01", "2101-09-01");
    expect([overlap.statusCode, overlap.json<{ code: string }>().code]).toEqual([409, "validity_overlap"]);
    expect((await call(maker, "GET", `/tariff/insurer-overrides/${b}`)).json<{ status: string }>().status).toBe("validated");

    const c = await validated(second);
    const other = await publish(c, "2101-01-01", "2101-07-01");
    expect(other.statusCode, other.body).toBe(200);

    // Both are in force on a date inside the two periods, each loadable as its calc-core document.
    const on = await system((tx) => findPublishedOverridesOn(tx, "2101-02-01"));
    expect(on.map((o) => o.id)).toEqual(expect.arrayContaining([a, c]));
    expect(on.map((o) => o.id)).not.toContain(b);
    const card = await system((tx) => loadOverride(tx, a));
    expect(card).toMatchObject({ insurerId: first, validFrom: "2101-01-01", validTo: "2101-07-01", checksum: one.json<{ checksum: string }>().checksum });
    expect(card.ownDamageOverrides).toHaveLength(1);
  });

  it("refuses a valid_from outside the referenced guideline", async () => {
    const id = await validated(await insurer());
    const answer = await publish(id, "2020-01-01", "2020-02-01");
    expect([answer.statusCode, answer.json<{ code: string }>().code]).toEqual([422, "validation_failed"]);
  });
});
