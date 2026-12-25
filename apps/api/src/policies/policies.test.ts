/**
 * POL-01 to POL-03 and POL-05 against the migrated and seeded dev database (specs/18 tests). Routes, guard, triggers and row level
 * security are the real ones; events are kept in memory. The module is switched on and left on: the suites share it.
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUsers } from "../iam/users/index.js";
import { PARTNER_RETAINED, createPartners, partnerAnonymiser, partnerExporter } from "../partners/partners/index.js";
import type { Partners } from "../partners/partners/index.js";
import { createAccessGuard, toActor } from "../platform/authz/index.js";
import type { Principal, RoleName } from "../platform/authz/index.js";
import { loadConfig } from "../platform/config/index.js";
import { createCrypto } from "../platform/crypto/index.js";
import { createDb } from "../platform/db/index.js";
import type { Database } from "../platform/db/index.js";
import { createDocuments, registerUploadParser } from "../platform/documents/index.js";
import type { Events } from "../platform/events/index.js";
import { createApp } from "../platform/http/index.js";
import type { App } from "../platform/http/index.js";
import type { JobContext, Jobs } from "../platform/jobs/index.js";
import { createSettings } from "../platform/settings/index.js";
import { createStorage } from "../platform/storage/index.js";
import { bookingRoutes, createBooking, policyDocumentPolicy } from "./booking/index.js";
import type { Booking, BookingRulesInForce } from "./booking/index.js";
import { createPolicyImport } from "./policy-import/index.js";
import type { ImportResult } from "./policy-import/index.js";
import { defineRenewals, renewalRoutes } from "./renewals/index.js";
import { POLICYHOLDERS_RETAINED, anonymisePolicyholder, policyholderAnonymiser, policyholderExporter, policyholderRoutes } from "./policyholders/index.js";

const published: { name: string; [key: string]: unknown }[] = [];
const principals = new Map<string, Principal>();
const users = createUsers();
const queued: { queue: string; payload: object }[] = [];
const finished = new Set<string>();
const reminded: { userId: string; vars?: Record<string, string> }[] = [];
let remind = true;
let imports: ReturnType<typeof createPolicyImport>;
let renewals: ReturnType<typeof defineRenewals>;
let rules: BookingRulesInForce;
let db: Database;
let app: App;
let booking: Booking;
let partners: Partners;
let insurer: string;
let ops: string;
let finance: string;
let agent: string;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}
const system = <T>(fn: Parameters<Database["withTransaction"]>[1]) => db.withTransaction({ kind: "system" }, fn) as Promise<T>;
const sqlAs = (text: string) => system((trx) => sql.raw(text).execute(trx));
const mobile = () => `9${String(randomInt(1e8, 1e9))}`;
const number = () => `POL/${randomUUID().slice(0, 13).toUpperCase()}`;
const call = (as: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object | string, headers = {}) =>
  app.server.inject({ method, url: `/api/v1${url}`, headers: { host: "localhost:3000", "x-test-user": as, ...headers }, ...(payload === undefined ? {} : { payload }) });
const codeOf = (answer: { json: () => unknown }) => (answer.json() as { code?: string }).code;
const errorsOf = (answer: { json: () => unknown }) => Object.keys((answer.json() as { errors?: object }).errors ?? {}).sort();

async function person(roles: RoleName[]): Promise<string> {
  const { userId } = await system<{ userId: string }>((trx) => users.createUser(trx, { fullName: "Test person", status: "active", roles, mobile: mobile() }));
  principals.set(userId, { userId, roles } as unknown as Principal);
  return userId;
}
async function partner(status = "active"): Promise<{ id: string; userId: string }> {
  const userId = await person(["partner"]);
  const { rows } = await system<{ rows: { partner_id: string }[] }>((trx) => sql`insert into partners.partners (user_id, partner_type, status) values (${userId}, 'dealer', ${status}) returning partner_id`.execute(trx));
  const id = rows[0]?.partner_id ?? "";
  principals.set(userId, { userId, roles: ["partner"], partnerId: id } as unknown as Principal);
  return { id, userId };
}

const motor = (extra: object = {}) => ({ cover_type: "comprehensive", vehicle_class_code: "private-car", fuel_type: "petrol", vehicle_registration_number: "OD02AB1234", vehicle_make: "Maruti",
  vehicle_model: "Swift", seat_count: 5, engine_capacity_cc: 1197, own_damage_premium_amount: "7000.50", third_party_premium_amount: "3000.25", ...extra });
const policy = (partnerId: string | undefined, extra: object = {}) => ({ ...(partnerId === undefined ? {} : { partner_id: partnerId }), insurer_id: insurer, insurer_policy_number: number(), line_of_business: "motor",
  net_premium_amount: "10000.75", policy_start_on: "2026-12-01", policy_end_on: "2027-11-30", policyholder: { full_name: "Asha Rao", mobile_number: mobile() }, motor: motor(), ...extra });
async function book(as: string, body: object) {
  const response = await call(as, "POST", "/policies", body);
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ policy_id: string; partner_id: string; reporting_on: string; warnings: string[]; insurer_policy_number: string; policyholder: { policyholder_id: string }; motor: { vehicle_registration_number: string } }>();
}

beforeAll(async () => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp/calc-v2-policy-tests", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const jobs = { defineQueue: (def: unknown) => def, schedule: () => undefined, enqueue: async (_trx: unknown, queue: { name: string }, payload: object) => { queued.push({ queue: queue.name, payload }); return randomUUID(); }, latestState: async (_trx: unknown, _queue: unknown, key: string) => finished.has(key) ? "completed" : "pending" } as unknown as Jobs;
  const events = { publish: async (_trx: unknown, event: { name: string }) => { published.push(event); return randomUUID(); }, subscribe: () => undefined } as unknown as Events;
  const storage = createStorage(config, createCrypto(config));
  const documents = createDocuments({ db, jobs, storage, events });
  documents.registerOwnerPolicy("policy", policyDocumentPolicy);
  partners = createPartners({ users, events, settings: createSettings(db), kycGates: async () => ({ pan: true, bank: true, authority_to_solicit: true }) });
  booking = createBooking({ partners, events });
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null), stepUp: () => async () => undefined },
  });
  await registerUploadParser(app.server);
  imports = createPolicyImport({ db, jobs, storage, documents, booking, partners, rulesInForce: async () => rules });
  renewals = defineRenewals({ jobs, booking, partners, reminders: async () => ({ enabled: remind, days_before: [30, 7] }), notify: { notify: async (_trx, message) => void reminded.push(message as never) } });
  app.register("/api/v1", [...imports.routes, ...policyholderRoutes(db), ...bookingRoutes({ db, booking, partners, documents, rulesInForce: async () => rules }), ...renewalRoutes({ db, partners })]);
  await app.server.ready();
  await sqlAs("update platform.module_access set enabled = array_append(enabled, 'policies') where not 'policies' = any (enabled)");
  await sqlAs("update platform.module_access set enabled = array_append(enabled, 'renewals') where not 'renewals' = any (enabled)");
  insurer = (await system<{ rows: { insurer_id: string }[] }>((trx) => sql`select insurer_id from catalog.insurers where is_active and lines_of_business @> array['motor'] order by slug limit 1`.execute(trx))).rows[0]?.insurer_id ?? "";
  [ops, finance, agent] = [await person(["operations"]), await person(["finance"]), await person(["agent"])];
});
beforeEach(() => {
  rules = { selfBooking: true, cutAndPay: false, quoteConversion: false, quoteValidityDays: 15 };
  published.length = 0;
});
afterAll(async () => {
  await app.server.close();
  await db.close();
});

describe("booking from a quote", () => {
  const convert = (as: string, id: string) => call(as, "POST", `/quotes/${id}/convert`);
  async function quoteOf(owner: string, days = 0): Promise<string> {
    const { rows } = await system<{ rows: { quote_id: string }[] }>((trx) => sql`
      insert into quotes.quotes (owner_user_id, client_request_id, source_workspace_id, source_workspace_card_id, vehicle_class_code, cover_type, pricing_on, rate_card_id, rate_card_checksum, guideline_id, guideline_checksum,
        insurer_id, engine_version, rounding_policy, calculation_inputs, premium_lines, total_own_damage_amount, total_third_party_amount, net_premium_amount, gst_total_amount, final_premium_amount)
      select ${owner}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, 'private-car', 'comprehensive', (now() at time zone 'Asia/Kolkata')::date - ${days}::int, r.rate_card_id, r.checksum, g.guideline_id, g.checksum,
        ${insurer}, 'test', 'LINE_HALF_UP', ${'{"vehicle_class":"private-car","policy_variant":"comprehensive"}'}::jsonb,
        ${'[{"code":"od","amount":"7000.50","tax_group":"STD"},{"code":"tp","amount":"3000.25","tax_group":"STD"}]'}::jsonb, 7000.50, 3000.25, 10000.75, 1800.14, 11800.89
      from tariff.cards r, tariff.guideline_cards g where r.status = 'published' and g.status = 'published'
        and r.valid_during @> ((now() at time zone 'Asia/Kolkata')::date - ${days}::int) and g.valid_during @> ((now() at time zone 'Asia/Kolkata')::date - ${days}::int) limit 1 returning quote_id`.execute(trx));
    const id = rows[0]?.quote_id ?? "";
    await system((trx) => sql`insert into quotes.subjects (quote_id, insured_name, vehicle_registration_number) values (${id}, 'Asha Rao', 'OD02AB1234')`.execute(trx));
    return id;
  }

  it("fills in what the quote knows, and the policy keeps the quote", async () => {
    rules.quoteConversion = true;
    const [mine, other] = [await partner(), await partner()];
    const quoteId = await quoteOf(mine.userId);
    const draft = await convert(mine.userId, quoteId);
    expect(draft.statusCode, draft.body).toBe(200);
    expect(draft.json()).toEqual({ source_quote_id: quoteId, vehicle_class: "private-car", cover_type: "comprehensive", insurer_id: insurer, total_od: "7000.50", total_tp: "3000.25",
      net_premium: "10000.75", insured_name: "Asha Rao", vehicle_no: "OD02AB1234" });
    expect(draft.headers["cache-control"]).toBe("no-store");
    expect((await convert(ops, quoteId)).statusCode).toBe(200);
    expect([codeOf(await convert(other.userId, quoteId)), codeOf(await convert(ops, randomUUID())), codeOf(await convert(ops, "x"))]).toEqual(["not_found", "not_found", "not_found"]);
    const made = await book(mine.userId, policy(undefined, { source_quote_id: quoteId }));
    expect(made).toMatchObject({ source_quote_id: quoteId, warnings: [] });
  });

  it("is refused while conversion or self-booking is off, to other roles, for a partner on hold and for an old quote", async () => {
    const mine = await partner();
    const quoteId = await quoteOf(mine.userId);
    expect(codeOf(await convert(ops, quoteId))).toBe("conversion_disabled");
    rules.quoteConversion = true;
    expect([(await convert(agent, quoteId)).statusCode, (await convert(finance, quoteId)).statusCode]).toEqual([403, 403]);
    const mixed = await person(["tariff_admin"]);
    principals.set(mixed, { userId: mixed, roles: ["tariff_admin", "partner"], partnerId: (await partner()).id } as unknown as Principal);
    expect(codeOf(await convert(mixed, quoteId))).toBe("not_found");
    const held = await partner("suspended");
    expect((await convert(held.userId, await quoteOf(held.userId))).statusCode).toBe(403);
    rules.selfBooking = false;
    expect(codeOf(await convert(mine.userId, quoteId))).toBe("booking_not_allowed");
    rules.selfBooking = true;
    expect((await convert(mine.userId, await quoteOf(mine.userId, 15))).statusCode).toBe(200);
    const old = await quoteOf(mine.userId, 16);
    expect(codeOf(await convert(mine.userId, old))).toBe("quote_expired");
    expect((await book(mine.userId, policy(undefined, { source_quote_id: old }))).warnings).toEqual(["quote_expired"]);
  });
});

describe("booking", () => {
  it("stores the policy, its vehicle and its holder together, and announces it", async () => {
    const { id } = await partner();
    const made = await book(ops, policy(id, { insurer_policy_number: "  ab/12-x ".concat(randomUUID().slice(0, 6)), motor: motor({ vehicle_registration_number: "od 02 ab 1234" }), issued_on: "2026-11-28" }));
    expect(made).toMatchObject({ partner_id: id, reporting_on: "2026-11-28", warnings: [], motor: { vehicle_registration_number: "OD02AB1234" } });
    expect(made.insurer_policy_number).toMatch(/^AB\/12-X /);
    expect(published).toEqual([{ name: "PolicyBooked", policyId: made.policy_id, partnerId: id }]);
    expect(await system((trx) => booking.getCommissionInputs(trx, made.policy_id))).toMatchObject({ partnerId: id, reportingOn: "2026-11-28", netPremiumAmount: "10000.75", motor: { cover_type: "comprehensive", own_damage_premium_amount: "7000.50" } });
  });

  it("books for the partner who is signed in, whatever partner is posted", async () => {
    const [mine, other] = [await partner(), await partner()];
    expect((await book(mine.userId, policy(other.id))).partner_id).toBe(mine.id);
    expect(errorsOf(await call(ops, "POST", "/policies", policy(undefined)))).toEqual(["partner_id"]);
  });

  it("tells who booked a policy (AP-00 does not notify a partner of their own booking)", async () => {
    const { id, userId } = await partner();
    const [own, forThem] = [await book(userId, policy(id)), await book(ops, policy(id))];
    expect(await system((trx) => booking.bookedBy(trx, own.policy_id))).toBe(userId);
    expect(await system((trx) => booking.bookedBy(trx, forThem.policy_id))).toBe(ops);
    await expect(system((trx) => booking.bookedBy(trx, randomUUID()))).rejects.toMatchObject({ status: 404 });
  });

  it("is refused to agents and finance, to a partner while self-booking is off, and for a partner who is not active", async () => {
    const { id, userId } = await partner();
    expect((await call(agent, "POST", "/policies", policy(id))).statusCode).toBe(403);
    expect((await call(finance, "POST", "/policies", policy(id))).statusCode).toBe(403);
    rules.selfBooking = false;
    expect(codeOf(await call(userId, "POST", "/policies", policy(id)))).toBe("booking_not_allowed");
    const suspended = await partner("suspended");
    expect(codeOf(await call(ops, "POST", "/policies", policy(suspended.id)))).toBe("booking_not_allowed");
  });

  it.each<[string, object, string[]]>([
    ["premiums that do not add up", { net_premium_amount: "10000.76" }, ["net_premium_amount"]],
    ["own damage on liability only", { motor: motor({ cover_type: "liability_only" }) }, ["motor.own_damage_premium_amount"]],
    ["third party on own damage only", { motor: motor({ cover_type: "own_damage_only" }) }, ["motor.third_party_premium_amount"]],
    ["own damage only on a taxi", { net_premium_amount: "7000.50", motor: motor({ cover_type: "own_damage_only", vehicle_class_code: "pcv-taxi", third_party_premium_amount: "0.00" }) }, ["motor.cover_type"]],
    ["a diesel scooter of no known kind", { motor: motor({ vehicle_class_code: "two-wheeler", fuel_type: "diesel", vehicle_subtype: "tank" }) }, ["motor.fuel_type", "motor.vehicle_subtype"]],
    ["a petrol car without its engine size", { motor: motor({ engine_capacity_cc: null }) }, ["motor.engine_capacity_cc"]],
    ["a period that ends before it starts", { policy_end_on: "2026-12-01" }, ["policy_end_on"]],
    ["cut and pay while it is off", { payment_type: "cut_and_pay" }, ["payment_type"]],
    ["a product on a motor policy", { product: "floater" }, ["product"]],
    ["a motor policy without a vehicle", { motor: undefined }, ["motor"]],
    ["a vehicle on a health policy", { line_of_business: "health", product: "floater" }, ["motor"]],
    ["an insurer that does not exist", { insurer_id: "00000000-0000-4000-8000-000000000000" }, ["insurer_id"]],
  ])("refuses %s", async (_name, change, fields) => {
    const { id } = await partner();
    const answer = await call(ops, "POST", "/policies", policy(id, change));
    expect([answer.statusCode, errorsOf(answer)]).toEqual([422, fields]);
  });

  it("accepts a Bharat-series number, and money only as text with two decimals", async () => {
    const { id } = await partner();
    await book(ops, policy(id, { motor: motor({ vehicle_registration_number: "22 BH 1234 AA" }) }));
    for (const net_premium_amount of [10000.75, "10000.7", "1e4", "-1.00"]) expect((await call(ops, "POST", "/policies", policy(id, { net_premium_amount }))).statusCode).toBe(422);
  });

  it("holds the premium sum in the database too", async () => {
    const { id } = await partner();
    const made = await book(ops, policy(id));
    await expect(sqlAs(`update policies.motor set own_damage_premium_amount = 1 where policy_id = '${made.policy_id}'`)).rejects.toThrow();
  });
});

describe("policy numbers", () => {
  it("names a partner's own duplicate, and hides another partner's behind a refusal without a cause", async () => {
    const [mine, other] = [await partner(), await partner()];
    const body = policy(undefined);
    await book(other.userId, body);
    expect(codeOf(await call(other.userId, "POST", "/policies", { ...body, policyholder: { full_name: "B", mobile_number: mobile() } }))).toBe("duplicate_policy_number");
    published.length = 0;
    const refused = await call(mine.userId, "POST", "/policies", { ...body, insurer_policy_number: ` ${body.insurer_policy_number.toLowerCase()} ` });
    expect(refused.json()).toMatchObject({ status: 422, code: "booking_rejected", detail: "This policy cannot be booked. Contact support." });
    expect(refused.body).not.toMatch(/number|partner|duplicate/);
    expect(published).toEqual([]);
    const { rows } = await system<{ rows: { n: string }[] }>((trx) => sql`select count(*) as n from platform.audit_log where action_name = 'policy_number_cross_partner' and entity_id = ${mine.id}`.execute(trx));
    expect(rows[0]?.n).toBe("1");
    expect((await call(mine.userId, "GET", "/policyholders")).json()).toMatchObject({ data: [] });
  });
});

describe("policyholders", () => {
  it("finds the same mobile again within a partner, also when two bookings race, and never across partners", async () => {
    const [mine, other] = [await partner(), await partner()];
    const holder = { full_name: "Asha Rao", mobile_number: mobile() };
    const [a, b] = await Promise.all([book(ops, policy(mine.id, { policyholder: holder })), book(ops, policy(mine.id, { policyholder: holder }))]);
    expect(a.policyholder.policyholder_id).toBe(b.policyholder.policyholder_id);
    expect((await book(ops, policy(mine.id, { policyholder: { ...holder, full_name: "A Rao" } }))).warnings).toEqual(["policyholder_name_differs"]);
    const theirs = await book(ops, policy(other.id, { policyholder: holder }));
    expect(theirs.policyholder.policyholder_id).not.toBe(a.policyholder.policyholder_id);
    expect((await call(mine.userId, "GET", `/policyholders/${theirs.policyholder.policyholder_id}`)).statusCode).toBe(404);
    expect((await call(mine.userId, "GET", `/policies/${theirs.policy_id}`)).statusCode).toBe(404);
    expect((await call(mine.userId, "GET", "/policies")).json<{ data: { partner_id: string }[] }>().data.map((row) => row.partner_id)).toEqual([mine.id, mine.id, mine.id]);
    await system((trx) => anonymisePolicyholder(trx, a.policyholder.policyholder_id));
    expect((await call(ops, "GET", `/policyholders?filter[partner]=${mine.id}`)).json()).toMatchObject({ data: [] });
    expect((await call(ops, "GET", `/policies/${a.policy_id}`)).json()).toMatchObject({ policyholder: { full_name: "Anonymised" } });
  });
});

describe("corrections", () => {
  it("announces a change of a commission input by name, and stays silent about the rest", async () => {
    const { id, userId } = await partner();
    const { policy_id: policyId } = await book(ops, policy(id));
    published.length = 0;
    const patch = (body: object, as = ops) => call(as, "PATCH", `/policies/${policyId}`, body);
    expect((await patch({ motor: { vehicle_model: "Baleno", vehicle_registration_number: "OD02AB9999" }, policyholder: { full_name: "Asha R Rao" } })).json())
      .toMatchObject({ motor: { vehicle_model: "Baleno", vehicle_make: "Maruti" }, policyholder: { full_name: "Asha R Rao" } });
    expect(published).toEqual([]);
    expect(errorsOf(await patch({ net_premium_amount: "11000.75" }))).toEqual(["net_premium_amount"]);
    expect((await patch({ net_premium_amount: "11000.75", motor: { own_damage_premium_amount: "8000.50" }, issued_on: "2026-11-30" })).statusCode).toBe(200);
    expect(published).toEqual([{ name: "PolicyEdited", policyId, changedFields: ["net_premium_amount", "own_damage_premium_amount", "reporting_on"] }]);
    expect((await patch({ net_premium_amount: "1.00" }, userId)).statusCode).toBe(403);
    expect((await patch({ partner_id: id })).statusCode).toBe(422);
    const { rows } = await system<{ rows: { line: string }[] }>((trx) => sql`select a::text as line from platform.audit_log a where entity_id = ${policyId}`.execute(trx));
    expect(rows.map((row) => row.line).join("\n")).not.toMatch(/OD02AB9999|Asha/);
  });

  it("cancels once, within the period, and then nothing moves", async () => {
    const { id } = await partner();
    const { policy_id: policyId } = await book(ops, policy(id));
    published.length = 0;
    const cancel = (cancelled_on: string) => call(ops, "POST", `/policies/${policyId}/cancel`, { cancelled_on, reason: "Sold the car" });
    expect((await cancel("2026-11-30")).statusCode).toBe(422);
    expect((await cancel("2026-12-10")).json()).toMatchObject({ status: "cancelled", cancelled_on: "2026-12-10" });
    expect(codeOf(await cancel("2026-12-11"))).toBe("invalid_transition");
    expect(codeOf(await call(ops, "PATCH", `/policies/${policyId}`, { motor: { seat_count: 4 } }))).toBe("invalid_transition");
    expect(published).toEqual([{ name: "PolicyCancelled", policyId, cancelledOn: "2026-12-10" }]);
  });

  it("records an endorsement with its date and reason", async () => {
    const { id } = await partner();
    const { policy_id: policyId } = await book(ops, policy(id));
    const answer = await call(ops, "POST", `/policies/${policyId}/endorse`, { effective_on: "2027-01-01", reason: "CNG kit", changes: { motor: { fuel_type: "cng_lpg" } } });
    expect(answer.json()).toMatchObject({ motor: { fuel_type: "cng_lpg" } });
    const { rows } = await system<{ rows: { line: string }[] }>((trx) => sql`select a::text as line from platform.audit_log a where entity_id = ${policyId} and action_name = 'policy_endorsed'`.execute(trx));
    expect(rows[0]?.line).toMatch(/2027-01-01.*CNG kit|CNG kit.*2027-01-01/);
  });
});

describe("finding policies", () => {
  it("filters by dates, class and words, page by page", async () => {
    const { id } = await partner();
    const holder = { full_name: "Zubin Mehta", mobile_number: mobile() };
    const [first, second] = [await book(ops, policy(id, { policyholder: holder })), await book(ops, policy(id, { issued_on: "2026-10-05" }))];
    const ids = async (query: string) => (await call(finance, "GET", `/policies?filter[partner]=${id}&${query}`)).json<{ data: { policy_id: string }[] }>().data.map((row) => row.policy_id);
    expect(await ids("")).toEqual([second.policy_id, first.policy_id]);
    expect(await ids("page[size]=1")).toEqual([second.policy_id]);
    expect(await ids("filter[report_to]=2026-10-31")).toEqual([second.policy_id]);
    expect(await ids("filter[q]=zubin")).toEqual([first.policy_id]);
    expect(await ids(`filter[q]=${encodeURIComponent(second.insurer_policy_number.slice(0, 12).toLowerCase())}`)).toEqual([second.policy_id]);
    expect(await ids("filter[vehicle_class]=pcv-bus")).toEqual([]);
    expect((await call(finance, "GET", "/policies?filter[q]=a%00b")).statusCode).toBe(422);
  });
});

const ctx = { withTransaction: system, logger: { info: () => undefined } } as unknown as JobContext;

describe("importing a file", () => {
  const HEADER = "Partner Code,Insurer,Policy No,Net Premium,Start Date,End Date,Name,Mobile,Vehicle Class,Plan,Fuel,Vehicle Number,Make,Model,Seats,CC,OD,TP";
  const codeOfPartner = async (id: string) => (await system<{ rows: { partner_code: string }[] }>((trx) => sql`select partner_code from partners.partners where partner_id = ${id}`.execute(trx))).rows[0]?.partner_code ?? "";
  const insurerName = async () => (await system<{ rows: { insurer_name: string }[] }>((trx) => sql`select insurer_name from catalog.insurers where insurer_id = ${insurer}`.execute(trx))).rows[0]?.insurer_name ?? "";
  const send = (as: string, content: string, dry = false) => call(as, "POST", `/policies/import?dry_run=${String(dry)}`, `--x\r\ncontent-disposition: form-data; name="file"; filename="a.csv"\r\ncontent-type: text/csv\r\n\r\n${content}\r\n--x--\r\n`, { "content-type": "multipart/form-data; boundary=x" });
  async function run(content: string, dry = false): Promise<ImportResult> {
    const answer = await send(ops, content, dry);
    expect(answer.statusCode, answer.body).toBe(202);
    const { job_id: id } = answer.json<{ job_id: string }>();
    expect((await call(ops, "GET", `/import-jobs/${id}`)).json()).toEqual({ state: "pending" });
    const job = queued.find((item) => item.queue === "policies.import" && (item.payload as { importId: string }).importId === id);
    expect(Object.keys(job?.payload ?? {}).sort()).toEqual(["dryRun", "importId", "requestedBy"]);
    await imports.queue.handler(job?.payload as never, ctx);
    finished.add(id);
    return (await call(ops, "GET", `/import-jobs/${id}`)).json<{ result: ImportResult }>().result;
  }
  const booked = async (id: string) => (await call(ops, "GET", `/policies?filter[partner]=${id}`)).json<{ data: { insurer_policy_number: string; policy_start_on: string; net_premium_amount: string }[] }>().data;

  it("books the good rows, names every fault of the bad ones, and books nothing twice", async () => {
    const [{ id }, suspended, other] = [await partner(), await partner("suspended"), await partner()];
    const [code, held, name] = [await codeOfPartner(id), await codeOfPartner(suspended.id), await insurerName()];
    const [first, second, taken] = [number(), number(), number()];
    await book(ops, policy(other.id, { insurer_policy_number: taken }));
    published.length = 0;
    const row = (values: Record<string, string> = {}) => Object.values({ code, insurer: `"${name}"`, no: first, net: '"10,000.75"', start: "01-12-2026", end: "30/11/2027", holder: "Asha Rao", mobile: mobile(), cls: "car", plan: "COMP", fuel: "Petrol", reg: "OD 02 AB 1234", make: "Maruti", model: "Swift", seats: "5", cc: "1197", od: "7000.5", tp: "3000.25", ...values }).join(",");
    const file = [HEADER, row(), row({ no: second, plan: "SATP", od: "", tp: "3000", net: "3000" }), row(), row({ no: number(), cls: "spaceship", fuel: "water", mobile: "123" }), row({ no: number(), net: "1.00" }), row({ code: "999999", no: number() }), row({ insurer: "Nobody", no: number() }),
      row({ code: held, no: number() }), row({ no: taken })].join("\n");
    const preview = await run(file, true);
    expect(preview).toMatchObject({ dry_run: true, total_count: 9, booked_count: 2, failed_count: 7 });
    expect(await booked(id)).toEqual([]);
    const result = await run(file);
    expect(result).toEqual({ ...preview, dry_run: false });
    expect(result.errors.map((error) => [error.row, error.field, error.message])).toEqual([
      [4, "insurer_policy_number", "Appears twice in this file"], [5, "vehicle_class_code", 'Unknown value "spaceship"'], [5, "fuel_type", 'Unknown value "water"'], [5, "mobile_number", "Expected a 10-digit mobile"],
      [6, "net_premium_amount", "Must be own damage plus third party"], [7, "partner_code", 'Unknown partner "999999"'], [8, "insurer", 'Unknown insurer "Nobody"'], [9, "row", "The partner is not active"], [10, "insurer_policy_number", "Already booked by another partner"]]);
    expect((await booked(id)).map((item) => [item.insurer_policy_number, item.policy_start_on, item.net_premium_amount])).toEqual([[second, "2026-12-01", "3000.00"], [first, "2026-12-01", "10000.75"]]);
    expect(await run(file)).toMatchObject({ booked_count: 0, already_present_count: 2, failed_count: 7 });
    expect(await booked(id)).toHaveLength(2);
  });

  it("goes on after a value the database refuses, and after a lost connection counts what it had already booked", async () => {
    const { id } = await partner();
    const [code, name, first, second] = [await codeOfPartner(id), await insurerName(), number(), number()];
    const row = (no: string, make = "Maruti") => [code, `"${name}"`, no, "10000.75", "2026-12-01", "2027-11-30", "Asha Rao", mobile(), "car", "COMP", "Petrol", "OD02AB1234", make, "Swift", "5", "1197", "7000.50", "3000.25"].join(",");
    const answer = await send(ops, [HEADER, row(first), row(number(), "Mar\0uti"), row(second)].join("\n"));
    const importId = answer.json<{ job_id: string }>().job_id;
    const job = queued.find((item) => item.queue === "policies.import" && (item.payload as { importId: string }).importId === importId)?.payload as never;
    let calls = 0;
    const lost = { ...ctx, withTransaction: (fn: never) => ((calls += 1) > 2 ? Promise.reject(new Error("connection lost")) : ctx.withTransaction(fn)) } as unknown as JobContext;
    await expect(imports.queue.handler(job, lost)).rejects.toThrow("connection lost");
    expect(await booked(id)).toHaveLength(1);
    await imports.queue.handler(job, ctx);
    finished.add(importId);
    const { result } = (await call(ops, "GET", `/import-jobs/${importId}`)).json<{ result: ImportResult }>();
    expect(result).toMatchObject({ booked_count: 2, already_present_count: 0, failed_count: 1, errors: [{ row: 3, field: "row" }] });
  });

  it("refuses a file it cannot read whole, and anyone but operations", async () => {
    for (const bad of ["", "just text", "Partner Code,Insurer\n1,2", `${HEADER},Lucky Number\n${",".repeat(18)}7`, `${HEADER}\n${",".repeat(17)}`]) expect([bad.slice(0, 30), (await send(ops, bad)).statusCode]).toEqual([bad.slice(0, 30), 422]);
    expect((await send(finance, HEADER)).statusCode).toBe(403);
    const cut = `--x\r\ncontent-disposition: form-data; name="file"; filename="a.csv"\r\ncontent-type: text/csv\r\n\r\n${HEADER}`;
    for (const [type, body] of [["multipart/form-data; boundary=x", cut], ["multipart/form-data", `${cut}\r\n--x--\r\n`]] as const) {
      const answer = await call(ops, "POST", "/policies/import?dry_run=true", body, { "content-type": type });
      expect([type, answer.statusCode, codeOf(answer)]).toEqual([type, 400, "bad_request"]);
    }
    expect((await call(ops, "GET", `/import-jobs/not-an-id`)).statusCode).toBe(404);
    expect((await call(ops, "GET", "/policies/import")).body).toMatch(/^\uFEFF?partner code,insurer,policy number/);
  });
});

describe("renewal reminders", () => {
  it("reminds the partner on the chosen days, or up to three days late, once, never of a cancelled policy, and not while switched off", async () => {
    const { id, userId } = await partner();
    const day = (days: number) => new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
    const ending = async (days: number) => (await book(ops, policy(id, { policy_start_on: "2026-01-01", policy_end_on: day(days) }))).insurer_policy_number;
    // Reminder days are 30 and 7 before the end: 27 is three days after the first, 5 two after the second; 26 is a day too late, 31 not yet.
    const [due, late, , , missed, cancelled] = [await ending(30), await ending(27), await ending(26), await ending(31), await ending(5), await ending(7)];
    await sqlAs(`update policies.policies set status = 'cancelled', cancelled_on = '2026-06-01' where insurer_policy_number = '${cancelled}'`);
    const mine = () => reminded.filter((message) => message.userId === userId).map((message) => message.vars);
    remind = false;
    await renewals.handler({}, ctx);
    expect(mine()).toEqual([]);
    remind = true;
    await renewals.handler({}, ctx);
    expect(mine()).toHaveLength(3);
    expect(mine()).toEqual(expect.arrayContaining([{ policy_reference: due, due_on: day(30) }, { policy_reference: late, due_on: day(27) }, { policy_reference: missed, due_on: day(5) }]));
    await renewals.handler({}, ctx);
    expect(mine()).toHaveLength(3);
  });
});

describe("the renewal list", () => {
  interface Renewal { policy_id: string; state: string; days_left: number; lost_reason: string | null; renewed_by_policy_number: string | null; partner_code: string }
  const day = (days: number) => new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
  // Three letters and four digits, about 158 million plates: the dev database keeps the rows of earlier runs, and a plate
  // drawn twice would read as a renewal by vehicle. Never the two-letter fixture plate of `motor()`.
  const letter = () => String.fromCharCode(65 + randomInt(26));
  const plate = () => `OD02${letter()}${letter()}${letter()}${String(randomInt(1000, 10_000))}`;
  const ending = (partnerId: string, days: number, registration = plate(), extra: object = {}) =>
    book(ops, policy(partnerId, { policy_start_on: day(days - 364), policy_end_on: day(days), motor: motor({ vehicle_registration_number: registration }), ...extra }));
  const list = async (as: string, query = "") => (await call(as, "GET", `/renewals?page[size]=100${query}`)).json<{ data: Renewal[]; meta: { next: string | null } }>();
  const one = async (id: string, as = ops) => (await call(as, "GET", `/renewals/${id}`)).json<Renewal>();
  const act = (as: string, id: string, action: string, body: object = {}) => call(as, "POST", `/renewals/${id}/${action}`, body);

  it("holds what ended in the last month and what ends in two, soonest first, to its own partner only", async () => {
    const [mine, other] = [await partner(), await partner()];
    const [later, past] = [await ending(mine.id, 60), await ending(mine.id, -30)];
    const soon = await ending(mine.id, 10);
    for (const outside of [-31, 61]) await ending(mine.id, outside);
    await ending(other.id, 5);
    expect((await list(mine.userId)).data.map((row) => [row.policy_id, row.days_left, row.state])).toEqual([[past.policy_id, -30, "due"], [soon.policy_id, 10, "due"], [later.policy_id, 60, "due"]]);
    expect((await list(finance, `&filter[partner]=${mine.id}`)).data).toHaveLength(3);
    expect((await list(finance, `&filter[partner]=${mine.id}&filter[from]=${day(0)}&filter[to]=${day(90)}`)).data).toHaveLength(3);
    expect((await call(other.userId, "GET", `/renewals/${soon.policy_id}`)).statusCode).toBe(404);
    expect((await act(other.userId, soon.policy_id, "lost", { reason: "price" })).statusCode).toBe(404);
    expect([(await call(agent, "GET", "/renewals")).statusCode, (await act(finance, soon.policy_id, "lost", { reason: "price" })).statusCode]).toEqual([403, 403]);
    const first = (await call(mine.userId, "GET", "/renewals?page[size]=2")).json<{ data: Renewal[]; meta: { next: string } }>();
    const second = (await call(mine.userId, "GET", `/renewals?page[size]=2&page[after]=${first.meta.next}`)).json<{ data: Renewal[] }>();
    expect([...first.data, ...second.data].map((row) => row.policy_id)).toEqual([past.policy_id, soon.policy_id, later.policy_id]);
  });

  it("takes a reason when the customer does not renew, and can be opened again", async () => {
    const { id, userId } = await partner();
    const { policy_id: ends } = await ending(id, 20);
    expect(errorsOf(await act(userId, ends, "lost", { reason: "other" }))).toEqual(["note"]);
    expect((await act(userId, ends, "lost", { reason: "because" })).statusCode).toBe(422);
    expect((await act(userId, ends, "lost", { reason: "vehicle_sold" })).json()).toMatchObject({ state: "lost", lost_reason: "vehicle_sold" });
    expect((await list(userId, "&filter[state]=open")).data).toEqual([]);
    expect((await call(userId, "GET", "/renewals/totals")).json()).toEqual({ due: 0, quoted: 0, renewed: 0, lost: 1, lost_reasons: { vehicle_sold: 1 } });
    expect((await act(userId, ends, "reopen")).json()).toMatchObject({ state: "due", lost_reason: null });
  });

  it("is renewed by the policy booked for it, once; a cancelled renewal opens it again", async () => {
    const [{ id, userId }, other] = [await partner(), await partner()];
    const old = await ending(id, 15);
    await act(userId, old.policy_id, "lost", { reason: "price" });
    const renewal = (extra: object = {}) => policy(id, { policy_start_on: day(16), policy_end_on: day(380), renewal_of_policy_id: old.policy_id, motor: motor({ vehicle_registration_number: plate() }), ...extra });
    for (const wrong of [renewal({ policy_start_on: day(-349) }), renewal({ partner_id: other.id }), renewal({ renewal_of_policy_id: randomUUID() })]) expect(errorsOf(await call(ops, "POST", "/policies", wrong))).toEqual(["renewal_of_policy_id"]);
    const made = await book(ops, renewal());
    expect(await one(old.policy_id)).toMatchObject({ state: "renewed", renewed_by_policy_number: made.insurer_policy_number });
    expect(codeOf(await call(ops, "POST", "/policies", renewal()))).toBe("already_renewed");
    expect(codeOf(await act(userId, old.policy_id, "lost", { reason: "price" }))).toBe("already_renewed");
    await call(ops, "POST", `/policies/${made.policy_id}/cancel`, { cancelled_on: day(20), reason: "Not paid" });
    expect((await one(old.policy_id)).state).toBe("lost");
    expect((await call(ops, "POST", "/policies", renewal())).statusCode).toBe(201);
  });

  it("knows a renewal that came without a link by its vehicle, and reminds of neither renewed nor lost policies", async () => {
    const { id, userId } = await partner();
    const registration = plate();
    const [renewed, lost, open, another] = [await ending(id, 30, registration), await ending(id, 30), await ending(id, 30), await ending(id, 30)];
    await ending(id, 394, registration);
    await act(ops, lost.policy_id, "lost", { reason: "not_reachable" });
    expect([(await one(renewed.policy_id)).state, (await one(lost.policy_id)).state, (await one(open.policy_id)).state]).toEqual(["renewed", "lost", "due"]);
    remind = true;
    await renewals.handler({}, ctx);
    const told = reminded.filter((message) => message.userId === userId).map((message) => message.vars?.["policy_reference"]).sort();
    expect(told).toEqual([open.insurer_policy_number, another.insurer_policy_number].sort());
  });

  it("notes the quote made for it, which has to be one the caller may use", async () => {
    const { id, userId } = await partner();
    const { policy_id: ends } = await ending(id, 12);
    const quote = async (owner: string) => (await system<{ rows: { quote_id: string }[] }>((trx) => sql`
      insert into quotes.quotes (owner_user_id, client_request_id, source_workspace_id, source_workspace_card_id, vehicle_class_code, cover_type, pricing_on, rate_card_id, rate_card_checksum, guideline_id, guideline_checksum,
        engine_version, rounding_policy, calculation_inputs, premium_lines, total_own_damage_amount, total_third_party_amount, net_premium_amount, gst_total_amount, final_premium_amount)
      select ${owner}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, 'private-car', 'comprehensive', ${day(0)}::date, r.rate_card_id, r.checksum, g.guideline_id, g.checksum, 'test', 'LINE_HALF_UP',
        ${'{"vehicle_class":"private-car","policy_variant":"comprehensive"}'}::jsonb, ${'[{"code":"od","amount":"100.00","tax_group":"STD"}]'}::jsonb, 100, 0, 100, 18, 118
      from tariff.cards r, tariff.guideline_cards g where r.status = 'published' and g.status = 'published' and r.valid_during @> ${day(0)}::date and g.valid_during @> ${day(0)}::date limit 1 returning quote_id`.execute(trx))).rows[0]?.quote_id ?? "";
    const [mine, foreign] = [await quote(userId), await quote(agent)];
    expect(errorsOf(await act(userId, ends, "quote", { quote_id: foreign }))).toEqual(["quote_id"]);
    await act(userId, ends, "lost", { reason: "price" });
    expect((await act(userId, ends, "quote", { quote_id: mine })).json()).toMatchObject({ state: "quoted", quote_id: mine, lost_reason: null });
  });
});

describe("IAM-10 ports of PRT-01 and POL-01", () => {
  it("anonymising a partner user erases nothing of the partner or its book and reports both as retained", async () => {
    const mine = await partner();
    const made = await book(ops, policy(mine.id));
    const as = principals.get(mine.userId) as Principal;
    const retained = await db.withTransaction(toActor(as), async (trx) => [
      ...(await partnerAnonymiser(partners).anonymise(trx, mine.userId)).retained,
      ...(await policyholderAnonymiser(partners).anonymise(trx, mine.userId)).retained,
    ]);
    expect(retained).toEqual([PARTNER_RETAINED, POLICYHOLDERS_RETAINED]);
    const holder = await system<{ full_name: string; anonymised_at: string | null }>((trx) =>
      trx.selectFrom("policies.policyholders").select(["full_name", "anonymised_at"]).where("policyholder_id", "=", made.policyholder.policyholder_id).executeTakeFirstOrThrow());
    expect(holder).toEqual({ full_name: "Asha Rao", anonymised_at: null });
  });

  it("reports nothing for a user who is no partner", async () => {
    const someone = await person(["agent"]);
    const as = principals.get(someone) as Principal;
    const retained = await db.withTransaction(toActor(as), async (trx) => [
      ...(await partnerAnonymiser(partners).anonymise(trx, someone)).retained,
      ...(await policyholderAnonymiser(partners).anonymise(trx, someone)).retained,
    ]);
    expect(retained).toEqual([]);
    expect(await partnerExporter(db, partners).export(someone)).toEqual({});
    expect(await policyholderExporter(db, partners).export(someone)).toEqual({ policyholders: [] });
  });

  it("exports the partner profile and the policyholders of the partner's own book only", async () => {
    const [mine, other] = [await partner(), await partner()];
    const made = await book(ops, policy(mine.id));
    const foreign = await book(ops, policy(other.id, { policyholder: { full_name: "Bina Das", mobile_number: mobile() } }));
    expect(await partnerExporter(db, partners).export(mine.userId)).toMatchObject({ partner_id: mine.id, partner_type: "dealer", status: "active" });
    const exported = await policyholderExporter(db, partners).export(mine.userId);
    expect(exported).toEqual({ policyholders: [expect.objectContaining({ policyholder_id: made.policyholder.policyholder_id, full_name: "Asha Rao", is_anonymised: false })] });
    expect(JSON.stringify(exported)).not.toContain(foreign.policyholder.policyholder_id);
  });
});
