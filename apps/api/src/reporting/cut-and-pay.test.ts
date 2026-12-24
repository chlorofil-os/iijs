/**
 * COM-04 cut and pay against the migrated and seeded dev database (specs/18 "## COM-04" rule 2, doc 04 §2.2, §3.5 and §6,
 * OQ-21, OQ-40): what a partner kept on a cancelled policy becomes a recoverable, the unpaid TDS and the clawbacks are offset
 * against the next payouts or stay a receivable of the partner as the setting says, and a booking asks the ledger whether the
 * partner is under its limit. The global switch stays off in the settings (OQ-40); the tests hand the booking the rules in
 * force directly. The TDS rate is made up for the test under a section of its own, without a threshold, so every entry bears
 * 2 %; a second section has a 20,000.00 threshold with catch-up, for an entry whose TDS exceeds its commission. The ledger is
 * append-only, so every partner here is new.
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../iam/users/index.js";
import type { Kyc } from "../partners/kyc/index.js";
import { createPartners } from "../partners/partners/index.js";
import { taxProfileRoutes } from "../partners/tax-profiles/index.js";
import { createAccessGuard } from "../platform/authz/index.js";
import type { Principal, RoleName } from "../platform/authz/index.js";
import { loadConfig } from "../platform/config/index.js";
import { createDb } from "../platform/db/index.js";
import type { Database } from "../platform/db/index.js";
import type { Events } from "../platform/events/index.js";
import { createApp } from "../platform/http/index.js";
import type { App } from "../platform/http/index.js";
import type { JobContext, Jobs } from "../platform/jobs/index.js";
import { createSettings } from "../platform/settings/index.js";
import { bookingSchema, createBooking } from "../policies/booking/index.js";
import type { Booking, BookingRulesInForce } from "../policies/booking/index.js";
import { createPayouts } from "../commission/payouts/index.js";
import type { Payouts } from "../commission/payouts/index.js";
import { createRules, ruleRoutes } from "../commission/rules/index.js";
import { sectionExists, taxRateRoutes } from "../commission/tax-rates/index.js";
import { RECOVERY, createEntries, entryRoutes, subscribeCommission } from "../commission/entries/index.js";
import type { CompanyTax, Entries, Entry, Recoverable, RecoveryMode } from "../commission/entries/index.js";
import { createStatements } from "../commission/statements/index.js";
import type { Statements } from "../commission/statements/index.js";
import type { Documents } from "../platform/documents/index.js";

const TODAY = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const SECTION = `CNP ${randomUUID().slice(0, 8)}`;
const THRESHOLD_SECTION = `CNT ${randomUUID().slice(0, 8)}`;
const principals = new Map<string, Principal>();
/** The user of each partner, by partner id. */
const partnerUsers = new Map<string, string>();
const handlers = new Map<string, (event: object, id: string, ctx: JobContext) => Promise<void>>();
const users = createUsers();
let recovery: RecoveryMode = "offset";
let db: Database;
let app: App;
let booking: Booking;
let entries: Entries;
let payouts: Payouts;
let statements: Statements;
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

async function person(roles: RoleName[]): Promise<string> {
  const { userId } = await system<{ userId: string }>((trx) => users.createUser(trx, { fullName: "Test person", status: "active", roles, mobile: `9${String(randomInt(1e8, 1e9))}` }));
  principals.set(userId, { userId, roles } as unknown as Principal);
  return userId;
}
/** A new active partner with an unregistered tax profile under the section given and a 10 % / 15 % rule of its own. */
async function partner(section = SECTION): Promise<string> {
  const userId = await person(["partner"]);
  const { rows } = await sqlAs(`insert into partners.partners (user_id, partner_type, status, is_solicitation_authorised) values ('${userId}', 'dealer', 'active', true) returning partner_id`);
  const id = rows[0]?.["partner_id"] ?? "";
  principals.set(userId, { userId, roles: ["partner"], partnerId: id } as unknown as Principal);
  partnerUsers.set(id, userId);
  const profile = await call(finance, "PUT", `/partners/${id}/tax-profile`, { valid_from: "2020-04-01", tax_category: "individual", pan_status: "valid", tds_section: section, state_code: "21", is_gst_registered: false });
  expect(profile.statusCode, profile.body).toBe(200);
  const made = await call(ops, "POST", "/commission-rules", { partner_id: id, valid_from: "2020-01-01", line_of_business: "motor", commission_basis: "own_damage_third_party", own_damage_commission_percent: "10", third_party_commission_percent: "15" });
  expect(made.statusCode, made.body).toBe(201);
  expect((await call(finance, "POST", `/commission-rules/${made.json<{ rule_id: string }>().rule_id}/approve`)).statusCode).toBe(200);
  return id;
}
/** The rules in force with cut and pay on and the partners allowed it with their limits. */
const allowing = (limits: Record<string, string> = {}): BookingRulesInForce => ({ selfBooking: true, cutAndPay: true, quoteConversion: false, quoteValidityDays: 15,
  cutAndPayPartners: Object.fromEntries(Object.entries(limits).map(([id, cap]) => [id, { cap_amount: cap }])) });
