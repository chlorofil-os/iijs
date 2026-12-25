/**
 * COM-01, COM-02, COM-04 to COM-06, RPT-01 and PRT-03 against the migrated and seeded dev database (specs/18 tests). The rates and rules are
 * made up for the test under a section of its own; GST rates are added only if the database has none. The ledger is append-only,
 * so every partner here is new. The modules are switched on and left on: the suites share them.
 */
import { randomInt, randomUUID } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../iam/users/index.js";
import type { Kyc } from "../partners/kyc/index.js";
import { createPartners } from "../partners/partners/index.js";
import { gstinIsSound, taxProfileRoutes } from "../partners/tax-profiles/index.js";
import { createAccessGuard } from "../platform/authz/index.js";
import type { Principal, RoleName } from "../platform/authz/index.js";
import { loadConfig } from "../platform/config/index.js";
import { createCrypto } from "../platform/crypto/index.js";
import { createDocuments } from "../platform/documents/index.js";
import { createPdf } from "../platform/pdf/index.js";
import { createStorage } from "../platform/storage/index.js";
import type { Storage } from "../platform/storage/index.js";
import { REPORTS, reportRoutes } from "./reports/index.js";
import { createDb } from "../platform/db/index.js";
import type { Database } from "../platform/db/index.js";
import type { Events } from "../platform/events/index.js";
import { createApp } from "../platform/http/index.js";
import type { App } from "../platform/http/index.js";
import type { JobContext, Jobs, QueueDef } from "../platform/jobs/index.js";
import { createSettings } from "../platform/settings/index.js";
import { bookingSchema, createBooking } from "../policies/booking/index.js";
import type { Booking } from "../policies/booking/index.js";
import { createEntries, entryRoutes, subscribeCommission } from "../commission/entries/index.js";
import type { Entries, Entry } from "../commission/entries/index.js";
import { BATCH_MOVES, createPayouts, payoutRoutes } from "../commission/payouts/index.js";
import type { BatchStatus, Payouts } from "../commission/payouts/index.js";
import { createStatements } from "../commission/statements/index.js";
import type { Statements } from "../commission/statements/index.js";
import { createRules, ruleRoutes } from "../commission/rules/index.js";
import { sectionExists, taxRateRoutes } from "../commission/tax-rates/index.js";

const TODAY = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const SECTION = `TEST ${randomUUID().slice(0, 8)}`;
const COMPANY = { stateCode: "21", isReverseCharge: false };
const RULES = { selfBooking: true, cutAndPay: false, quoteConversion: false, quoteValidityDays: 15 };
const principals = new Map<string, Principal>();
const handlers = new Map<string, (event: object, id: string, ctx: JobContext) => Promise<void>>();
const users = createUsers();
let db: Database;
let app: App;
let booking: Booking;
let entries: Entries;
let sweep: QueueDef<Record<string, never>>;
const pages: string[] = [];
const queued: { queue: string; payload: object; startAfter?: Date }[] = [];
let statements: Statements;
let storage: Storage;
/** The legal name the statement PDF is printed with; a test sets it to null for a moment. */
let legalName: string | null = "Test Broking Ltd";
let bankVerified = true;
let licenceValid = true;
let insurer: string;
let ops: string;
let finance: string;
let checker: string;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}
const system = <T>(fn: Parameters<Database["withTransaction"]>[1]) => db.withTransaction({ kind: "system" }, fn) as Promise<T>;
const sqlAs = (text: string) => system<{ rows: Record<string, string>[] }>((trx) => sql.raw(text).execute(trx));
const ctx = { withTransaction: system, logger: { info: () => undefined, error: () => undefined } } as unknown as JobContext;
const call = (as: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.server.inject({ method, url: `/api/v1${url}`, headers: { host: "localhost:3000", "x-test-user": as }, ...(payload === undefined ? {} : { payload }) });
const codeOf = (answer: { json: () => unknown }) => (answer.json() as { code?: string }).code;

async function person(roles: RoleName[]): Promise<string> {
  const { userId } = await system<{ userId: string }>((trx) => users.createUser(trx, { fullName: "Test person", status: "active", roles, mobile: `9${String(randomInt(1e8, 1e9))}` }));
  principals.set(userId, { userId, roles } as unknown as Principal);
  return userId;
}
const profile = (extra: object = {}) => ({ valid_from: "2020-04-01", tax_category: "individual", pan_status: "valid", tds_section: SECTION, state_code: "21", is_gst_registered: false, ...extra });
async function partner(tax: object | null = {}, authorised = true): Promise<{ id: string; userId: string }> {
  const userId = await person(["partner"]);
  const { rows } = await sqlAs(`insert into partners.partners (user_id, partner_type, status, is_solicitation_authorised) values ('${userId}', 'dealer', 'active', ${String(authorised)}) returning partner_id`);
  const id = rows[0]?.["partner_id"] ?? "";
  principals.set(userId, { userId, roles: ["partner"], partnerId: id } as unknown as Principal);
  if (tax !== null) {
    const answer = await call(finance, "PUT", `/partners/${id}/tax-profile`, profile(tax));
    expect(answer.statusCode, answer.body).toBe(200);
  }
  return { id, userId };
}
async function rule(terms: object): Promise<{ rule_id: string; rule_series_id: string }> {
  const made = await call(ops, "POST", "/commission-rules", { valid_from: "2020-01-01", line_of_business: "motor", commission_basis: "own_damage_third_party", own_damage_commission_percent: "10", third_party_commission_percent: "15", ...terms });
  expect(made.statusCode, made.body).toBe(201);
  const body = made.json<{ rule_id: string; rule_series_id: string }>();
  const approved = await call(finance, "POST", `/commission-rules/${body.rule_id}/approve`);
  expect(approved.statusCode, approved.body).toBe(200);
  return body;
}
async function book(partnerId: string, od = "1500.00", tp = "3200.00", extra: object = {}): Promise<string> {
  const total = (Number(od) + Number(tp)).toFixed(2);
  const input = bookingSchema.parse({ partner_id: partnerId, insurer_id: insurer, insurer_policy_number: `COM/${randomUUID()}`, line_of_business: "motor", net_premium_amount: total, policy_start_on: "2026-12-01", policy_end_on: "2027-11-30",
    policyholder: { full_name: "Asha Rao", mobile_number: `9${String(randomInt(1e8, 1e9))}` }, motor: { cover_type: "comprehensive", vehicle_class_code: "private-car", fuel_type: "petrol", vehicle_registration_number: "OD02AB1234",
      vehicle_make: "Maruti", vehicle_model: "Swift", seat_count: 5, engine_capacity_cc: 1000, own_damage_premium_amount: od, third_party_premium_amount: tp }, ...extra });
  const outcome = await db.withTransaction({ kind: "staff", userId: ops }, (trx) => booking.bookPolicy(trx, principals.get(ops) as Principal, input, RULES));
  return outcome.ok ? outcome.policyId : "";
}
const deliver = (name: string, policyId: string) => handlers.get(name)?.({ name, policyId }, randomUUID(), ctx) ?? Promise.reject(new Error(`no handler of ${name}`));
const ledger = (policyId: string) => system<Entry[]>(async (trx) => (await entries.listEntries(trx, { policy: policyId, limit: 50 })).reverse());
const net = async (partnerId: string) => (await sqlAs(`select sum(commission_amount)::text as c, sum(tds_amount)::text as t, sum(payable_amount)::text as p from commission.entries where partner_id = '${partnerId}'`)).rows[0];

beforeAll(async () => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "6",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp/calc-v2-commission-tests", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const jobs = { defineQueue: (def: unknown) => def, schedule: () => undefined, enqueue: async (_trx: unknown, queue: { name: string }, payload: object, opts?: { startAfter?: Date }) => {
    queued.push({ queue: queue.name, payload, ...(opts?.startAfter === undefined ? {} : { startAfter: opts.startAfter }) });
    return randomUUID();
  }, latestState: async () => "pending" } as unknown as Jobs;
  const events = { publish: async () => randomUUID(), subscribe: (name: string, _handler: string, fn: never) => void handlers.set(name, fn) } as unknown as Events;
  const partners = createPartners({ users, events, settings: createSettings(db), kycGates: async () => ({ pan: true, bank: true, authority_to_solicit: true }) });
  booking = createBooking({ partners, events });
  const rules = createRules({ partners, events, authorityHolds: async () => licenceValid });
  entries = createEntries({ booking, partners, rules, events });
  const kyc = {
    kycGates: async () => ({ pan: true, bank: bankVerified, authority_to_solicit: true }),
    getKycMasked: async () => ({ bank_account_masked: "********9012", ifsc_code: "SBIN0001234", account_holder_name: "Ravi Das" }),
  } as unknown as Kyc;
  storage = createStorage(config, createCrypto(config));
  const store = createDocuments({ db, jobs, storage, events });
  const payouts: Payouts = createPayouts({ entries, partners, kyc, users, booking, events, requestInvoice: (trx, batchId) => statements.requestInvoice(trx, batchId) });
  statements = createStatements({ db, jobs, documents: store, storage, entries, payouts, partners, users, booking, company: async () => ({ legalName, gstin: null }), pdf: createPdf({ config, jobs, documents: store, renderer: {
    render: async (html) => { pages.push(html); return Buffer.from("%PDF-1.4\n%%EOF\n"); }, close: async () => undefined } }) });
  const company = async () => COMPANY;
  sweep = subscribeCommission({ events, jobs, entries, booking, company });
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null), stepUp: () => async () => undefined },
  });
  app.register("/api/v1", [...taxRateRoutes(db), ...taxProfileRoutes({ db, partners, sectionExists }), ...ruleRoutes({ db, rules, booking, partners }), ...entryRoutes({ db, entries, company, describe: async () => () => ({ partner_code: "", insurer_policy_number: null }) }),
    ...payoutRoutes({ db, payouts, partners, company: async () => ({ ...COMPANY, legalName: "Test Broking Ltd", gstin: null, sacCode: "997161", invoicePrefix: "TST" }), worksheet: { columns: statements.worksheetColumns, rows: statements.worksheet } }), ...statements.routes, ...reportRoutes(db)]);
  await app.server.ready();
  for (const name of ["partners", "policies", "commissions", "payouts", "reporting"]) await sqlAs(`update platform.module_access set enabled = array_append(enabled, '${name}') where not '${name}' = any (enabled)`);
  insurer = (await sqlAs("select insurer_id from catalog.insurers where is_active and lines_of_business @> array['motor'] order by slug limit 1")).rows[0]?.["insurer_id"] ?? "";
  [ops, finance, checker] = [await person(["operations"]), await person(["finance"]), await person(["finance"])];
  for (const [pan_status, rate_percent] of [["valid", "2"], ["invalid", "20"]]) {
    const answer = await call(finance, "POST", "/tax-rates", { tax_kind: "tds", tax_section: SECTION, tax_category: "individual", pan_status, rate_percent, annual_threshold_amount: "1000.00", valid_from: "2020-04-01" });
    expect(answer.statusCode, answer.body).toBe(201);
  }
  for (const [gst_component, rate_percent] of [["cgst", "9"], ["sgst", "9"], ["igst", "18"]]) {
    await call(finance, "POST", "/tax-rates", { tax_kind: "commission_gst", gst_component, rate_percent, valid_from: "2020-04-01" });
  }
});
afterAll(async () => {
  await app.server.close();
  await db.close();
});

