/**
 * PRT-01 and PRT-02 against the migrated dev database (specs/18 tests). Routes, guard and row level security are the
 * real ones; the queue is held in memory. Every partner has random contacts. The module is switched on and left on: the suites share it.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../iam/users/index.js";
import type { User } from "../iam/users/index.js";
import { createAccessGuard, requireModule, toActor } from "../platform/authz/index.js";
import type { Principal, RoleName } from "../platform/authz/index.js";
import { loadConfig } from "../platform/config/index.js";
import { createCrypto } from "../platform/crypto/index.js";
import type { Crypto } from "../platform/crypto/index.js";
import { createDb } from "../platform/db/index.js";
import type { Database } from "../platform/db/index.js";
import { createDocuments, registerUploadParser } from "../platform/documents/index.js";
import type { Documents } from "../platform/documents/index.js";
import type { Events } from "../platform/events/index.js";
import { createApp } from "../platform/http/index.js";
import type { App } from "../platform/http/index.js";
import type { JobContext, Jobs, QueueDef } from "../platform/jobs/index.js";
import { createSettings, virtualHierarchyEnabled } from "../platform/settings/index.js";
import type { SettingDef, Settings } from "../platform/settings/index.js";
import { createStorage } from "../platform/storage/index.js";
import { KYC_RETAINED, createKyc, defineLicenceExpiry, kycAnonymiser, kycRoutes, partnerDocumentPolicy } from "./kyc/index.js";
import type { Kyc } from "./kyc/index.js";
import { PARTNER_STATUSES, TRANSITIONS, createPartnerEnricher, createPartners, partnerRoutes } from "./partners/index.js";
import type { Partners } from "./partners/index.js";

const PDF = "%PDF-1.4\n%%EOF\n";
const published: { name: string; [key: string]: unknown }[] = [];
const reminded: { userId: string; vars?: Record<string, string> }[] = [];
const invited: string[] = [];
const principals = new Map<string, Principal>();
const users = createUsers();
let folder: string;
let db: Database;
let crypto: Crypto;
let app: App;
let documents: Documents;
let partners: Partners;
let kyc: Kyc;
let expiry: QueueDef<Record<string, never>>;
let ops: string;
let finance: string;
let admin: string;
let hierarchy = true;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}
const system = <T>(fn: Parameters<Database["withTransaction"]>[1]) => db.withTransaction({ kind: "system" }, fn) as Promise<T>;
const mobile = () => `9${String(randomInt(1e8, 1e9))}`;
const pan = () => `${Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("")}${String(randomInt(1000, 9999))}K`;
const call = (as: string, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object | string, headers = {}) =>
  app.server.inject({ method, url: `/api/v1${url}`, headers: { host: "localhost:3000", "x-test-user": as, ...headers }, ...(payload === undefined ? {} : { payload }) });

async function person(roles: RoleName[]): Promise<string> {
  const user = await system<User>((trx) => users.createUser(trx, { fullName: "Test staff", status: "active", roles, mobile: mobile() }));
  principals.set(user.userId, { userId: user.userId, roles } as unknown as Principal);
  return user.userId;
}

const newPartner = (extra: object = {}) => ({ full_name: "Ravi Das", email_address: `prt-${randomUUID()}@calc-v2.test`, mobile_number: mobile(), pin_code: "751001", ...extra });

async function add(extra: object = {}) {
  const response = await call(ops, "POST", "/partners", newPartner(extra));
  expect(response.statusCode, response.body).toBe(201);
  const partner = response.json<{ partner_id: string; partner_code: string; status: string }>();
  const { userId } = await system<{ userId: string }>((trx) => partners.getPartner(trx, partner.partner_id));
  await sqlAs(`update iam.users set status = 'active' where user_id = '${userId}'`);
  principals.set(userId, { userId, roles: ["partner"], partnerId: partner.partner_id } as unknown as Principal);
  return { id: partner.partner_id, code: partner.partner_code, userId };
}
const sqlAs = (text: string) => system((trx) => sql.raw(text).execute(trx));
const move = (id: string, to: string) => call(ops, "POST", `/partners/${id}/status`, { to, reason: "test" });

const details = (extra: object = {}) => ({ pan: pan(), bank_account_number: "123456789012", ifsc_code: "SBIN0001234", bank_name: "State Bank", account_holder_name: "Ravi Das",
  address_line_1: "1 Main Road", city: "Bhubaneswar", state_code: "21", pin_code: "751001", ...extra });

async function upload(as: string, id: string, type: string): Promise<string> {
  const body = `--x\r\ncontent-disposition: form-data; name="document_type"\r\n\r\n${type}\r\n--x\r\ncontent-disposition: form-data; name="file"; filename="a.pdf"\r\ncontent-type: application/pdf\r\n\r\n${PDF}\r\n--x--\r\n`;
  const response = await call(as, "POST", `/partners/${id}/documents`, body, { "content-type": "multipart/form-data; boundary=x" });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ document_id: string }>().document_id;
}
const clean = (documentId: string) => sqlAs(`update platform.documents set virus_scan_status = 'clean' where document_id = '${documentId}'`);
const decide = (id: string, documentId: string, body: object = { status: "verified" }) => call(ops, "POST", `/partners/${id}/documents/${documentId}/verify`, body);
async function prove(id: string, type: string): Promise<string> {
  const documentId = await upload(ops, id, type);
  await clean(documentId);
  const response = await decide(id, documentId);
  expect(response.statusCode, response.body).toBe(200);
  return documentId;
}
const gates = async (id: string) => (await call(ops, "GET", `/partners/${id}/kyc`)).json<{ gates: object }>().gates;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "prt-"));
  await writeFile(join(folder, "kek.json"), JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: join(folder, "kek.json"), KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: folder, OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  crypto = createCrypto(config);
  const jobs = { defineQueue: (def: unknown) => def, enqueue: async () => randomUUID(), schedule: () => undefined } as unknown as Jobs;
  const events = { publish: async (_trx: unknown, event: { name: string }) => { published.push(event); return randomUUID(); }, subscribe: () => undefined } as unknown as Events;
  documents = createDocuments({ db, jobs, storage: createStorage(config, crypto), events });
  documents.registerOwnerPolicy("partner", partnerDocumentPolicy);
  const real = createSettings(db);
  const settings = { ...real, getSetting: async (def: SettingDef<unknown>) => (def.key === virtualHierarchyEnabled.key ? hierarchy : real.getSetting(def)) } as Settings;
  partners = createPartners({ users, events, settings, kycGates: (trx, id) => kyc.kycGates(trx, id) });
  kyc = createKyc({ crypto, documents, events, setSolicitationAuthority: partners.setSolicitationAuthority });
  expiry = defineLicenceExpiry({ jobs, kyc, notify: { notify: async (_trx, message) => void reminded.push(message as never) } });
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null), stepUp: () => async () => undefined },
  });
  await registerUploadParser(app.server);
  app.register("/api/v1", [...partnerRoutes({ db, users, partners, invite: async (user) => { invited.push(user.userId); return true; } }), ...kycRoutes({ db, kyc, partners, documents })]);
  await app.server.ready();
  await sqlAs("update platform.module_access set enabled = array_append(enabled, 'partners') where not 'partners' = any (enabled)");
  [ops, finance, admin] = [await person(["operations"]), await person(["finance"]), await person(["super_admin"])];
});

afterAll(async () => {
  await app.server.close();
  await db.close();
  await rm(folder, { recursive: true, force: true });
});

describe("PRT-01 creating a partner", () => {
  it("makes an invited user, a draft profile and its own code, and sends the invite", async () => {
    const answers = await Promise.all([1, 2, 3].map(() => call(ops, "POST", "/partners", newPartner())));
    const made = answers.map((answer) => answer.json<{ partner_id: string; partner_code: string; status: string; user_status: string; invite_sent: boolean }>());
    expect(new Set(made.map((partner) => partner.partner_code)).size).toBe(3);
    for (const partner of made) expect(partner).toMatchObject({ status: "draft", user_status: "invited", invite_sent: true, partner_code: expect.stringMatching(/^\d{6,}$/) });
    expect(published).toContainEqual(expect.objectContaining({ name: "PartnerCreated", partnerId: made[0]?.partner_id }));
    expect(invited.length).toBeGreaterThanOrEqual(3);
  });

  it("refuses a contact in use without saying whose it is, and leaves nothing behind", async () => {
    const first = newPartner();
    expect((await call(ops, "POST", "/partners", first)).statusCode).toBe(201);
    const second = { ...newPartner(), mobile_number: first.mobile_number };
    // Only what the refused partner would have made is counted (its unique email), as other test
    // files add users and partners to the same database meanwhile.
    const count = async () =>
      (
        await system<{ rows: { n: string }[] }>((trx) =>
          sql`select (select count(*) from iam.users where email_address = ${second.email_address})
                   + (select count(*) from partners.partners p join iam.users u using (user_id) where u.email_address = ${second.email_address}) as n`.execute(trx),
        )
      ).rows[0]?.n;
    const again = await call(ops, "POST", "/partners", second);
    expect([again.statusCode, again.json<{ code: string }>().code]).toEqual([422, "validation_failed"]);
    expect(again.body).not.toMatch(/already|partner_id/);
    expect(await count()).toBe("0");
    expect((await call(ops, "POST", "/partners", newPartner({ mobile_number: "12345" }))).statusCode).toBe(422);
    expect((await call(ops, "POST", "/partners", newPartner({ partner_code: "999999" }))).statusCode).toBe(422);
    expect((await call(finance, "POST", "/partners", newPartner())).statusCode).toBe(403);
  });
});

describe("PRT-01 status", () => {
  it("refuses every move outside the map", async () => {
    const { id } = await add();
    for (const from of PARTNER_STATUSES) {
      await sqlAs(`update partners.partners set status = '${from}' where partner_id = '${id}'`);
      for (const to of PARTNER_STATUSES.filter((status) => !TRANSITIONS[from].includes(status))) {
        const answer = await move(id, to);
        expect([from, to, answer.statusCode, answer.json<{ code: string }>().code]).toEqual([from, to, 409, "invalid_transition"]);
      }
    }
  });

  it("blocks sign-in while inactive or terminated, and booking and payment unless active", async () => {
    const { id, userId } = await add();
    const enricher = createPartnerEnricher(db);
    const staff = principals.get(ops) as Principal;
    const self = principals.get(userId) as Principal;
    const refused = (work: Promise<unknown>) => work.then(() => undefined, (error: { code: string }) => error.code);
    for (const status of PARTNER_STATUSES) {
      await sqlAs(`update partners.partners set status = '${status}' where partner_id = '${id}'`);
      expect([status, (await enricher.enrich(userId)).loginBlocked]).toEqual([status, status === "inactive" || status === "terminated"]);
      const active = status === "active";
      expect(await refused(system((trx) => partners.assertCanBook(trx, id, staff, false)))).toBe(active ? undefined : "booking_not_allowed");
      expect(await refused(system((trx) => partners.assertCanBook(trx, id, self, true)))).toBe(active ? undefined : "booking_not_allowed");
      expect(await refused(system((trx) => partners.assertCanBook(trx, id, self, false)))).toBe("booking_not_allowed");
      expect(await refused(system((trx) => partners.assertCanBePaid(trx, id)))).toBe(active ? undefined : "partner_on_hold");
    }
    expect(await enricher.enrich(randomUUID())).toEqual({});
  });
});

describe("PRT-01 who sees and changes what", () => {
  it("shows a partner itself only, and lets it change its own address fields only", async () => {
    const [mine, other] = [await add(), await add()];
    expect((await call(mine.userId, "GET", `/partners/${mine.id}`)).json()).toMatchObject({ partner_id: mine.id, full_name: "Ravi Das" });
    expect((await call(mine.userId, "GET", `/partners/${other.id}`)).statusCode).toBe(404);
    expect((await call(mine.userId, "GET", "/partners")).statusCode).toBe(403);
    expect((await call(mine.userId, "PATCH", `/partners/${mine.id}`, { pin_code: "751002" })).json()).toMatchObject({ pin_code: "751002" });
    for (const change of [{ partner_type: "dealer" }, { is_self_booking_enabled: true }, { parent_partner_id: other.id }, { full_name: "Someone Else" }]) {
      expect((await call(mine.userId, "PATCH", `/partners/${mine.id}`, change)).statusCode).toBe(403);
    }
    expect((await move(mine.id, "pending_kyc")).statusCode).toBe(200);
    expect((await call(mine.userId, "POST", `/partners/${mine.id}/status`, { to: "active", reason: "x" })).statusCode).toBe(403);
    const visible = await db.withTransaction({ kind: "partner", userId: mine.userId, partnerId: mine.id }, (trx) => trx.selectFrom("partners.partners").select("partner_id").execute());
    expect(visible).toEqual([{ partner_id: mine.id }]);
  });

  it("lists by status, type and code, page by page", async () => {
    const made = [await add({ partner_type: "advisor" }), await add({ partner_type: "advisor" })];
    const first = (await call(finance, "GET", "/partners?filter[partner_type]=advisor&page[size]=1")).json<{ data: { partner_id: string }[]; meta: { next_cursor?: string } }>();
    expect(first.data.map((row) => row.partner_id)).toEqual([made[1]?.id]);
    const found = (await call(ops, "GET", `/partners?filter[q]=${made[0]?.code ?? ""}`)).json<{ data: { partner_id: string }[] }>();
    expect(found.data.map((row) => row.partner_id)).toEqual([made[0]?.id]);
  });

  it("refuses a reporting line that closes on itself, at any depth, and only an administrator sets it", async () => {
    const [a, b, c] = [await add(), await add(), await add()];
    const parent = (as: string, id: string, to: string | null) => call(as, "PATCH", `/partners/${id}`, { parent_partner_id: to });
    expect((await parent(ops, b.id, a.id)).statusCode).toBe(403);
    hierarchy = false;
    expect((await parent(admin, b.id, a.id)).statusCode).toBe(409);
    hierarchy = true;
    expect((await parent(admin, b.id, a.id)).statusCode).toBe(200);
    expect((await parent(admin, c.id, b.id)).statusCode).toBe(200);
    for (const to of [a.id, b.id, c.id]) expect((await parent(admin, a.id, to)).json()).toMatchObject({ status: 422, code: "hierarchy_cycle" });
    expect((await parent(admin, b.id, null)).json()).toMatchObject({ parent_partner_id: null });
  });

  it("is closed while the module is off", async () => {
    const rolledBack = new Error("rolled back");
    await expect(system(async (trx) => {
      await sql`update platform.module_access set enabled = array_remove(enabled, 'partners')`.execute(trx);
      await expect(requireModule(trx, "partners")).rejects.toMatchObject({ status: 403, code: "module_unavailable" });
      throw rolledBack;
    })).rejects.toBe(rolledBack);
  });
});

describe("PRT-02 details", () => {
  it("keeps PAN and account encrypted, shows them masked, and gives them out only with a reason on record", async () => {
    const { id, userId } = await add();
    const input = details({ aadhaar_last_four_digits: "1234" });
    const saved = await call(ops, "PUT", `/partners/${id}/kyc`, input);
    expect(saved.json()).toMatchObject({ pan_masked: `${input.pan.slice(0, 2)}******${input.pan.slice(-2)}`, bank_account_masked: "********9012", aadhaar_last_four_digits: "1234" });
    for (const body of [saved.body, (await call(finance, "GET", `/partners/${id}/kyc`)).body]) expect(body).not.toMatch(new RegExp(`${input.pan}|123456789012`));
    expect((await call(userId, "GET", `/partners/${id}/kyc`)).statusCode).toBe(403);
    expect(await system((trx) => kyc.getPanForStatutoryExport(trx, id, "26Q test"))).toBe(input.pan);
    const { rows } = await system<{ rows: { line: string }[] }>((trx) => sql`select a::text as line from platform.audit_log a where entity_id = ${id}`.execute(trx));
    const log = rows.map((row) => row.line).join("\n");
    expect(log).not.toContain("partner_bank_disclosed");
    expect(log).not.toMatch(new RegExp(`${input.pan}|123456789012|Main Road|SBIN0001234`));
  });

  it("answers a partner with nothing recorded with an empty KYC and its gates, and an unknown partner with 404", async () => {
    const { id } = await add();
    const empty = await call(ops, "GET", `/partners/${id}/kyc`);
    expect([empty.statusCode, empty.json()]).toEqual([200, { kyc: null, gates: { pan: false, bank: false, authority_to_solicit: false } }]);
    expect((await call(finance, "GET", `/partners/${id}/kyc`)).statusCode).toBe(200);
    const unknown = await call(ops, "GET", `/partners/${randomUUID()}/kyc`);
    expect([unknown.statusCode, unknown.json()]).toMatchObject([404, { code: "not_found" }]);
    expect((await call(ops, "PUT", `/partners/${id}/kyc`, details())).statusCode).toBe(200);
    const recorded = await call(ops, "GET", `/partners/${id}/kyc`);
    expect([recorded.statusCode, recorded.json()]).toMatchObject([200, { kyc: { bank_account_masked: "********9012", ifsc_code: "SBIN0001234" }, gates: { pan: false, bank: false } }]);
  });

  it("answers a PAN in use exactly like a malformed one, and records the refusal", async () => {
    const [first, second] = [await add(), await add()];
    const input = details();
    expect((await call(ops, "PUT", `/partners/${first.id}/kyc`, input)).statusCode).toBe(200);
    const shape = (answer: { json: () => unknown }) => ({ ...(answer.json() as object), request_id: undefined });
    const taken = await call(ops, "PUT", `/partners/${second.id}/kyc`, input);
    expect(shape(taken)).toEqual(shape(await call(ops, "PUT", `/partners/${second.id}/kyc`, { ...input, pan: "BAD" })));
    expect((await call(ops, "GET", `/partners/${second.id}/kyc`)).json()).toMatchObject({ kyc: null });
    const { rows } = await system<{ rows: { n: string }[] }>((trx) => sql`select count(*) as n from platform.audit_log where entity_id = ${second.id} and action_name = 'partner_duplicate_pan_refused'`.execute(trx));
    expect(rows[0]?.n).toBe("1");
  });

  it("refuses a full Aadhaar number wherever it is typed", async () => {
    const { id } = await add();
    for (const field of ["aadhaar_last_four_digits", "address_line_1", "account_holder_name", "licence_number"]) {
      for (const number of ["234567890123", "2345 6789 0123", "2345-6789-0123"]) {
        expect([field, (await call(ops, "PUT", `/partners/${id}/kyc`, details({ [field]: number }))).statusCode]).toEqual([field, 422]);
      }
    }
  });
});

describe("PRT-02 documents and activation", () => {
  it("activates only once PAN and bank are verified, each after a clean scan", async () => {
    const { id, userId } = await add();
    await move(id, "pending_kyc");
    expect((await move(id, "active")).json()).toMatchObject({ code: "kyc_gate_not_met" });
    const early = await upload(userId, id, "pan");
    await clean(early);
    expect((await decide(id, early)).json()).toMatchObject({ code: "kyc_field_missing" });
    expect((await call(ops, "PUT", `/partners/${id}/kyc`, details())).statusCode).toBe(200);
    const unscanned = await upload(userId, id, "pan");
    expect((await decide(id, unscanned)).json()).toMatchObject({ code: "scan_not_clean" });
    expect((await call(userId, "POST", `/partners/${id}/documents/${early}/verify`, { status: "verified" })).statusCode).toBe(403);
    published.length = 0;
    expect((await decide(id, early)).statusCode).toBe(200);
    expect((await move(id, "active")).json()).toMatchObject({ code: "kyc_gate_not_met", detail: "Not verified yet: bank account." });
    await prove(id, "bank_passbook");
    expect(published.filter((event) => event.name === "PartnerKycVerified").map((event) => event["gates"])).toEqual([
      { pan: true, bank: false, authority_to_solicit: false }, { pan: true, bank: true, authority_to_solicit: false }]);
    expect((await move(id, "active")).json()).toMatchObject({ status: "active" });
    expect(published).toContainEqual({ name: "PartnerStatusChanged", partnerId: id, from: "pending_kyc", to: "active" });
  });

  it("withdraws a verification when the details it proved change", async () => {
    const { id } = await add();
    await call(ops, "PUT", `/partners/${id}/kyc`, details());
    await prove(id, "pan");
    await prove(id, "bank_passbook");
    expect(await gates(id)).toMatchObject({ pan: true, bank: true });
    await call(ops, "PUT", `/partners/${id}/kyc`, { city: "Cuttack" });
    expect(await gates(id)).toMatchObject({ pan: true, bank: true });
    await call(ops, "PUT", `/partners/${id}/kyc`, { bank_account_number: "999988887777" });
    expect(await gates(id)).toMatchObject({ pan: true, bank: false });
  });

  it("withdraws the PAN, the bank account and the licence one by one when they change, on record and with the lost gate in the event", async () => {
    const { id } = await add();
    await call(ops, "PUT", `/partners/${id}/kyc`, details({ licence_number: "LIC-1" }));
    const proofs = [await prove(id, "pan"), await prove(id, "bank_passbook"), await prove(id, "licence")];
    expect(await gates(id)).toMatchObject({ pan: true, bank: true, authority_to_solicit: true });
    const lostOn = async (patch: object) => {
      published.length = 0;
      expect((await call(ops, "PUT", `/partners/${id}/kyc`, patch)).statusCode).toBe(200);
      return published.filter((event) => event.name === "PartnerKycVerified" && event["partnerId"] === id).map((event) => event["lost"]);
    };
    expect(await lostOn({ pan: pan() })).toEqual([["pan"]]);
    expect(await gates(id)).toMatchObject({ pan: false, bank: true, authority_to_solicit: true });
    expect(await lostOn({ ifsc_code: "HDFC0001234" })).toEqual([["bank"]]);
    // A licence with no recorded expiry holds nothing for its renewal: its authority ends with the change.
    expect(await lostOn({ licence_number: "LIC-2" })).toEqual([["authority_to_solicit"]]);
    expect(await gates(id)).toEqual({ pan: false, bank: false, authority_to_solicit: false });
    const { rows } = await system<{ rows: { document_id: string; status: string; rejection_reason: string }[] }>((trx) =>
      sql`select document_id, status, rejection_reason from platform.documents where partner_id = ${id} order by document_id`.execute(trx));
    expect(rows.map((row) => [row.status, row.rejection_reason])).toEqual(proofs.map(() => ["rejected", "The details changed after this document was verified"]));
    const { rows: audits } = await system<{ rows: { n: string }[] }>((trx) =>
      sql`select count(*) as n from platform.audit_log where action_name = 'document.reject' and entity_id in (${sql.join(proofs)})`.execute(trx));
    expect(audits[0]?.n).toBe("3");
    expect((await call(ops, "GET", `/partners/${id}/kyc`)).json()).toMatchObject({ kyc: { licence_number: "LIC-2" } });
  });

  it("keeps the authority of a verified licence while its renewal waits for a check, until the renewal is verified or the old one expires", async () => {
    const day = (days: number) => new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
    const run = () => expiry.handler({}, { withTransaction: system, logger: { info: () => undefined } } as unknown as JobContext);
    const authorised = (id: string) => system<{ isAuthorisedToSolicit: boolean }>((trx) => partners.getCommissionFacts(trx, id)).then((facts) => facts.isAuthorisedToSolicit);
    const held = async (id: string) => (await system<{ rows: { held: string | null }[] }>((trx) =>
      sql`select held_licence_expires_on::text as held from partners.kyc where partner_id = ${id}`.execute(trx))).rows[0]?.held;
    const renewed = async () => {
      const partner = await add();
      await call(ops, "PUT", `/partners/${partner.id}/kyc`, details({ licence_number: "LIC-1", licence_expires_on: day(10) }));
      const old = await prove(partner.id, "licence");
      published.length = 0;
      expect((await call(ops, "PUT", `/partners/${partner.id}/kyc`, { licence_number: "LIC-2", licence_expires_on: day(400) })).statusCode).toBe(200);
      return { ...partner, old };
    };
    const lostOf = (id: string) => published.filter((event) => event.name === "PartnerKycVerified" && event["partnerId"] === id);

    const first = await renewed();
    expect([await gates(first.id), await authorised(first.id), await held(first.id)]).toEqual([{ pan: false, bank: false, authority_to_solicit: true }, true, day(10)]);
    expect(lostOf(first.id)).toEqual([]);
    expect((await call(ops, "GET", `/partners/${first.id}/documents`)).json<{ data: { document_id: string; status: string; rejection_reason: string | null }[] }>().data
      .find((document) => document.document_id === first.old)).toMatchObject({ status: "rejected", rejection_reason: expect.stringContaining("renewed licence") });
    const unreadable = await upload(first.userId, first.id, "licence");
    await clean(unreadable);
    expect((await decide(first.id, unreadable, { status: "rejected", reason: "Unreadable" })).statusCode).toBe(200);
    expect(await gates(first.id)).toMatchObject({ authority_to_solicit: true });
    const good = await upload(first.userId, first.id, "licence");
    await clean(good);
    expect((await decide(first.id, good)).statusCode).toBe(200);
    expect([await gates(first.id), await authorised(first.id), await held(first.id)]).toEqual([{ pan: false, bank: false, authority_to_solicit: true }, true, null]);
    expect(lostOf(first.id)).toEqual([]);

    const second = await renewed();
    await run();
    expect(await authorised(second.id)).toBe(true);
    await sqlAs(`update partners.kyc set held_licence_expires_on = '${day(-1)}' where partner_id = '${second.id}'`);
    expect(await gates(second.id)).toMatchObject({ authority_to_solicit: false });
    await run();
    await run();
    expect(await authorised(second.id)).toBe(false);
    expect(lostOf(second.id).map((event) => event["lost"])).toEqual([["authority_to_solicit"]]);
  });

  it("gives authority to solicit with a verified licence, keeps it while a renewal waits, and ends it on expiry", async () => {
    const { id, userId } = await add();
    const day = (days: number) => new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
    const authorised = () => system<{ isAuthorisedToSolicit: boolean }>((trx) => partners.getCommissionFacts(trx, id)).then((facts) => facts.isAuthorisedToSolicit);
    const run = () => expiry.handler({}, { withTransaction: system, logger: { info: () => undefined } } as unknown as JobContext);
    await call(ops, "PUT", `/partners/${id}/kyc`, details({ licence_number: "LIC-1", licence_expires_on: day(30) }));
    expect(await authorised()).toBe(false);
    await prove(id, "licence");
    expect(await authorised()).toBe(true);
    await upload(userId, id, "licence");
    expect(await gates(id)).toMatchObject({ authority_to_solicit: true });
    await run();
    expect(reminded.filter((message) => message.userId === userId).map((message) => message.vars)).toEqual([{ days: "30" }]);
    expect(await authorised()).toBe(true);
    await sqlAs(`update partners.kyc set licence_expires_on = '${day(-1)}' where partner_id = '${id}'`);
    published.length = 0;
    await run();
    await run();
    expect(await authorised()).toBe(false);
    expect(published.filter((event) => event.name === "PartnerKycVerified" && event["partnerId"] === id)).toHaveLength(1);
  });

  it("shows a partner its own documents only", async () => {
    const [mine, other] = [await add(), await add()];
    const theirs = await upload(ops, other.id, "pan");
    await upload(mine.userId, mine.id, "pan");
    expect((await call(mine.userId, "GET", `/partners/${mine.id}/documents`)).json<{ data: unknown[] }>().data).toHaveLength(1);
    expect((await call(mine.userId, "GET", `/partners/${other.id}/documents`)).statusCode).toBe(404);
    expect((await decide(mine.id, theirs)).statusCode).toBe(404);
  });
});

describe("PRT-02 IAM-10 Anonymiser", () => {
  it("erases nothing of the KYC while retention runs and names the fields it kept", async () => {
    const [{ id, userId }, bare] = [await add(), await add()];
    expect((await call(ops, "PUT", `/partners/${id}/kyc`, details())).statusCode).toBe(200);
    const row = () => system((trx) => trx.selectFrom("partners.kyc").selectAll().where("partner_id", "=", id).executeTakeFirstOrThrow());
    const before = await row();
    const asSelf = (who: string) => db.withTransaction(toActor(principals.get(who) ?? null), (trx) => kycAnonymiser(partners).anonymise(trx, who));
    expect(await asSelf(userId)).toEqual({ retained: [KYC_RETAINED] });
    expect(await row()).toEqual(before);
    expect(await asSelf(bare.userId)).toEqual({ retained: [] });
  });
});