const input = (partnerId: string, paymentType: "online" | "cut_and_pay", od = "1500.00", tp = "3200.00") => bookingSchema.parse({ partner_id: partnerId, insurer_id: insurer, insurer_policy_number: `CNP/${randomUUID()}`,
  line_of_business: "motor", net_premium_amount: (Number(od) + Number(tp)).toFixed(2), payment_type: paymentType, policy_start_on: "2026-12-01", policy_end_on: "2027-11-30",
  policyholder: { full_name: "Asha Rao", mobile_number: `9${String(randomInt(1e8, 1e9))}` }, motor: { cover_type: "comprehensive", vehicle_class_code: "private-car", fuel_type: "petrol",
    vehicle_registration_number: "OD02AB1234", vehicle_make: "Maruti", vehicle_model: "Swift", seat_count: 5, engine_capacity_cc: 1000, own_damage_premium_amount: od, third_party_premium_amount: tp } });
const asOps = <T>(fn: Parameters<Database["withTransaction"]>[1]) => db.withTransaction({ kind: "staff", userId: ops }, fn) as Promise<T>;
const bookAs = (partnerId: string, paymentType: "online" | "cut_and_pay", rules: BookingRulesInForce) =>
  asOps<{ ok: boolean; policyId?: string }>((trx) => booking.bookPolicy(trx, principals.get(ops) as Principal, input(partnerId, paymentType), rules));
async function book(partnerId: string, paymentType: "online" | "cut_and_pay" = "cut_and_pay", od = "1500.00", tp = "3200.00"): Promise<string> {
  const outcome = await asOps<{ ok: boolean; policyId?: string }>((trx) => booking.bookPolicy(trx, principals.get(ops) as Principal, input(partnerId, paymentType, od, tp), allowing({ [partnerId]: "100000.00" })));
  expect(outcome.ok).toBe(true);
  await deliver("PolicyBooked", outcome.policyId ?? "");
  return outcome.policyId ?? "";
}
const deliver = (name: string, policyId: string) => handlers.get(name)?.({ name, policyId }, randomUUID(), ctx) ?? Promise.reject(new Error(`no handler of ${name}`));
const ledger = (partnerId: string) => system<Entry[]>(async (trx) => (await entries.listEntries(trx, { partner: partnerId, limit: 50 })).reverse());
const owed = (partnerId: string) => system<Recoverable[]>((trx) => entries.listRecoverables(trx, { partner: partnerId, limit: 50 }));
const totals = (partnerId: string) => system<{ outstandingAmount: string; receivableAmount: string }>((trx) => entries.recoverableTotals(trx, partnerId));
/** Entries posted in one transaction may share a millisecond of their UUIDv7, so the shapes are compared without their order. */
const shape = (rows: readonly Entry[]) => rows.map((row) => [row.entry_kind, row.settlement_method, row.commission_amount, row.tds_amount, row.payable_amount].join(" ")).sort();
const shapes = (...rows: string[][]) => rows.map((row) => row.join(" ")).sort();
const byKind = (rows: readonly Entry[], kind: string, settlement: string) => rows.find((row) => row.entry_kind === kind && row.settlement_method === settlement);
const cancel = (policyId: string) => asOps((trx) => booking.cancelPolicy(trx, policyId, "2026-12-10", "test"));
const refusal = async (partnerId: string, rules: BookingRulesInForce) => {
  try {
    await bookAs(partnerId, "cut_and_pay", rules);
    return "booked";
  } catch (error) {
    return (error as { code?: string; errors?: Record<string, string[]> }).errors?.["payment_type"] === undefined ? String(error) : "payment_type";
  }
};