describe("COM-01 tax rates", () => {
  it("keeps one rate per key and date: a new one closes the old at its start, and an earlier one is refused", async () => {
    const section = `RATE ${randomUUID().slice(0, 8)}`;
    const add = (valid_from: string, rate_percent = "5") => call(finance, "POST", "/tax-rates", { tax_kind: "tds", tax_section: section, tax_category: "company", pan_status: "valid", rate_percent, annual_threshold_amount: null, valid_from });
    expect([(await add("2024-04-01")).statusCode, (await add("2025-04-01", "2.5")).statusCode]).toEqual([201, 201]);
    expect(codeOf(await add("2024-10-01"))).toBe("rate_overlap");
    const rows = (await call(finance, "GET", "/tax-rates")).json<{ data: { tax_section: string; valid_from: string; valid_to: string | null; rate_percent: string }[] }>().data.filter((row) => row.tax_section === section);
    expect(rows.map((row) => [row.rate_percent, row.valid_from, row.valid_to])).toEqual([["2.500", "2025-04-01", null], ["5.000", "2024-04-01", "2025-04-01"]]);
    expect(await system((trx) => sectionExists(trx, section, "2024-03-31"))).toBe(false);
    expect((await add("2026-04-01", "101")).statusCode).toBe(422);
    expect((await call(ops, "GET", "/tax-rates")).statusCode).toBe(403);
  });
});

describe("PRT-03 tax profile", () => {
  it("checks the GSTIN, its state and the certificate, and needs a section that has a rate", async () => {
    expect([gstinIsSound("27AAPFU0939F1ZV"), gstinIsSound("27AAPFU0939F1ZW")]).toEqual([true, false]);
    const { id } = await partner(null);
    const put = (extra: object, as = finance) => call(as, "PUT", `/partners/${id}/tax-profile`, profile(extra));
    const lower = { certificate_number: "C1", rate_percent: "1", valid_from: "2026-04-01", valid_to: "2027-03-31", limit_amount: "100.00" };
    for (const bad of [{ is_gst_registered: true }, { gstin: "27AAPFU0939F1ZV" }, { is_gst_registered: true, gstin: "27AAPFU0939F1ZW", state_code: "27" }, { is_gst_registered: true, gstin: "27AAPFU0939F1ZV" },
      { lower_deduction: { ...lower, valid_to: "2027-04-01" } }, { lower_deduction: { ...lower, rate_percent: "100.999" } }, { tds_section: "NO SUCH" }]) expect([bad, (await put(bad)).statusCode]).toEqual([bad, 422]);
    expect((await put({}, ops)).statusCode).toBe(403);
    expect((await put({ is_gst_registered: true, gstin: "27AAPFU0939F1ZV", state_code: "27", lower_deduction: lower })).statusCode).toBe(200);
    expect(codeOf(await put({}))).toBe("profile_overlap");
    expect((await put({ valid_from: "2026-01-01" })).statusCode).toBe(200);
    const { data } = (await call(finance, "GET", `/partners/${id}/tax-profile`)).json<{ data: { valid_from: string; valid_to: string | null }[] }>();
    expect(data.map((row) => [row.valid_from, row.valid_to])).toEqual([["2026-01-01", null], ["2020-04-01", "2026-01-01"]]);
  });
});