beforeAll(async () => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp/calc-v2-cut-and-pay-tests", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const jobs = { defineQueue: (def: unknown) => def, schedule: () => undefined, enqueue: async () => randomUUID(), latestState: async () => "pending" } as unknown as Jobs;
  const events = { publish: async () => randomUUID(), subscribe: (name: string, _handler: string, fn: never) => void handlers.set(name, fn) } as unknown as Events;
  const partners = createPartners({ users, events, settings: createSettings(db), kycGates: async () => ({ pan: true, bank: true, authority_to_solicit: true }) });
  booking = createBooking({ partners, events });
  const rules = createRules({ partners, events, authorityHolds: async () => true });
  entries = createEntries({ booking, partners, rules, events });
  booking.registerCutAndPayExposure(entries.cutAndPayExposure);
  const kyc = {
    kycGates: async () => ({ pan: true, bank: true, authority_to_solicit: true }),
    getKycMasked: async () => ({ bank_account_masked: "********9012", ifsc_code: "SBIN0001234", account_holder_name: "Ravi Das" }),
  } as unknown as Kyc;
  payouts = createPayouts({ entries, partners, kyc, users, booking, events, requestInvoice: async () => undefined });
  // The statement only, built from the ledger: no file is printed or stored here.
  statements = createStatements({ db, jobs, documents: { registerOwnerPolicy: () => undefined } as unknown as Documents, storage: {} as never, pdf: {} as never, entries, payouts, partners, users, booking,
    company: async () => ({ legalName: null, gstin: null }) });
  const company = async (): Promise<CompanyTax> => ({ stateCode: "21", isReverseCharge: false, recovery });
  subscribeCommission({ events, jobs, entries, booking, company });
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null), stepUp: () => async () => undefined },
  });
  app.register("/api/v1", [...taxRateRoutes(db), ...taxProfileRoutes({ db, partners, sectionExists }), ...ruleRoutes({ db, rules, booking, partners }),
    ...entryRoutes({ db, entries, company, describe: async () => (row) => ({ partner_code: `code of ${row.partner_id}`, insurer_policy_number: null }) })]);
  await app.server.ready();
  for (const name of ["partners", "policies", "commissions", "payouts"]) await sqlAs(`update platform.module_access set enabled = array_append(enabled, '${name}') where not '${name}' = any (enabled)`);
  insurer = (await sqlAs("select insurer_id from catalog.insurers where is_active and lines_of_business @> array['motor'] order by slug limit 1")).rows[0]?.["insurer_id"] ?? "";
  [ops, finance, checker] = [await person(["operations"]), await person(["finance"]), await person(["finance"])];
  const rate = await call(finance, "POST", "/tax-rates", { tax_kind: "tds", tax_section: SECTION, tax_category: "individual", pan_status: "valid", rate_percent: "2", annual_threshold_amount: null, valid_from: "2020-04-01" });
  expect(rate.statusCode, rate.body).toBe(201);
  const threshold = await call(finance, "POST", "/tax-rates", { tax_kind: "tds", tax_section: THRESHOLD_SECTION, tax_category: "individual", pan_status: "valid", rate_percent: "2",
    annual_threshold_amount: "20000.00", is_catch_up_on_threshold: true, valid_from: "2020-04-01" });
  expect(threshold.statusCode, threshold.body).toBe(201);
});
afterAll(async () => {
  await app.server.close();
  await db.close();
});

describe("COM-04 cut and pay: offset against the next payouts", () => {
  it("accrues in full, owes the unpaid TDS, and takes it off the next payout", async () => {
    recovery = "offset";
    const id = await partner();
    await book(id);
    const rows = await ledger(id);
    expect(shape(rows)).toEqual(shapes(["accrual", "cut_and_pay", "630.00", "12.60", "617.40"], ["adjustment", "payout", "0.00", "0.00", "-12.60"]));
    const [accrual, offset] = [byKind(rows, "accrual", "cut_and_pay"), byKind(rows, "adjustment", "payout")];
    expect(accrual?.entry_reason).toBeNull();
    expect(offset).toMatchObject({ entry_reason: `${RECOVERY}${accrual?.entry_id ?? ""}`, policy_id: null, tds_cumulative_before_amount: "0.00", tds_rate_percent: "0.000" });
    expect((await owed(id)).map((row) => [row.recoverable_kind, row.recovery_mode, row.recoverable_amount, row.state, row.source_entry_id, row.offset_entry_id]))
      .toEqual([["unpaid_tds", "offset", "12.60", "unbatched", accrual?.entry_id, offset?.entry_id]]);
    expect(await totals(id)).toEqual({ outstandingAmount: "12.60", receivableAmount: "0.00" });

    await book(id, "online");
    const later = await ledger(id);
    expect(later.at(-1)).toMatchObject({ entry_kind: "accrual", settlement_method: "payout", tds_cumulative_before_amount: "630.00", tds_amount: "12.60", payable_amount: "617.40" });
    const batch = await asOps<{ batch_id: string; total_payable_amount: string }>((trx) => payouts.createBatch(trx, finance, { partnerId: id, from: "2026-12-01", to: "2026-12-31" }));
    expect(batch.total_payable_amount).toBe("604.80");
    expect((await owed(id))[0]?.state).toBe("in_batch");
    await system((trx) => payouts.approveBatch(trx, checker, batch.batch_id, { stateCode: "21", isReverseCharge: false, legalName: "Test Broking Ltd", gstin: null, sacCode: "997161", invoicePrefix: "CNP" }));
    // The recovery is no commission: the invoice's taxable value is the policy's commission alone, the TDS taken back only lowers the payable.
    const snapshot = JSON.parse((await sqlAs(`select invoice_snapshot::text as snapshot from commission.batches where batch_id = '${batch.batch_id}'`)).rows[0]?.["snapshot"] ?? "{}") as
      { commission_amount: string; gross_amount: string; tds_amount: string; payable_amount: string; lines: { entry_id: string; description: string; taxable_amount: string }[] };
    expect(snapshot).toMatchObject({ commission_amount: "630.00", gross_amount: "630.00", tds_amount: "12.60", payable_amount: "604.80" });
    // The document and the statement name the recovery as a deduction of its own.
    expect(snapshot.lines.find((line) => line.entry_id === offset?.entry_id)).toMatchObject({ description: "Cut-and-pay recovery", taxable_amount: "0.00" });
    const statement = await system<Awaited<ReturnType<Statements["buildStatement"]>>>((trx) => statements.buildStatement(trx, id, "2026-12-01", "2026-12-31"));
    expect(statement.entries.filter((entry) => entry.entry_id === offset?.entry_id).map((entry) => entry.entry_kind)).toEqual(["cut_and_pay_recovery"]);
    await asOps((trx) => payouts.setReference(trx, batch.batch_id, { reference: `UTR${String(randomInt(1e9, 1e10))}`, paidOn: TODAY }));
    expect((await owed(id))[0]?.state).toBe("recovered");
    expect(await totals(id)).toEqual({ outstandingAmount: "0.00", receivableAmount: "0.00" });
  });

  it("makes what the partner kept on a cancelled policy a recoverable, once however often the event comes", async () => {
    recovery = "offset";
    const id = await partner();
    const policyId = await book(id);
    await cancel(policyId);
    await deliver("PolicyCancelled", policyId);
    await deliver("PolicyCancelled", policyId);
    await deliver("PolicyBooked", policyId);
    const rows = await ledger(id);
    expect(shape(rows)).toEqual(shapes(["accrual", "cut_and_pay", "630.00", "12.60", "617.40"], ["adjustment", "payout", "0.00", "0.00", "-12.60"],
      ["reversal", "cut_and_pay", "-630.00", "-12.60", "-617.40"], ["adjustment", "payout", "0.00", "0.00", "-617.40"]));
    expect((await owed(id)).map((row) => [row.recoverable_kind, row.recoverable_amount, row.state])).toEqual([["clawback", "617.40", "unbatched"], ["unpaid_tds", "12.60", "unbatched"]]);
    expect(await totals(id)).toEqual({ outstandingAmount: "630.00", receivableAmount: "0.00" });
    const waiting = await system<Entry[]>((trx) => entries.unbatchedEntries(trx, id, "2026-12-31"));
    expect(waiting.map((row) => row.payable_amount).sort()).toEqual(["-12.60", "-617.40"]);
    await expect(asOps((trx) => payouts.createBatch(trx, finance, { partnerId: id, from: "2026-12-01", to: "2026-12-31" }))).rejects.toMatchObject({ code: "nothing_payable" });
  });

  it("keeps a recovery out of the year's commission total, on which the TDS of the next entry stands", async () => {
    recovery = "offset";
    const id = await partner();
    await book(id);
    await book(id);
    expect((await ledger(id)).filter((row) => row.entry_kind === "accrual").map((row) => row.tds_cumulative_before_amount)).toEqual(["0.00", "630.00"]);
  });

  it("owes the partner the new commission when a cut-and-pay policy is priced again", async () => {
    recovery = "offset";
    const id = await partner();
    const policyId = await book(id);
    await asOps((trx) => booking.editPolicy(trx, policyId, { net_premium_amount: "5700.00", motor: { own_damage_premium_amount: "2500.00" } } as never, allowing({ [id]: "100000.00" })));
    await deliver("PolicyEdited", policyId);
    await deliver("PolicyEdited", policyId);
    expect(shape((await ledger(id)).filter((row) => row.settlement_method === "cut_and_pay"))).toEqual(shapes(["accrual", "cut_and_pay", "630.00", "12.60", "617.40"],
      ["reversal", "cut_and_pay", "-630.00", "-12.60", "-617.40"], ["accrual", "cut_and_pay", "730.00", "14.60", "715.40"]));
    expect((await owed(id)).map((row) => [row.recoverable_kind, row.recoverable_amount]).sort()).toEqual([["clawback", "617.40"], ["repriced", "-715.40"], ["unpaid_tds", "12.60"]]);
    expect(await totals(id)).toEqual({ outstandingAmount: "-85.40", receivableAmount: "0.00" });
  });
});