describe("COM-02 rules", () => {
  const resolved = async (policyId: string) => (await call(ops, "POST", "/commission-rules/resolve", { policy_id: policyId })).json<{ resolution: { kind: string; reason?: string; rule?: { rule_id: string } } }>().resolution;

  it("picks the most specific approved rule in force, and stops on two that fit equally", async () => {
    const { id } = await partner();
    const policyId = await book(id);
    const broad = await rule({ partner_id: id });
    expect((await resolved(policyId)).rule?.rule_id).toBe(broad.rule_id);
    const fuel = await rule({ partner_id: id, fuel_type: "petrol", engine_capacity_cc_range: [0, 1001] });
    await rule({ partner_id: id, fuel_type: "petrol", engine_capacity_cc_range: [0, 1000], cover_type: "comprehensive" });
    await rule({ partner_id: id, fuel_type: "diesel", cover_type: "comprehensive", insurer_id: insurer });
    await rule({ partner_id: id, valid_from: "2026-12-02", insurer_id: insurer, fuel_type: "petrol", cover_type: "comprehensive" });
    expect((await resolved(policyId)).rule?.rule_id).toBe(fuel.rule_id);
    await rule({ partner_id: id, vehicle_make: "MARUTI", seat_count_range: [5, null] });
    expect((await resolved(policyId)).kind).toBe("tie");
    await expect(deliver("PolicyBooked", policyId)).rejects.toMatchObject({ code: "rule_tie" });
    expect(await ledger(policyId)).toEqual([]);
    const winner = await rule({ partner_id: id, vehicle_make: "MARUTI", seat_count_range: [5, null], priority: 1 });
    expect((await resolved(policyId)).rule?.rule_id).toBe(winner.rule_id);
  });

  it("counts only once another person approved it, and versions a series without overlap", async () => {
    const { id } = await partner();
    const policyId = await book(id);
    const body = { valid_from: "2020-01-01", partner_id: id, line_of_business: "motor", commission_basis: "net_premium", net_premium_commission_percent: "12.5" };
    const made = (await call(finance, "POST", "/commission-rules", body)).json<{ rule_id: string; rule_series_id: string; net_premium_commission_percent: string }>();
    expect(made.net_premium_commission_percent).toBe("12.500");
    expect((await resolved(policyId)).rule?.rule_id).not.toBe(made.rule_id);
    expect(codeOf(await call(finance, "POST", `/commission-rules/${made.rule_id}/approve`))).toBe("maker_checker_violation");
    expect((await call(ops, "POST", `/commission-rules/${made.rule_id}/approve`)).statusCode).toBe(403);
    expect((await call(checker, "POST", `/commission-rules/${made.rule_id}/approve`)).statusCode).toBe(200);
    expect((await resolved(policyId)).rule?.rule_id).toBe(made.rule_id);
    const propose = async (valid_from: string) => (await call(finance, "POST", "/commission-rules", { ...body, rule_series_id: made.rule_series_id, valid_from })).json<{ rule_id: string }>().rule_id;
    const [sooner, later] = [await propose("2026-06-01"), await propose("2027-01-01")];
    expect((await resolved(policyId)).rule?.rule_id).toBe(made.rule_id);
    expect((await call(checker, "POST", `/commission-rules/${later}/approve`)).statusCode).toBe(200);
    expect((await resolved(policyId)).rule?.rule_id).toBe(made.rule_id);
    expect(codeOf(await call(checker, "POST", `/commission-rules/${sooner}/approve`))).toBe("rule_overlap");
    expect((await resolved(policyId)).rule?.rule_id).toBe(made.rule_id);
  });

  it("refuses terms that do not belong together", async () => {
    for (const bad of [{ line_of_business: "health", commission_basis: "own_damage_third_party" }, { line_of_business: "health", commission_basis: "net_premium", fuel_type: "petrol" }, { commission_basis: "net_premium", own_damage_commission_percent: "5" },
      { net_premium_commission_percent: "5" }, { own_damage_commission_percent: "100.5" }, { flat_commission_amount: "-1.00" }, { partner_id: randomUUID(), partner_type: "dealer" }, { seat_count_range: [5, 5] }, { seat_count_range: [0, 3_000_000_000] }, { valid_from: "0000-01-01" }]) {
      expect([bad, (await call(ops, "POST", "/commission-rules", { valid_from: "2020-01-01", line_of_business: "motor", commission_basis: "own_damage_third_party", ...bad })).statusCode]).toEqual([bad, 422]);
    }
  });
});