describe("COM-04 cut and pay: an entry whose catch-up TDS exceeds its commission", () => {
  // 19,900.00 of commission this year without TDS; a cut-and-pay policy of 200.00 crosses the 20,000.00 threshold and catches
  // up at 2 % on 20,100.00: 402.00 of TDS, a payable of -202.00.
  async function caughtUp(): Promise<{ id: string; policyId: string }> {
    const id = await partner(THRESHOLD_SECTION);
    await system((trx) => entries.postAdjustment(trx, finance, { partnerId: id, amount: "19900.00", reason: "Earlier business" }, { stateCode: "21", isReverseCharge: false, recovery }));
    const policyId = await book(id, "cut_and_pay", "500.00", "1000.00");
    expect(byKind(await ledger(id), "accrual", "cut_and_pay")).toMatchObject({ commission_amount: "200.00", tds_amount: "402.00", payable_amount: "-202.00" });
    return { id, policyId };
  }

  it("owes the TDS kept back, and on cancellation gives the partner back what the ledger deducted beyond the commission", async () => {
    recovery = "offset";
    const { id, policyId } = await caughtUp();
    await cancel(policyId);
    await deliver("PolicyCancelled", policyId);
    const rows = await ledger(id);
    expect(byKind(rows, "reversal", "cut_and_pay")).toMatchObject({ commission_amount: "-200.00", tds_amount: "-402.00", payable_amount: "202.00" });
    expect((await owed(id)).map((row) => [row.recoverable_kind, row.recoverable_amount]).sort()).toEqual([["clawback", "-202.00"], ["unpaid_tds", "402.00"]]);
    expect(await totals(id)).toEqual({ outstandingAmount: "200.00", receivableAmount: "0.00" });
    expect((await system<Entry[]>((trx) => entries.unbatchedEntries(trx, id, "2026-12-31"))).map((row) => row.payable_amount).sort()).toEqual(["-402.00", "19900.00", "202.00"]);
  });

  it("flags the same as receivables of either sign", async () => {
    recovery = "receivable";
    const { id, policyId } = await caughtUp();
    await cancel(policyId);
    await deliver("PolicyCancelled", policyId);
    expect((await owed(id)).map((row) => [row.recoverable_kind, row.recoverable_amount, row.state]).sort()).toEqual([["clawback", "-202.00", "receivable"], ["unpaid_tds", "402.00", "receivable"]]);
    expect(await totals(id)).toEqual({ outstandingAmount: "200.00", receivableAmount: "200.00" });
  });
});

describe("COM-04 cut and pay: a receivable settled outside the payouts", () => {
  const settle = (as: string, recoverableId: string, body: object = { settled_on: TODAY, reference: "NEFT 123456" }) => call(as, "POST", `/commission-recoverables/${recoverableId}/settle`, body);

  it("is recorded once by finance, stops counting as owed, and frees the partner's limit", async () => {
    recovery = "receivable";
    const id = await partner();
    const policyId = await book(id);
    await cancel(policyId);
    await deliver("PolicyCancelled", policyId);
    expect(await refusal(id, allowing({ [id]: "630.00" }))).toBe("payment_type");
    const clawback = (await owed(id)).find((row) => row.recoverable_kind === "clawback");

    expect((await settle(ops, clawback?.recoverable_id ?? "")).statusCode).toBe(403);
    expect((await settle(finance, clawback?.recoverable_id ?? "", { settled_on: "2099-01-01", reference: "NEFT 123456" })).statusCode).toBe(422);
    expect((await settle(finance, clawback?.recoverable_id ?? "", { settled_on: TODAY, reference: " " })).statusCode).toBe(422);
    const done = await settle(finance, clawback?.recoverable_id ?? "");
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ recoverable_id: clawback?.recoverable_id, partner_code: `code of ${id}`, state: "settled", settled_on: TODAY });
    expect((await settle(finance, clawback?.recoverable_id ?? "")).statusCode).toBe(409);

    expect(await totals(id)).toEqual({ outstandingAmount: "12.60", receivableAmount: "12.60" });
    expect(await refusal(id, allowing({ [id]: "630.00" }))).toBe("booked");
    await expect(sqlAs(`update commission.recoverable_settlements set settled_on = '2020-01-01' where recoverable_id = '${clawback?.recoverable_id ?? ""}'`)).rejects.toThrow();
  });

  it("is never recorded for an amount a payout takes off", async () => {
    recovery = "offset";
    const id = await partner();
    await book(id);
    const [row] = await owed(id);
    expect((await settle(finance, row?.recoverable_id ?? "")).statusCode).toBe(409);
    await expect(sqlAs(`insert into commission.recoverable_settlements (recoverable_id, partner_id, settled_on, settlement_reference, settled_by_user_id)
      values ('${row?.recoverable_id ?? ""}', '${id}', '${TODAY}', 'x', '${finance}')`)).rejects.toThrow(/receivable/);
  });

  it("is listed for finance, and a partner sees only its own", async () => {
    recovery = "receivable";
    const id = await partner();
    await book(id);
    const other = await partner();
    const listed = await call(finance, "GET", `/commission-recoverables?filter[partner]=${id}`);
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json<{ data: (Recoverable & { partner_code: string })[] }>().data.map((row) => [row.partner_code, row.recoverable_kind, row.state])).toEqual([[`code of ${id}`, "unpaid_tds", "receivable"]]);
    const theirs = await call(partnerUsers.get(other) ?? "", "GET", `/commission-recoverables?filter[partner]=${id}`);
    expect(theirs.statusCode, theirs.body).toBe(200);
    expect(theirs.json<{ data: Recoverable[] }>().data).toEqual([]);
    expect((await call(partnerUsers.get(id) ?? "", "GET", "/commission-recoverables")).json<{ data: Recoverable[] }>().data).toHaveLength(1);
  });
});

describe("COM-04 cut and pay: a receivable of the partner", () => {
  it("flags the unpaid TDS and the clawback as owed by the partner, and puts nothing into a payout", async () => {
    recovery = "receivable";
    const id = await partner();
    const policyId = await book(id);
    await cancel(policyId);
    await deliver("PolicyCancelled", policyId);
    const rows = await ledger(id);
    expect(shape(rows)).toEqual(shapes(["accrual", "cut_and_pay", "630.00", "12.60", "617.40"], ["reversal", "cut_and_pay", "-630.00", "-12.60", "-617.40"]));
    expect((await owed(id)).map((row) => [row.recoverable_kind, row.recovery_mode, row.recoverable_amount, row.state, row.offset_entry_id]))
      .toEqual([["clawback", "receivable", "617.40", "receivable", null], ["unpaid_tds", "receivable", "12.60", "receivable", null]]);
    expect(await totals(id)).toEqual({ outstandingAmount: "630.00", receivableAmount: "630.00" });
    expect(await system<Entry[]>((trx) => entries.unbatchedEntries(trx, id, "2026-12-31"))).toEqual([]);
  });

  it("keeps the mode a recoverable was posted under when the setting changes later", async () => {
    recovery = "receivable";
    const id = await partner();
    const policyId = await book(id);
    recovery = "offset";
    await cancel(policyId);
    await deliver("PolicyCancelled", policyId);
    expect((await owed(id)).map((row) => [row.recoverable_kind, row.state])).toEqual([["clawback", "unbatched"], ["unpaid_tds", "receivable"]]);
    expect(await totals(id)).toEqual({ outstandingAmount: "630.00", receivableAmount: "12.60" });
  });
});