describe("COM-04 ledger", () => {
  it("accrues once however often the booking is announced, with the worked figures", async () => {
    const { id, userId } = await partner();
    const { rule_id: ruleId } = await rule({ partner_id: id });
    const policyId = await book(id);
    await Promise.all([deliver("PolicyBooked", policyId), deliver("PolicyBooked", policyId)]);
    await deliver("PolicyEdited", policyId);
    const rows = await ledger(policyId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entry_kind: "accrual", rule_id: ruleId, commission_amount: "630.00", tds_amount: "0.00", tds_section: SECTION, payable_amount: "630.00", commission_period_on: "2026-12-01", financial_year: "2026-27" });
    expect((await call(userId, "GET", "/commission-entries")).json<{ data: { policy_id: string; settlement_state: string }[] }>().data).toMatchObject([{ policy_id: policyId, settlement_state: "unbatched" }]);
    expect((await call((await partner(null)).userId, "GET", "/commission-entries")).json()).toMatchObject({ data: [] });
    await expect(sqlAs(`update commission.entries set commission_amount = 1 where policy_id = '${policyId}'`)).rejects.toThrow();
    await expect(sqlAs(`delete from commission.entries where policy_id = '${policyId}'`)).rejects.toThrow();
  });

  it("catches up on TDS when the year passes the threshold, also when two postings race", async () => {
    const { id } = await partner();
    await rule({ partner_id: id });
    const [a, b, c] = [await book(id), await book(id), await book(id)];
    await Promise.all([deliver("PolicyBooked", a), deliver("PolicyBooked", b)]);
    const first = [...(await ledger(a)), ...(await ledger(b))].sort((x, y) => Number(x.tds_cumulative_before_amount) - Number(y.tds_cumulative_before_amount));
    expect(first.map((entry) => [entry.tds_cumulative_before_amount, entry.tds_amount])).toEqual([["0.00", "0.00"], ["630.00", "25.20"]]);
    await deliver("PolicyBooked", c);
    expect((await ledger(c))[0]).toMatchObject({ tds_cumulative_before_amount: "1260.00", tds_amount: "12.60", payable_amount: "617.40" });
  });

  it("splits GST by state for a registered partner, and takes the higher TDS for an invalid PAN", async () => {
    const { id } = await partner({ is_gst_registered: true, gstin: "27AAPFU0939F1ZV", state_code: "27", pan_status: "invalid" });
    await rule({ partner_id: id });
    const policyId = await book(id, "15000.00", "0.00");
    await deliver("PolicyBooked", policyId);
    const { rows } = await sqlAs("select rate_percent from commission.tax_rates where gst_component = 'igst' and valid_during @> current_date");
    const igst = (1500 * Number(rows[0]?.["rate_percent"])) / 100;
    expect((await ledger(policyId))[0]).toMatchObject({ commission_amount: "1500.00", cgst_amount: "0.00", igst_amount: igst.toFixed(2), tds_amount: "300.00", payable_amount: (1200 + igst).toFixed(2) });
  });

  it("reverses exactly and accrues anew on an edit, and only reverses on a cancellation", async () => {
    const { id } = await partner();
    await rule({ partner_id: id });
    const policyId = await book(id, "9000.00", "3200.00");
    await deliver("PolicyBooked", policyId);
    await db.withTransaction({ kind: "staff", userId: ops }, (trx) => booking.editPolicy(trx, policyId, { net_premium_amount: "4700.00", motor: { own_damage_premium_amount: "1500.00" } } as never, RULES));
    await deliver("PolicyEdited", policyId);
    await deliver("PolicyEdited", policyId);
    const rows = await ledger(policyId);
    expect(rows.map((entry) => [entry.entry_kind, entry.commission_amount, entry.tds_amount, entry.payable_amount])).toEqual([
      ["accrual", "1380.00", "27.60", "1352.40"], ["reversal", "-1380.00", "-27.60", "-1352.40"], ["accrual", "630.00", "0.00", "630.00"]]);
    expect(rows[1]?.reversed_entry_id).toBe(rows[0]?.entry_id);
    await db.withTransaction({ kind: "staff", userId: ops }, (trx) => booking.cancelPolicy(trx, policyId, "2026-12-10", "test"));
    await deliver("PolicyCancelled", policyId);
    await deliver("PolicyCancelled", policyId);
    await deliver("PolicyBooked", policyId);
    expect(await ledger(policyId)).toHaveLength(4);
    expect(await net(id)).toEqual({ c: "0.00", t: "0.00", p: "0.00" });
  });

  it("records a policy without a rule or an unauthorised partner once, and accrues when that changes", async () => {
    const { id } = await partner({}, false);
    await rule({ partner_id: id });
    const policyId = await book(id);
    await deliver("PolicyBooked", policyId);
    await deliver("PolicyBooked", policyId);
    expect((await ledger(policyId)).map((entry) => [entry.entry_kind, entry.commission_amount, entry.entry_reason])).toEqual([["no_rule", "0.00", "not_authorised"]]);
    await sqlAs(`update partners.partners set is_solicitation_authorised = true where partner_id = '${id}'`);
    const [entry] = await ledger(policyId);
    expect((await call(finance, "POST", `/commission-entries/${entry?.entry_id ?? ""}/recompute`)).json()).toEqual({ result: "accrued" });
    expect(await net(id)).toMatchObject({ c: "630.00" });
  });

  it("stops without a tax profile, and the nightly sweep posts it once there is one", async () => {
    const { id } = await partner(null);
    await rule({ partner_id: id });
    const policyId = await book(id);
    await expect(deliver("PolicyBooked", policyId)).rejects.toMatchObject({ code: "tax_profile_missing" });
    expect(await ledger(policyId)).toEqual([]);
    await call(finance, "PUT", `/partners/${id}/tax-profile`, profile());
    await sweep.handler({}, ctx);
    await sweep.handler({}, ctx);
    expect((await ledger(policyId)).map((entry) => entry.commission_amount)).toEqual(["630.00"]);
  }, 30_000);

  it("adjusts by hand with a reason: tax on an addition, none on a deduction", async () => {
    const { id } = await partner();
    const adjust = (amount: string, as = finance) => call(as, "POST", "/commission-entries/adjustments", { partner_id: id, amount, reason: "Correction" });
    expect((await adjust("2000.00")).json()).toMatchObject({ entry_kind: "adjustment", tds_amount: "40.00", payable_amount: "1960.00" });
    expect((await adjust("-500.00")).json()).toMatchObject({ tds_amount: "0.00", payable_amount: "-500.00" });
    expect([(await adjust("0.00")).statusCode, (await adjust("5.00", ops)).statusCode]).toEqual([422, 403]);
  });

  it("carries the year's TDS over when the entry that crossed the threshold is reversed", async () => {
    const { id } = await partner();
    await rule({ partner_id: id });
    const [a, b, c] = [await book(id, "9000.00", "0.00"), await book(id, "2000.00", "0.00"), await book(id, "5000.00", "0.00")];
    for (const policyId of [a, b, c]) await deliver("PolicyBooked", policyId);
    expect(await net(id)).toMatchObject({ c: "1600.00", t: "32.00" });
    const [crossing] = await ledger(b);
    expect(crossing?.tds_amount).toBe("22.00");
    await call(finance, "POST", `/commission-entries/${crossing?.entry_id ?? ""}/recompute`);
    expect(await net(id)).toMatchObject({ c: "1600.00", t: "32.00" });
    await db.withTransaction({ kind: "staff", userId: ops }, (trx) => booking.cancelPolicy(trx, b, "2026-12-10", "test"));
    await deliver("PolicyCancelled", b);
    await deliver("PolicyBooked", await book(id, "1000.00", "0.00"));
    expect(await net(id)).toMatchObject({ c: "1500.00", t: "30.00" });
  });

  it("asks for a valid licence when a commission is first earned, not when it is corrected", async () => {
    const { id } = await partner();
    await rule({ partner_id: id });
    const earned = await book(id);
    await deliver("PolicyBooked", earned);
    licenceValid = false;
    try {
      const late = await book(id);
      await deliver("PolicyBooked", late);
      expect((await ledger(late))[0]).toMatchObject({ entry_kind: "no_rule", entry_reason: "not_authorised" });
      await db.withTransaction({ kind: "staff", userId: ops }, (trx) => booking.editPolicy(trx, earned, { net_premium_amount: "5700.00", motor: { own_damage_premium_amount: "2500.00" } } as never, RULES));
      await deliver("PolicyEdited", earned);
      expect((await ledger(earned)).at(-1)).toMatchObject({ entry_kind: "accrual", commission_amount: "730.00" });
    } finally {
      licenceValid = true;
    }
  });

  it("repairs missed events at night, and re-prices nothing that did not change", async () => {
    const { id } = await partner();
    const [unmatched, cancelled, edited, settled] = [await book(id), await book(id), await book(id), await book(id)];
    await deliver("PolicyBooked", unmatched);
    const { rule_id: first } = await rule({ partner_id: id });
    for (const policyId of [cancelled, edited, settled]) await deliver("PolicyBooked", policyId);
    const staff = { kind: "staff", userId: ops } as const;
    await db.withTransaction(staff, (trx) => booking.cancelPolicy(trx, cancelled, "2026-12-10", "missed"));
    await db.withTransaction(staff, (trx) => booking.editPolicy(trx, edited, { net_premium_amount: "5700.00", motor: { own_damage_premium_amount: "2500.00" } } as never, RULES));
    await rule({ partner_id: id, own_damage_commission_percent: "20", priority: 5 });
    await sweep.handler({}, ctx);
    await sweep.handler({}, ctx);
    const amounts = async (policyId: string) => (await ledger(policyId)).map((entry) => entry.commission_amount);
    expect(await amounts(unmatched)).toEqual(["0.00", "780.00"]);
    expect(await amounts(cancelled)).toEqual(["630.00", "-630.00"]);
    expect(await amounts(edited)).toEqual(["630.00", "-630.00", "980.00"]);
    expect((await ledger(settled)).map((entry) => entry.rule_id)).toEqual([first]);
  }, 60_000);
});