describe("COM-04 cut and pay: the limits at booking", () => {
  it("refuses cut and pay while the switch is off, for a partner not allowed it, and once the partner owes its limit", async () => {
    recovery = "receivable";
    const id = await partner();
    expect(await refusal(id, { ...allowing({ [id]: "100000.00" }), cutAndPay: false })).toBe("payment_type");
    expect(await refusal(id, allowing())).toBe("payment_type");
    expect(await refusal(id, allowing({ [randomUUID()]: "100000.00" }))).toBe("payment_type");
    expect(await refusal(id, allowing({ [id]: "10.00" }))).toBe("booked");
    const [booked] = await asOps<{ policy_id: string }[]>((trx) => booking.listPolicies(trx, { partner: id, limit: 5 }));
    await deliver("PolicyBooked", booked?.policy_id ?? "");
    expect(await totals(id)).toMatchObject({ outstandingAmount: "12.60" });
    expect(await refusal(id, allowing({ [id]: "10.00" }))).toBe("payment_type");
    expect(await refusal(id, allowing({ [id]: "12.60" }))).toBe("payment_type");
    expect(await refusal(id, allowing({ [id]: "12.61" }))).toBe("booked");
  });

  it("refuses an edit to cut and pay the partner is not allowed", async () => {
    const id = await partner();
    const policyId = await book(id, "online");
    const edit = (rules: BookingRulesInForce) => asOps((trx) => booking.editPolicy(trx, policyId, { payment_type: "cut_and_pay" } as never, rules));
    await expect(edit(allowing())).rejects.toMatchObject({ code: "validation_failed" });
    await expect(edit(allowing({ [id]: "100.00" }))).resolves.toMatchObject({ ok: true });
  });
});

describe("COM-04 recoverables in the database", () => {
  it("are never changed or deleted, and a partner reads only its own", async () => {
    recovery = "receivable";
    const id = await partner();
    await book(id);
    const [row] = await owed(id);
    await expect(sqlAs(`update commission.recoverables set recoverable_amount = 1 where recoverable_id = '${row?.recoverable_id ?? ""}'`)).rejects.toThrow();
    await expect(sqlAs(`delete from commission.recoverables where recoverable_id = '${row?.recoverable_id ?? ""}'`)).rejects.toThrow();
    const other = await partner();
    const seen = await db.withTransaction({ kind: "partner", userId: randomUUID(), partnerId: other }, (trx) => entries.listRecoverables(trx, { partner: id, limit: 50 }));
    expect(seen).toEqual([]);
    const mine = await db.withTransaction({ kind: "partner", userId: randomUUID(), partnerId: id }, (trx) => entries.recoverableTotals(trx, id));
    expect(mine).toEqual({ outstandingAmount: "12.60", receivableAmount: "12.60" });
  });

  it("posts every recovery entry as a payable alone: no commission, GST or TDS, a payout entry without a creator", async () => {
    const { rows } = await sqlAs(`select count(*)::text as broken from commission.entries where entry_reason like '${RECOVERY}%'
      and (commission_amount <> 0 or cgst_amount + sgst_amount + igst_amount <> 0 or tds_amount <> 0 or payable_amount = 0 or settlement_method <> 'payout' or created_by_user_id is not null)`);
    expect(rows[0]?.["broken"]).toBe("0");
  });

  it("refuses an entry that breaks the payable identity unless it is a recovery", async () => {
    const id = await partner();
    const insert = (reason: string, creator: string) => sqlAs(`insert into commission.entries (partner_id, entry_kind, settlement_method, posted_on, commission_period_on, own_damage_base_amount,
      third_party_base_amount, net_premium_base_amount, commission_amount, gst_rate_percent, payable_amount, entry_reason, created_by_user_id)
      values ('${id}', 'adjustment', 'payout', '${TODAY}', '${TODAY}', 0, 0, 0, 0, 0, -5, '${reason}', ${creator})`);
    await expect(insert("Correction", `'${finance}'`)).rejects.toThrow(/ck_entries_payable_amount/);
    await expect(insert(`${RECOVERY}${randomUUID()}`, `'${finance}'`)).rejects.toThrow(/ck_entries_payable_amount/);
  });
});