const text = (answer: { rawPayload: Buffer }) => answer.rawPayload.toString("utf8");
const lines = (answer: { rawPayload: Buffer }) => text(answer).trim().split(/\r?\n/);

describe("COM-06 what leaves the ledger", () => {
  async function settled() {
    const made = await partner({ is_gst_registered: true, gstin: "21AAPFU0939F1Z7", state_code: "21" });
    await rule({ partner_id: made.id });
    const [paid, waiting] = [await book(made.id, "9000.00", "3200.00"), await book(made.id)];
    await deliver("PolicyBooked", paid);
    const batch = (await call(finance, "POST", "/payout-batches", { partner_id: made.id, period_from: "2026-12-01", period_to: "2026-12-31" })).json<{ batch_id: string }>().batch_id;
    expect((await call(checker, "POST", `/payout-batches/${batch}/approve`, {})).statusCode).toBe(200);
    const total = (await call(finance, "GET", `/payout-batches/${batch}`)).json<{ total_payable_amount: string }>().total_payable_amount;
    expect((await call(checker, "POST", `/payout-batches/${batch}/reference`, { reference: `UTR${String(randomInt(1e9, 1e10))}`, paid_on: TODAY })).statusCode).toBe(200);
    await deliver("PolicyBooked", waiting);
    return { ...made, batch, total };
  }

  it("draws the document from the frozen payout alone, once, and opens it to its partner only", async () => {
    const { id, userId, batch, total } = await settled();
    expect(queued).toContainEqual({ queue: "commission.invoice", payload: { batchId: batch } });
    expect((await call(userId, "GET", `/payout-batches/${batch}/invoice`)).statusCode).toBe(202);
    await sqlAs(`update iam.users set full_name = 'Changed Later' where user_id = '${userId}'`);
    await statements.queue.handler({ batchId: batch }, ctx);
    const page = pages.at(-1) ?? "";
    for (const part of ["Tax invoice", "Test person", "Test Broking Ltd", "TST/26-27/000001", "21AAPFU0939F1Z7", "CGST @ 9%", "SGST @ 9%", "Less TDS", "Rupees"]) expect(page).toContain(part);
    expect(page).toContain(`₹${total.replace(/^(\d+)(\d{3}\.)/, "$1,$2")}`);
    expect(page).not.toMatch(/Changed Later|123456789012/);
    const before = pages.length;
    await statements.queue.handler({ batchId: batch }, ctx);
    expect(pages.length).toBe(before);
    expect((await call(userId, "GET", `/payout-batches/${batch}/invoice`)).json<{ url: string }>().url).toContain("/storage/download?t=");
    const stranger = await partner();
    expect((await call(stranger.userId, "GET", `/payout-batches/${batch}/invoice`)).statusCode).toBe(404);
    expect(id).toBeTruthy();
  });

  it("adds a statement up from the ledger, with what is paid and what is still owed", async () => {
    const { id, userId, total } = await settled();
    const url = `/partners/${id}/statement?from=2026-12-01&to=2027-03-31`;
    const statement = (await call(userId, "GET", url)).json<{ totals: Record<string, string>; entries: { payable_amount: string }[]; payments: { paid_amount: string }[] }>();
    const { rows } = await sqlAs(`select sum(commission_amount)::text c, sum(tds_amount)::text t, sum(payable_amount)::text p, sum(payable_amount) filter (where payable_amount <> ${total})::text w from commission.entries where partner_id = '${id}'`);
    expect(statement.totals).toMatchObject({ commission_amount: rows[0]?.["c"], tds_amount: rows[0]?.["t"], payable_amount: rows[0]?.["p"], paid_amount: total, outstanding_amount: rows[0]?.["w"] });
    expect([statement.entries.length, statement.payments.length]).toEqual([2, 1]);
    const csv = await call(userId, "GET", `${url}&format=csv`);
    expect(csv.headers["content-disposition"]).toContain("Statement ");
    expect(lines(csv)).toHaveLength(3);
    expect((await call(userId, "GET", `${url}&format=xlsx`)).rawPayload.subarray(0, 2).toString()).toBe("PK");
    expect((await call((await partner()).userId, "GET", url)).statusCode).toBe(404);
    expect((await call(userId, "GET", `/partners/${id}/statement?from=2027-01-01&to=2026-12-01`)).statusCode).toBe(422);
  });

  it("has the worker print a statement as PDF for the request, with no name in the queue, and keeps no file", async () => {
    const { id, userId } = await settled();
    const url = `/partners/${id}/statement?from=2026-12-01&to=2027-03-31&format=pdf`;
    legalName = null;
    const unnamed = await call(userId, "GET", url);
    legalName = "Test Broking Ltd";
    expect([unnamed.statusCode, codeOf(unnamed), unnamed.headers["content-disposition"]]).toEqual([409, "conflict", undefined]);
    const printJob = () => queued.filter((one) => one.queue === "commission.statement").at(-1)?.payload as { partnerId: string; key: string } | undefined;
    expect(printJob()?.partnerId).not.toBe(id);
    const asked = call(userId, "GET", url);
    await expect.poll(() => printJob()?.partnerId, { timeout: 10_000 }).toBe(id);
    const job = printJob();
    expect(Object.keys(job ?? {}).sort()).toEqual(["from", "key", "partnerId", "to", "until"]);
    await statements.printQueue.handler(job as never, ctx);
    const printed = await asked;
    expect([printed.statusCode, printed.headers["content-type"]]).toEqual([200, "application/pdf"]);
    expect(printed.headers["content-disposition"]).toMatch(/^attachment; filename="Statement .+ 2026-12-01 2027-03-31\.pdf"$/);
    expect(printed.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    for (const part of ["Commission statement", "Test Broking Ltd", "Test person", "<td>Commission</td>", "Total paid", "Balance"]) expect(pages.at(-1)).toContain(part);
    await expect(storage.store.get(job?.key ?? "")).rejects.toMatchObject({ kind: "not_found" });
    expect((await call((await partner()).userId, "GET", url)).statusCode).toBe(404);
  });

  it("deletes a printed statement that no request took, a minute after the request stopped waiting", async () => {
    const { id } = await settled();
    const [key, until] = [storage.newKey("pdf"), Date.now() + 25_000];
    await statements.printQueue.handler({ partnerId: id, from: "2026-12-01", to: "2027-03-31", key, until }, ctx);
    expect((await buffer(await storage.store.get(key))).subarray(0, 5).toString()).toBe("%PDF-");
    const cleanup = queued.find((one) => one.queue === "commission.statement-cleanup" && (one.payload as { key?: string }).key === key);
    expect(cleanup).toEqual({ queue: "commission.statement-cleanup", payload: { key }, startAfter: new Date(until + 60_000) });
    await statements.printCleanup.handler({ key }, ctx);
    await expect(storage.store.get(key)).rejects.toMatchObject({ kind: "not_found" });
    await statements.printCleanup.handler({ key }, ctx);
    expect(statements.printCleanup.schema.safeParse({ key: storage.newKey("documents") }).success).toBe(false);
    const late = storage.newKey("pdf");
    await statements.printQueue.handler({ partnerId: id, from: "2026-12-01", to: "2027-03-31", key: late, until: Date.now() - 1 }, ctx);
    await expect(storage.store.get(late)).rejects.toMatchObject({ kind: "not_found" });
    expect(queued.some((one) => (one.payload as { key?: string }).key === late)).toBe(false);
  });

  it("gives finance a worksheet of a payout", async () => {
    const { batch, total } = await settled();
    const [header, row] = lines(await call(finance, "GET", `/payout-batches/${batch}/export?format=csv`));
    expect(header).toMatch(/^Sl\. no\.,Date,Registration number,Insured,Model,Plan/);
    expect(row).toContain("OD02AB1234,Asha Rao,Swift,COMP,9000.00,3200.00,12200.00");
    expect(row).toMatch(new RegExp(`${total}$`));
    expect((await call(ops, "GET", `/payout-batches/${batch}/export?format=csv`)).statusCode).toBe(403);
  });
});

describe("RPT-01 reports", () => {
  const span = "from=2026-12-01&to=2027-03-31";
  type Page = { columns: { key: string }[]; data: Record<string, string>[]; meta: { next: string | null } };

  it("answers every report with the columns it names, and every file", async () => {
    for (const [name, report] of Object.entries(REPORTS)) {
      const page = (await call(finance, "GET", `/reports/${name}?${span}&page[size]=5`)).json<Page>();
      expect([name, page.columns.map((column) => column.key)]).toEqual([name, report.columns.map((column) => column.key)]);
      for (const row of page.data) expect([name, Object.keys(row).sort()]).toEqual([name, report.columns.map((column) => column.key).sort()]);
      const file = await call(finance, "GET", `/reports/${name}?${span}&format=csv`);
      expect([name, file.statusCode, lines(file)[0]]).toEqual([name, 200, report.columns.map((column) => column.label).join(",")]);
    }
    expect((await call(finance, "GET", `/reports/nothing?${span}`)).statusCode).toBe(404);
    expect((await call(finance, "GET", `/reports/constructor?${span}`)).statusCode).toBe(404);
  });

  it("pages without losing or repeating a row", async () => {
    const seen: string[] = [];
    let after = "";
    for (let page = 0; page < 3; page += 1) {
      const answer = (await call(finance, "GET", `/reports/business-summary?${span}&page[size]=2${after}`)).json<Page>();
      seen.push(...answer.data.map((row) => JSON.stringify(row)));
      after = `&page[after]=${answer.meta.next ?? ""}`;
    }
    const whole = (await call(finance, "GET", `/reports/business-summary?${span}&page[size]=6`)).json<Page>();
    expect(seen).toEqual(whole.data.map((row) => JSON.stringify(row)));
  });

  it("keeps a partner to its own figures, and each role to its own reports", async () => {
    const mine = await partner();
    await rule({ partner_id: mine.id });
    await deliver("PolicyBooked", await book(mine.id));
    const rows = (await call(mine.userId, "GET", `/reports/business-summary?${span}`)).json<Page>().data;
    expect(rows.map((row) => [row["policy_count"], row["net_premium_amount"]])).toEqual([["1", "4700.00"]]);
    expect((await call(mine.userId, "GET", `/reports/commission-register?${span}`)).json<Page>().data).toHaveLength(1);
    for (const name of ["tds-register", "gst-register", "kyc-expiry", "duplicate-policies", "quote-funnel"]) expect([name, (await call(mine.userId, "GET", `/reports/${name}?${span}`)).statusCode]).toEqual([name, 403]);
    expect((await call(ops, "GET", `/reports/tds-register?${span}`)).statusCode).toBe(403);
    const board = (await call(mine.userId, "GET", `/dashboard/business?${span}`)).json<{ tiles: { key: string; value: string }[]; series: { points: { period: string; value: string }[] }[] }>();
    expect(board.tiles.map((tile) => [tile.key, tile.value])).toEqual([["premium", "4700.00"], ["booked", "1"], ["cancelled", "0"], ["due", "0"]]);
    expect(board.series[0]?.points).toEqual([{ period: "2026-12", value: "4700.00" }, { period: "2027-01", value: "0" }, { period: "2027-02", value: "0" }, { period: "2027-03", value: "0" }]);
    expect((await call(mine.userId, "GET", `/dashboard/finance?${span}`)).json<{ tiles: { key: string; value: string }[] }>().tiles.find((tile) => tile.key === "waiting")?.value).toBe("630.00");
  });

  it("answers each dashboard for staff and refuses a period of decades", async () => {
    for (const name of ["business", "quotes", "finance"]) expect([name, (await call(finance, "GET", `/dashboard/${name}?from=2026-12-01&to=2026-12-31`)).json<{ series: { points: unknown[] }[] }>().series[0]?.points.length]).toEqual([name, 31]);
    expect((await call(finance, "GET", "/dashboard/business?from=1990-01-01&to=2026-12-31")).statusCode).toBe(422);
  });

  it("exports the policy list as a file with names, by the filters of the list, a partner's own policies only, audited", async () => {
    const [mine, other] = [await partner(), await partner()];
    const word = Array.from({ length: 10 }, () => String.fromCharCode(97 + randomInt(26))).join("");
    const holder = `Holder ${word}`;
    const number = () => `EXP/${randomUUID().toUpperCase()}`;
    const [first, second, third] = [number(), number(), number()];
    await book(mine.id, "1500.00", "3200.00", { insurer_policy_number: first, policyholder: { full_name: holder, mobile_number: `9${String(randomInt(1e8, 1e9))}` } });
    await book(mine.id, "1500.00", "3200.00", { insurer_policy_number: second });
    await book(other.id, "1500.00", "3200.00", { insurer_policy_number: third });
    const code = (await sqlAs(`select partner_code from partners.partners where partner_id = '${mine.id}'`)).rows[0]?.["partner_code"];
    const numbers = (answer: { rawPayload: Buffer }) => lines(answer).slice(1).map((line) => line.split(",")[0]);

    const own = await call(mine.userId, "GET", "/policies/export?format=csv");
    expect([own.statusCode, own.headers["content-disposition"], own.headers["cache-control"]]).toEqual([200, 'attachment; filename="Policies.csv"', "private, no-store"]);
    expect(String(own.headers["content-type"])).toMatch(/^text\/csv/);
    expect(lines(own)[0]).toBe("Policy number,Status,Partner,Insurer,Customer,Line of business,Vehicle class,Cover,Registration number,Make,Model,Reporting date,Start,End,OD premium,TP premium,Net premium");
    expect(numbers(own).sort()).toEqual([first, second].sort());
    const row = lines(own).find((line) => line.startsWith(`${first},`)) ?? "";
    expect(row.startsWith(`${first},booked,${code ?? ""},`)).toBe(true);
    expect(row.endsWith(`,${holder},motor,private-car,comprehensive,OD02AB1234,Maruti,Swift,2026-12-01,2026-12-01,2027-11-30,1500.00,3200.00,4700.00`)).toBe(true);
    // A partner filter given by a partner narrows, never widens.
    expect(numbers(await call(mine.userId, "GET", `/policies/export?format=csv&filter[partner]=${other.id}`))).toEqual([]);

    // The rows of the list for the same filters, in its order.
    const asFinance = (filters: object) => db.withTransaction({ kind: "staff", userId: finance }, (trx) => booking.listPolicies(trx, { limit: 100, ...filters }));
    for (const filters of [{ partner: mine.id }, { partner: mine.id, q: word.slice(2, 8) }, { partner: mine.id, status: "cancelled" }, { partner: other.id, insurer, lob: "motor" }] as const) {
      const query = Object.entries(filters).map(([key, value]) => `filter[${key}]=${encodeURIComponent(value)}`).join("&");
      const file = await call(finance, "GET", `/policies/export?format=csv&${query}`);
      expect([query, file.statusCode, numbers(file)]).toEqual([query, 200, (await asFinance(filters)).map((policy) => policy.insurer_policy_number)]);
    }
    expect(numbers(await call(finance, "GET", `/policies/export?format=csv&filter[partner]=${other.id}`))).toEqual([third]);
    expect(numbers(await call(finance, "GET", `/policies/export?format=csv&filter[q]=${word.slice(2, 8)}`))).toEqual([first]);

    const workbook = await call(finance, "GET", `/policies/export?filter[partner]=${mine.id}`);
    expect([workbook.statusCode, workbook.headers["content-disposition"], workbook.rawPayload.subarray(0, 2).toString()]).toEqual([200, 'attachment; filename="Policies.xlsx"', "PK"]);
    const { rows } = await sqlAs(`select actor_user_id, metadata from platform.audit_log where action_name = 'report_exported' and entity_id = 'policies' order by audit_log_id desc limit 1`);
    expect(rows[0]).toEqual({ actor_user_id: finance, metadata: { format: "xlsx", filters: ["partner"], rows: 2 } });
    // The audit row names the filters, not what was searched for.
    expect((await sqlAs(`select count(*)::int as n from platform.audit_log where action_name = 'report_exported' and metadata::text like '%${word.slice(2, 8)}%'`)).rows[0]?.["n"]).toBe(0);

    expect((await call(finance, "GET", "/policies/export?format=pdf")).statusCode).toBe(422);
    expect((await call(finance, "GET", "/policies/export?filter[unknown]=1")).statusCode).toBe(422);
    expect((await call(await person(["tariff_admin"]), "GET", "/policies/export")).statusCode).toBe(403);
  });
});

describe("COM-05 payouts", () => {
  interface Payout { batch_id: string; status: BatchStatus; total_payable_amount: string; invoice_number: string | null; invoice?: { document_kind: string; payable_amount: string; bank: { account_masked: string }; lines: unknown[] }; items?: { entry_id: string }[] }
  const create = (partnerId: string, period_from = "2026-12-01", period_to = "2026-12-31", as = finance) => call(as, "POST", "/payout-batches", { partner_id: partnerId, period_from, period_to });
  const act = (id: string, action: string, body: object = {}, as = checker) => call(as, "POST", `/payout-batches/${id}/${action}`, body);
  const pay = (id: string, reference = `UTR${String(randomInt(1e9, 1e10))}`) => act(id, "reference", { reference, paid_on: TODAY });
  const read = async (id: string) => (await call(finance, "GET", `/payout-batches/${id}`)).json<Payout>();
  async function earning(tax: object = {}, amounts: [string, string][] = [["1500.00", "3200.00"]]) {
    const made = await partner(tax);
    await rule({ partner_id: made.id });
    const policies: string[] = [];
    for (const [od, tp] of amounts) {
      const policyId = await book(made.id, od, tp);
      await deliver("PolicyBooked", policyId);
      policies.push(policyId);
    }
    return { ...made, policies };
  }
  async function draft(partnerId: string): Promise<string> {
    const answer = await create(partnerId);
    expect(answer.statusCode, answer.body).toBe(201);
    return answer.json<Payout>().batch_id;
  }

  it("goes from draft to paid between two people, with the total and the document frozen", async () => {
    const { id, userId } = await earning({}, [["1500.00", "3200.00"], ["1500.00", "3200.00"]]);
    const batch = await draft(id);
    expect(await read(batch)).toMatchObject({ status: "draft", total_payable_amount: "1234.80" });
    expect(codeOf(await create(id))).toBe("conflict");
    expect(codeOf(await act(batch, "approve", {}, finance))).toBe("maker_checker_violation");
    expect((await act(batch, "approve", {}, ops)).statusCode).toBe(403);
    expect((await act(batch, "approve")).json()).toMatchObject({ status: "approved", total_payable_amount: "1234.80", invoice_number: "TST-26-27-000001" });
    const { invoice } = await read(batch);
    expect(invoice).toMatchObject({ document_kind: "commission_statement", payable_amount: "1234.80", bank: { account_masked: "********9012" } });
    expect(JSON.stringify(invoice)).not.toContain("123456789012");
    expect(JSON.stringify(await read(batch))).not.toContain("123456789012");
    await expect(sqlAs(`delete from commission.items where batch_id = '${batch}'`)).rejects.toThrow();
    for (const paid_on of ["2020-01-01", "2099-01-01"]) expect((await act(batch, "reference", { reference: "UTR0000001", paid_on })).statusCode).toBe(422);
    for (const reference of ["", "ab", "=SUM(A1)", "x".repeat(65)]) expect((await pay(batch, reference)).statusCode).toBe(422);
    expect((await act(batch, "reference", { reference: "bank/2026-12 0042", paid_on: TODAY }, ops)).statusCode).toBe(403);
    const done = (await pay(batch, " bank/2026-12 0042 ")).json<Record<string, unknown>>();
    expect(done).toMatchObject({ status: "paid", reference: "BANK/2026-12 0042", paid_on: TODAY });
    expect(Object.keys(done).filter((key) => /utr|mode|paid_amount|account/.test(key))).toEqual([]);
    expect((await call(userId, "GET", "/commission-entries")).json<{ data: { settlement_state: string }[] }>().data.map((row) => row.settlement_state)).toEqual(["paid", "paid"]);
    expect((await create(id)).json()).toMatchObject({ code: "nothing_payable" });
  });

  it("refuses every move outside the map", async () => {
    const { id } = await earning();
    const batch = await draft(id);
    const codes = async () => [codeOf(await pay(batch)), codeOf(await act(batch, "clear-reference", { reason: "x" })), codeOf(await act(batch, "cancel", { reason: "x" }))];
    expect(codeOf(await pay(batch))).toBe("invalid_transition");
    expect(codeOf(await act(batch, "clear-reference", { reason: "x" }))).toBe("invalid_transition");
    await act(batch, "approve");
    expect(codeOf(await act(batch, "approve"))).toBe("invalid_transition");
    expect(codeOf(await act(batch, "clear-reference", { reason: "x" }))).toBe("invalid_transition");
    await pay(batch);
    expect((await codes()).filter((code) => code !== undefined)).toEqual(["invalid_transition", "invalid_transition"]);
    expect(await read(batch)).toMatchObject({ status: "approved" });
    for (const old of ["pay", "fail", "retry", "reconcile", "reverse"]) expect((await act(batch, old, { reason: "x" })).statusCode).toBe(404);
  });

  it("pays only a verified bank account, and numbers tax invoices without a gap, also for payouts that were refused or raced", async () => {
    const { id } = await earning({ is_gst_registered: true, gstin: "27AAPFU0939F1ZV", state_code: "27" });
    bankVerified = false;
    try {
      const refused = await create(id);
      expect([refused.statusCode, codeOf(refused)]).toEqual([409, "bank_not_verified"]);
    } finally {
      bankVerified = true;
    }
    const batch = await draft(id);
    bankVerified = false;
    try {
      const refused = await act(batch, "approve");
      expect([refused.statusCode, codeOf(refused)]).toEqual([409, "bank_not_verified"]);
      expect(await read(batch)).toMatchObject({ status: "draft", invoice_number: null });
    } finally {
      bankVerified = true;
    }
    const answers = await Promise.all([act(batch, "approve"), act(batch, "approve")]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(await read(batch)).toMatchObject({ invoice_number: "TST/26-27/000001", invoice: { document_kind: "tax_invoice" } });
    await pay(batch);
    const policyId = await book(id);
    await deliver("PolicyBooked", policyId);
    const next = await draft(id);
    expect((await act(next, "approve")).json()).toMatchObject({ invoice_number: "TST/26-27/000002" });
  });

  it("counts the statements of an unregistered partner in a series of their own, apart from the tax invoices", async () => {
    const { id } = await earning();
    const first = await draft(id);
    expect((await act(first, "approve")).json()).toMatchObject({ invoice_number: "TST-26-27-000001" });
    expect((await read(first)).invoice).toMatchObject({ document_kind: "commission_statement" });
    await pay(first);
    const registered = await call(finance, "PUT", `/partners/${id}/tax-profile`, profile({ valid_from: TODAY, is_gst_registered: true, gstin: "27AAPFU0939F1ZV", state_code: "27" }));
    expect(registered.statusCode, registered.body).toBe(200);
    const policyId = await book(id);
    await deliver("PolicyBooked", policyId);
    const second = await draft(id);
    expect((await act(second, "approve")).json()).toMatchObject({ invoice_number: "TST/26-27/000001" });
    expect((await read(second)).invoice).toMatchObject({ document_kind: "tax_invoice" });
  });

  it("puts an entry in one payout only when two are made at once", async () => {
    const { id } = await earning();
    const answers = await Promise.all([create(id), create(id)]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([201, 409]);
  });

  it("opens a payout again when its reference is cleared: owed once, nothing taxed twice, and the change on record", async () => {
    const { id } = await earning({}, [["9000.00", "3200.00"]]);
    const batch = await draft(id);
    const approved = (await act(batch, "approve")).json<Payout>();
    await pay(batch, "WRONG-001");
    expect((await act(batch, "clear-reference")).statusCode).toBe(422);
    expect((await act(batch, "clear-reference", { reason: "Typed wrongly" }, ops)).statusCode).toBe(403);
    expect((await act(batch, "clear-reference", { reason: "Typed wrongly" })).json()).toMatchObject({ status: "approved", reference: null, paid_on: null, total_payable_amount: "1352.40", invoice_number: approved.invoice_number });
    const { rows } = await sqlAs(`select metadata from platform.audit_log where entity_id = '${batch}' and action_name = 'payout_approved' order by audit_log_id desc limit 1`);
    expect(rows[0]?.metadata).toMatchObject({ reason: "Typed wrongly", reference: "WRONG-001" });
    const statement = async () => (await call(finance, "GET", `/partners/${id}/statement?from=2026-12-01&to=2027-03-31`)).json<{ totals: Record<string, string>; entries: unknown[] }>();
    expect(await statement()).toMatchObject({ totals: { commission_amount: "1380.00", payable_amount: "1352.40", outstanding_amount: "1352.40", paid_amount: "0.00" } });
    expect((await pay(batch, "WRONG-001")).json()).toMatchObject({ status: "paid", reference: "WRONG-001" });
    const settledStatement = await statement();
    expect(settledStatement).toMatchObject({ totals: { outstanding_amount: "0.00", paid_amount: "1352.40" } });
    expect(settledStatement.entries).toHaveLength(1);
    const policyId = await book(id);
    await deliver("PolicyBooked", policyId);
    expect((await ledger(policyId))[0]).toMatchObject({ tds_cumulative_before_amount: "1380.00", tds_amount: "12.60" });
    const next = await draft(id);
    await act(next, "approve");
    expect(codeOf(await pay(next, "wrong-001"))).toBe("duplicate_reference");
    expect((await call(finance, "POST", "/commission-entries/adjustments", { partner_id: id, amount: "1.00", reason: "payout_reversed:x" })).statusCode).toBe(422);
  });

  it("holds the rules in the database too: a settled reference cannot be swapped, only cleared", async () => {
    const { id } = await earning();
    const batch = await draft(id);
    await act(batch, "approve");
    await pay(batch, "KEEP-0001");
    await expect(sqlAs(`update commission.batches set utr = 'OTHER' where batch_id = '${batch}'`)).rejects.toThrow();
    await expect(sqlAs(`update commission.batches set status = 'approved' where batch_id = '${batch}'`)).rejects.toThrow();
  });

  it("claws back a cancelled policy that was paid, and never one that was not", async () => {
    const { id, policies } = await earning({}, [["1500.00", "3200.00"], ["3000.00", "3200.00"]]);
    const cancel = async (policyId: string) => {
      await db.withTransaction({ kind: "staff", userId: ops }, (trx) => booking.cancelPolicy(trx, policyId, "2026-12-10", "test"));
      await deliver("PolicyCancelled", policyId);
    };
    const [paid, unpaid] = policies as [string, string];
    await cancel(unpaid);
    const batch = await draft(id);
    expect(await read(batch)).toMatchObject({ total_payable_amount: "630.00" });
    await act(batch, "approve");
    await pay(batch);
    await cancel(paid);
    expect(codeOf(await create(id, "2027-01-01", "2027-01-31"))).toBe("nothing_payable");
    const later = await book(id, "9000.00", "3200.00");
    await deliver("PolicyBooked", later);
    const settled = await draft(id);
    const [entry] = await ledger(later);
    expect((await read(settled)).total_payable_amount).toBe((Number(entry?.payable_amount) - 630).toFixed(2));
  });

  it("pays a correction whole: the deduction and what replaces it, whatever the period", async () => {
    const { id, policies } = await earning();
    const batch = await draft(id);
    await act(batch, "approve");
    await pay(batch);
    await db.withTransaction({ kind: "staff", userId: ops }, (trx) => booking.editPolicy(trx, policies[0] ?? "", { net_premium_amount: "5700.00", motor: { own_damage_premium_amount: "2500.00" } } as never, RULES));
    await deliver("PolicyEdited", policies[0] ?? "");
    const next = (await create(id, "2027-01-01", "2027-01-31")).json<Payout & { period_start_on: string }>();
    expect(next).toMatchObject({ total_payable_amount: "100.00", period_start_on: "2026-12-01" });
  });

  it("refuses a partner on hold at every step", async () => {
    const { id } = await earning();
    const batch = await draft(id);
    await sqlAs(`update partners.partners set status = 'suspended' where partner_id = '${id}'`);
    expect(codeOf(await act(batch, "approve"))).toBe("partner_on_hold");
    await act(batch, "cancel", { reason: "Hold" });
    expect(codeOf(await create(id))).toBe("partner_on_hold");
  });
});
