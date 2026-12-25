/**
 * QUO-03 quote-documents against the migrated and seeded dev database (specs/17 "## QUO-03" tests).
 * The routes, the guard and row level security are the real ones; the queue is held in memory and
 * the browser is replaced by one that keeps the HTML it was given.
 */
import { createHash, randomInt, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUsers, findUserIds, userNames } from "../../iam/users/index.js";
import { createAccessGuard, toActor } from "../../platform/authz/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import { createDocuments } from "../../platform/documents/index.js";
import { createEvents } from "../../platform/events/index.js";
import { createApp } from "../../platform/http/index.js";
import type { App } from "../../platform/http/index.js";
import type { JobContext, JobOutcome, Jobs, QueueDef } from "../../platform/jobs/index.js";
import type { Notify } from "../../platform/notify/index.js";
import { createPdf } from "../../platform/pdf/index.js";
import { appConfig, createSettings, qrVerificationEnabled, quoteShareLinks } from "../../platform/settings/index.js";
import type { SettingDef, Settings } from "../../platform/settings/index.js";
import type { Storage } from "../../platform/storage/index.js";
import { createStorage } from "../../platform/storage/index.js";
import { createInsurer, setInsurerLogo } from "../../catalog/catalog/index.js";
import { quoteAnonymiser, quoteExporter, quoteRoutes, quoteSubjectsPurger } from "../quotes/index.js";
import { createQuoteDocuments } from "./index.js";
import type { QuoteDocuments, QuotePdfJob } from "./index.js";
import { issueVerifyToken } from "./verify.js";

const AS_OF = "2026-12-21";
const queued: { queue: string; payload: object; key?: string }[] = [];
const outcomes = new Map<string, JobOutcome>();
const pages: string[] = [];
const mailed: { to: string; url?: string }[] = [];
const principals = new Map<string, Principal>();
let qrEnabled = false;
let checksLeft = Infinity;
let limits = { default_days: 7, max_days: 30 };
let storageRoot: string;
let storage: Storage;
let db: Database;
let crypto: Crypto;
let app: App;
let documents: QuoteDocuments;
let owner: string;
let stranger: string;
let staff: string;
let partner: string;

const jobs = {
  defineQueue: (def: unknown) => def,
  enqueue: async (_trx: unknown, queue: QueueDef<object>, payload: object, opts: { singletonKey?: string } = {}) => {
    queued.push({ queue: queue.name, payload, ...(opts.singletonKey === undefined ? {} : { key: opts.singletonKey }) });
    if (queue.name === "quotes.pdf" && opts.singletonKey !== undefined) outcomes.set(opts.singletonKey, "pending");
    return randomUUID();
  },
  latestState: async (_trx: unknown, _queue: unknown, key: string) => outcomes.get(key) ?? null,
} as unknown as Jobs;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

async function person(roles: RoleName[], partnerId?: string): Promise<string> {
  const user = await db.withTransaction({ kind: "system" }, (trx) =>
    createUsers().createUser(trx, { fullName: "Test user", status: "active", roles, mobile: `+919${String(randomInt(1e8, 1e9))}` }));
  principals.set(user.userId, { userId: user.userId, roles, ...(partnerId === undefined ? {} : { partnerId }) } as unknown as Principal);
  return user.userId;
}

const call = (as: string | undefined, method: "GET" | "POST" | "DELETE", url: string, payload?: object) =>
  app.server.inject({ method, url: `/api/v1${url}`, headers: { host: "localhost:3000", ...(as === undefined ? {} : { "x-test-user": as }) },
    ...(payload === undefined ? {} : { payload }) });

async function save(as: string, extra: object = {}) {
  const response = await call(as, "POST", "/quotes", {
    vehicle_class: "private-car", policy_variant: "comprehensive", as_of: AS_OF,
    inputs: { vehicle_age: "new", zone: "A", fuel: "non-ev", cc_band: 1, insured_value: "500000" },
    source_workspace_id: randomUUID(), source_card_id: randomUUID(), client_request_id: randomUUID(), ...extra,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ id: string; final_premium: string; lines: { amount: string }[]; pdf: { status: string } }>();
}

const jobOf = (quoteId: string) => queued.find((job) => job.queue === "quotes.pdf" && job.key === quoteId)?.payload as QuotePdfJob;

async function render(quoteId: string): Promise<void> {
  const ctx = { logger: { warn: () => undefined }, withTransaction: (fn: never) => db.withTransaction({ kind: "system" }, fn) } as unknown as JobContext;
  await documents.queue.handler(jobOf(quoteId), ctx);
  outcomes.set(quoteId, "completed");
}

const versions = (quoteId: string) => db.withTransaction({ kind: "system" }, async (trx) =>
  (await trx.selectFrom("platform.documents").select("version_number").where("quote_id", "=", quoteId).execute()).length);

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "quo03-"));
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: storageRoot, OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  crypto = createCrypto(config);
  const events = createEvents(jobs);
  storage = createStorage(config, crypto);
  const store = createDocuments({ db, jobs, storage, events });
  const real = createSettings(db);
  const settings = {
    getSetting: async (def: SettingDef<unknown>) => {
      const value = await real.getSetting(def);
      if (def.key === qrVerificationEnabled.key) return qrEnabled;
      if (def.key === quoteShareLinks.key) return limits;
      return def.key === appConfig.key ? { ...appConfig.fallback, site_name: "Test Brand", support: { phone: "+91 98765 43210" } } : value;
    },
  } as unknown as Settings;
  documents = createQuoteDocuments({
    db, jobs, documents: store, storage, settings, crypto,
    pdf: createPdf({ config, jobs, documents: store, renderer: {
      render: async (html) => {
        pages.push(html);
        return Buffer.from("%PDF-1.4\n%%EOF\n");
      },
      close: async () => undefined,
    } }),
    notify: { sendEmail: async (to: string, _kind: string, vars: { url?: string }) => void mailed.push({ to, ...vars }) } as unknown as Notify,
    publicOrigin: "http://localhost:3000",
    limitVerify: async () => ((checksLeft -= 1) < 0 ? 42 : undefined),
  });
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null), stepUp: () => async () => undefined },
  });
  app.register("/api/v1", [...quoteRoutes(db, { events, quoteDocuments: documents, owners: { idsOf: findUserIds, namesOf: userNames }, validityDays: async () => 15 }), ...documents.routes]);
  await app.server.ready();
  [owner, stranger, staff, partner] = [await person(["agent"]), await person(["agent"]), await person(["operations"]), await person(["partner"], randomUUID())];
});

beforeEach(() => {
  qrEnabled = false;
  checksLeft = Infinity;
});

afterAll(async () => {
  await app.server.close();
  await db.close();
  await rm(storageRoot, { recursive: true, force: true });
});

describe("the PDF job", () => {
  it("names the quote only, and prints the insured, every line and the totals as saved", async () => {
    const quote = await save(owner, { insured_name: "Asha Rao", vehicle_no: "od 02 ab 1234" });
    expect(quote.pdf.status).toBe("pending");
    expect(jobOf(quote.id)).toEqual({ quoteId: quote.id });
    expect(JSON.stringify(queued)).not.toMatch(/Asha|OD02AB1234/);
    await render(quote.id);
    const html = pages.at(-1) ?? "";
    for (const text of ["Asha Rao", "OD02AB1234", "Quotation for Comprehensive Package", "Test Brand", "+91 98765 43210", "05-01-2027", "₹5,00,000.00", quote.id]) {
      expect(html).toContain(text);
    }
    const grouped = (amount: string) => amount.replace(/^(\d+)(\d{3}\.)/, (_all, head: string, tail: string) => `${head.replace(/\B(?=(\d{2})+$)/g, ",")},${tail}`);
    for (const line of quote.lines) expect(html).toContain(`>${grouped(line.amount)}<`);
    expect(html).toContain(`₹${grouped(quote.final_premium)}`);
    expect(html).not.toContain("<svg");
  });

  it("stores one document however often it is delivered", async () => {
    const quote = await save(owner);
    await render(quote.id);
    await render(quote.id);
    expect(await versions(quote.id)).toBe(1);
    const audited = await db.withTransaction({ kind: "system" }, (trx) => sql<{ n: string }>`select count(*) as n from platform.audit_log
      where action_name = 'quote_pdf_rendered' and entity_id = ${quote.id}`.execute(trx));
    expect(Number(audited.rows[0]?.n)).toBe(1);
  });

  it("prints the insurer's name and logo, and the name alone when the logo is lost", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const staffActor = { kind: "staff", userId: staff } as const;
    const key = storage.newKey("logos");
    await storage.store.put(key, Readable.from([png]), { mediaType: "image/png", sizeBytes: png.length, sha256: crypto.sha256(png) });
    const slug = `quo03-${randomUUID()}`;
    const insurer = await db.withTransaction(staffActor, async (trx) => {
      const made = await createInsurer(trx, { slug, insurerName: `Insurer ${slug}`, linesOfBusiness: ["motor"] });
      return setInsurerLogo(trx, made.insurerId, key);
    });
    await render((await save(owner, { insurer_id: insurer.insurerId })).id);
    expect(pages.at(-1)).toContain(insurer.insurerName);
    expect(pages.at(-1)).toContain(`src="data:image/png;base64,${png.toString("base64").slice(0, 40)}`);
    await storage.store.delete(key);
    await render((await save(owner, { insurer_id: insurer.insurerId })).id);
    expect(pages.at(-1)).toContain(insurer.insurerName);
    expect(pages.at(-1)).not.toContain("<img");
  });

  it("prints the same page again from the same quote", async () => {
    const [first, second] = [await save(owner), await save(owner)];
    await render(first.id);
    const page = pages.at(-1) ?? "";
    await render(second.id);
    expect((pages.at(-1) ?? "").replaceAll(second.id, first.id)).toBe(page);
  });
});

describe("opening the PDF", () => {
  it("answers 202 while it renders and a signed link after", async () => {
    const quote = await save(owner);
    expect((await call(owner, "GET", `/quotes/${quote.id}/pdf`)).statusCode).toBe(202);
    await render(quote.id);
    const ready = await call(owner, "GET", `/quotes/${quote.id}/pdf`);
    expect(ready.statusCode).toBe(200);
    expect(ready.json<{ url: string }>().url).toContain("/storage/download?t=");
    expect((await call(owner, "GET", `/quotes/${quote.id}`)).json()).toMatchObject({ pdf: { status: "ready" } });
  });

  it("is open to the owner, a partner on its own quote and staff, and 404 to anyone else", async () => {
    const quote = await save(owner);
    await render(quote.id);
    const mine = await save(partner);
    await render(mine.id);
    const status = async (as: string, id: string) => (await call(as, "GET", `/quotes/${id}/pdf`)).statusCode;
    expect(await status(staff, quote.id)).toBe(200);
    expect(await status(stranger, quote.id)).toBe(404);
    expect(await status(partner, quote.id)).toBe(404);
    expect(await status(partner, mine.id)).toBe(200);
    expect((await call(stranger, "POST", `/quotes/${quote.id}/share`, { channel: "whatsapp", to: "9000000000" })).statusCode).toBe(404);
    expect((await call(undefined, "GET", `/quotes/${quote.id}/pdf`)).statusCode).toBe(401);
  });

  it("says when the render failed for good, and queues again only when no job is left", async () => {
    const quote = await save(owner);
    const count = () => queued.filter((job) => job.key === quote.id).length;
    outcomes.set(quote.id, "failed");
    const failed = await call(owner, "GET", `/quotes/${quote.id}/pdf`);
    expect([failed.statusCode, failed.json<{ code: string }>().code]).toEqual([409, "pdf_failed"]);
    expect((await call(owner, "GET", `/quotes/${quote.id}`)).json()).toMatchObject({ pdf: { status: "failed" } });
    expect(count()).toBe(1);
    outcomes.delete(quote.id);
    expect((await call(owner, "GET", `/quotes/${quote.id}/pdf`)).statusCode).toBe(202);
    expect((await call(owner, "GET", `/quotes/${quote.id}/pdf`)).statusCode).toBe(202);
    expect(count()).toBe(2);
  });
});

describe("sharing", () => {
  it("gives a WhatsApp link, sends an e-mail, and refuses a bad recipient", async () => {
    const quote = await save(owner);
    const share = (channel: string, to: string) => call(owner, "POST", `/quotes/${quote.id}/share`, { channel, to });
    expect((await share("whatsapp", "9000000000")).json()).toMatchObject({ code: "pdf_pending" });
    await render(quote.id);
    expect((await share("whatsapp", "9000000000")).json<{ deep_link: string }>().deep_link).toMatch(/^https:\/\/wa\.me\/919000000000\?text=/);
    expect((await share("email", "buyer@calc-v2.test")).json()).toMatchObject({ sent: true });
    expect(mailed.at(-1)?.url).toMatch(/^http:\/\/localhost:3000\/quotes\/shared#t=[\w-]{43}$/);
    expect((await share("whatsapp", "12345")).statusCode).toBe(422);
    expect((await share("sms", "9000000000")).statusCode).toBe(422);
  });
});

describe("shared links", () => {
  const share = (as: string, id: string, extra: object = {}) => call(as, "POST", `/quotes/${id}/share`, { channel: "link", ...extra });
  const open = (url: string) => call(undefined, "POST", "/quotes/shared/open", { token: new URL(url).hash.slice(3) });
  const linksOf = async (as: string, id: string) => (await call(as, "GET", `/quotes/${id}/shares`)).json<{ data: { id: string; opened_count: number; expires_at: string }[]; limits: object }>();
  const daysLeft = (instant: string) => Math.round((Date.parse(instant) - Date.now()) / 86_400_000);
  async function ready(as = owner): Promise<string> {
    const { id } = await save(as);
    await render(id);
    return id;
  }

  it("open the PDF without a sign-in for the default time or the one asked for, never beyond the maximum", async () => {
    const id = await ready();
    const { url, expires_at } = (await share(owner, id)).json<{ url: string; expires_at: string }>();
    expect(daysLeft(expires_at)).toBe(7);
    expect((await open(url)).json()).toMatchObject({ url: expect.stringContaining("/storage/download?t=") as string });
    expect(daysLeft((await share(owner, id, { expires_in_days: 30 })).json<{ expires_at: string }>().expires_at)).toBe(30);
    expect((await share(owner, id, { expires_in_days: 31 })).json()).toMatchObject({ errors: { expires_in_days: ["At most 30 days"] } });
    expect((await linksOf(owner, id)).data.map((link) => link.opened_count)).toEqual([0, 1]);
    const { rows } = await db.withTransaction({ kind: "system" }, (trx) => sql<{ token_hash: string }>`select token_hash from quotes.share_links where quote_id = ${id}`.execute(trx));
    expect(rows.some((row) => url.includes(row.token_hash))).toBe(false);
  });

  it("work for the quotes of partners and staff too, whose documents other rules guard", async () => {
    for (const as of [partner, staff]) expect((await open((await share(as, await ready(as))).json<{ url: string }>().url)).statusCode).toBe(200);
  });

  it("end when withdrawn, when their time is over and when the maximum is lowered", async () => {
    const id = await ready();
    const urls = [(await share(owner, id)).json<{ url: string }>().url, (await share(owner, id)).json<{ url: string }>().url];
    const [newest] = (await linksOf(owner, id)).data;
    expect((await call(stranger, "GET", `/quotes/${id}/shares`)).statusCode).toBe(404);
    expect((await call(stranger, "DELETE", `/quotes/${id}/shares/${newest?.id ?? ""}`)).statusCode).toBe(404);
    expect((await call(owner, "DELETE", `/quotes/${id}/shares/${newest?.id ?? ""}`)).statusCode).toBe(204);
    expect((await Promise.all(urls.map(open))).map((answer) => answer.statusCode)).toEqual([200, 410]);
    const old = createHash("sha256").update("old").digest("hex");
    await db.withTransaction({ kind: "system" }, (trx) => sql`insert into quotes.share_links (quote_id, token_hash, channel, created_by_user_id, created_at, expires_at)
      values (${id}, ${old}, 'link', ${owner}, now() - interval '5 days', now() + interval '2 days') on conflict (token_hash) do update set revoked_at = null`.execute(trx));
    expect((await open("http://x/#t=old")).statusCode).toBe(200);
    limits = { default_days: 3, max_days: 4 };
    expect((await open("http://x/#t=old")).json()).toMatchObject({ code: "link_expired" });
    limits = { default_days: 7, max_days: 30 };
    expect((await open("http://x/#t=nothing")).statusCode).toBe(410);
  });

  it("made by staff can be ended by the owner, end with the quote, and are recorded as opened by nobody", async () => {
    const id = await ready();
    const { url } = (await share(staff, id)).json<{ url: string }>();
    expect((await open(url)).statusCode).toBe(200);
    const { rows } = await db.withTransaction({ kind: "system" }, (trx) => sql<{ action_name: string; actor_user_id: string | null }>`select action_name, actor_user_id from platform.audit_log
      where entity_id = ${id} and action_name = 'quote_share_opened' or entity_id in (select document_id::text from platform.documents where quote_id = ${id}) and action_name = 'document.download'`.execute(trx));
    expect(rows).toEqual([{ action_name: "quote_share_opened", actor_user_id: null }]);
    const [link] = (await linksOf(owner, id)).data;
    expect((await call(owner, "DELETE", `/quotes/${id}/shares/${link?.id ?? ""}`)).statusCode).toBe(204);
    expect((await open(url)).statusCode).toBe(410);
    const later = (await share(owner, id)).json<{ url: string }>().url;
    expect((await call(owner, "DELETE", `/quotes/${id}`)).statusCode).toBe(204);
    expect((await open(later)).statusCode).toBe(410);
    const afterHiding = (await share(owner, id)).json<{ url: string }>().url;
    expect((await open(afterHiding)).statusCode).toBe(410);
  });

  it("are limited per address like the public check", async () => {
    checksLeft = 0;
    expect((await open("http://x/#t=nothing")).statusCode).toBe(429);
    checksLeft = Infinity;
  });
});

describe("saving", () => {
  it("refuses an Idempotency-Key other than the client request id with 422 under client_request_id", async () => {
    const response = await app.server.inject({ method: "POST", url: "/api/v1/quotes",
      headers: { host: "localhost:3000", "x-test-user": owner, "idempotency-key": randomUUID() },
      payload: { vehicle_class: "private-car", policy_variant: "comprehensive", as_of: AS_OF,
        inputs: { vehicle_age: "new", zone: "A", fuel: "non-ev", cc_band: 1, insured_value: "500000" },
        source_workspace_id: randomUUID(), source_card_id: randomUUID(), client_request_id: randomUUID() } });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({ code: "validation_failed", errors: { client_request_id: [expect.any(String)] } });
  });
});

describe("the list for staff", () => {
  const list = async (as: string, query = "") => (await call(as, "GET", `/quotes?page[size]=100${query}`)).json<{ data: { id: string; owner?: { full_name: string }; final_premium: string; valid_until: string }[]; meta: { next: string | null } }>();

  it("shows everybody's quotes with who made them; anyone else sees their own alone", async () => {
    const name = `Zed${randomUUID().slice(0, 8)}`;
    const insured = { insured_name: "Asha Rao", vehicle_no: "OD 02 ZZ 9999" };
    const [mine, other] = [await save(owner, insured), await save(stranger)];
    await db.withTransaction({ kind: "system" }, (trx) => sql`update iam.users set full_name = ${name} where user_id = ${owner}`.execute(trx));
    const all = await list(staff);
    expect(all.data.map((row) => row.id)).toEqual(expect.arrayContaining([mine.id, other.id]));
    const own = await list(owner, `&filter[owner]=Test`);
    expect(own.data.map((row) => row.id)).toContain(mine.id);
    expect(own.data.map((row) => row.id)).not.toContain(other.id);
    expect(own.data[0]).not.toHaveProperty("owner");
    expect((await call(staff, "GET", `/quotes/${mine.id}`)).statusCode).toBe(200);
    expect((await call(stranger, "GET", `/quotes/${mine.id}`)).statusCode).toBe(404);
    const byOwner = await list(staff, `&filter[owner]=${name.toLowerCase()}`);
    expect(byOwner.data.find((row) => row.id === mine.id)).toMatchObject({ owner: { full_name: name }, insured_name: "Asha Rao", vehicle_no: "OD02ZZ9999", valid_until: "2027-01-05" });
    expect(byOwner.data.every((row) => row.owner?.full_name === name)).toBe(true);
    expect((await list(staff, `&filter[mine]=true`)).data.map((row) => row.id)).not.toContain(mine.id);
    expect((await list(staff, `&filter[q]=${mine.id.slice(-8)}`)).data.map((row) => row.id)).toEqual([mine.id]);
    expect((await list(staff, `&filter[owner]=${name}&filter[premium_min]=${mine.final_premium}&filter[premium_max]=${mine.final_premium}&filter[validity]=valid`)).data.map((row) => row.id)).toContain(mine.id);
    expect((await list(staff, `&filter[owner]=${name}&filter[validity]=expired`)).data).toEqual([]);
    expect((await list(staff, `&filter[owner]=nobody-is-called-this`)).data).toEqual([]);
    expect((await call(staff, "GET", "/quotes?filter[premium_min]=abc")).statusCode).toBe(422);
    for (const query of ["filter[vehicle_class]=spaceship", "filter[cover_type]=everything", "filter[q]=%20%20"]) {
      expect((await call(staff, "GET", `/quotes?${query}`)).statusCode, query).toBe(422);
    }
    expect((await list(staff, "&filter[vehicle_class]=private-car&filter[cover_type]=comprehensive")).data.map((row) => row.id)).toEqual(expect.arrayContaining([mine.id]));
    const forged = Buffer.from(JSON.stringify({ value: "1", id: mine.id })).toString("base64url");
    for (const sort of ["-created_at", "final_premium"]) expect((await call(staff, "GET", `/quotes?sort=${sort}&page[after]=${forged}`)).statusCode).toBe(400);
  });

  it("pages in each order without losing or repeating a quote", async () => {
    for (const sum of ["300000", "700000", "500000", "500000"]) await save(partner, { inputs: { vehicle_age: "new", zone: "A", fuel: "non-ev", cc_band: 1, insured_value: sum } });
    for (const sort of ["-created_at", "created_at", "-final_premium", "final_premium"]) {
      const whole = (await list(partner, `&sort=${sort}`)).data;
      const seen: string[] = [];
      let after = "";
      do {
        const page = (await call(partner, "GET", `/quotes?page[size]=1&sort=${sort}${after}`)).json<{ data: { id: string }[]; meta: { next: string | null } }>();
        seen.push(...page.data.map((row) => row.id));
        after = page.meta.next === null ? "" : `&page[after]=${page.meta.next}`;
      } while (after !== "");
      expect(seen, sort).toEqual(whole.map((row) => row.id));
      if (sort.endsWith("final_premium")) expect(whole.map((row) => Number(row.final_premium))).toEqual(whole.map((row) => Number(row.final_premium)).sort((a, b) => (sort.startsWith("-") ? b - a : a - b)));
    }
  });
});

describe("the public check", () => {
  const check = (token: string) => call(undefined, "GET", `/quotes/verify?t=${encodeURIComponent(token)}`);

  it("is 404 while the setting is off", async () => {
    const quote = await save(owner);
    expect((await check(issueVerifyToken(crypto, quote.id, "2027-01-05"))).statusCode).toBe(404);
  });

  it("confirms the printed code without naming anyone", async () => {
    qrEnabled = true;
    const quote = await save(owner, { insured_name: "Asha Rao", vehicle_no: "OD02AB1234" });
    await render(quote.id);
    expect(pages.at(-1)).toContain("<svg");
    const answer = await check(issueVerifyToken(crypto, quote.id, "2027-01-05"));
    expect(answer.json()).toEqual({ valid: true, expired: false, quote_date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), valid_until: "2027-01-05",
      vehicle_class: "private-car", rate_card_checksum: expect.stringMatching(/^[0-9a-f]{64}$/), final_premium: quote.final_premium });
    expect(answer.body).not.toMatch(/Asha|OD02/);
  });

  it("reports a passed validity date, and refuses changed, foreign and unknown tokens alike", async () => {
    qrEnabled = true;
    const quote = await save(owner);
    expect((await check(issueVerifyToken(crypto, quote.id, "2026-01-01"))).json()).toMatchObject({ valid: true, expired: true });
    const good = issueVerifyToken(crypto, quote.id, "2027-01-05");
    const later = [Buffer.from(`quote:${quote.id}:2099-01-05`).toString("base64url"), ...good.split(".").slice(1)].join(".");
    // A whole character inside the signature: the last one carries only four bits, so swapping it may decode the same.
    const at = good.length - 5;
    const changed = `${good.slice(0, at)}${good[at] === "A" ? "B" : "A"}${good.slice(at + 1)}`;
    const download = crypto.signToken(JSON.stringify({ k: "documents/x" }), new Date(Date.now() + 60_000));
    for (const token of [later, changed, download, "nonsense", issueVerifyToken(crypto, randomUUID(), "2027-01-05")]) {
      const answer = await check(token);
      expect([answer.statusCode, answer.json()]).toEqual([200, { valid: false }]);
    }
  });

  it("limits how often one address may ask", async () => {
    qrEnabled = true;
    checksLeft = 1;
    expect((await check("nonsense")).statusCode).toBe(200);
    const refused = await check("nonsense");
    expect([refused.statusCode, refused.headers["retry-after"]]).toEqual([429, "42"]);
  });
});

describe("retention", () => {
  it("forgets the insured two years after the quote and keeps the quote", async () => {
    const quote = await save(owner, { insured_name: "Asha Rao" });
    const kept = async () => db.withTransaction({ kind: "system" }, async (trx) =>
      (await trx.selectFrom("quotes.subjects").select("quote_id").where("quote_id", "=", quote.id).execute()).length);
    const inYears = (years: number) => new Date(Date.now() + years * 366 * 86_400_000);
    await quoteSubjectsPurger(db).run(inYears(1));
    expect(await kept()).toBe(1);
    await quoteSubjectsPurger(db).run(inYears(2));
    expect(await kept()).toBe(0);
    expect((await call(owner, "GET", `/quotes/${quote.id}`)).statusCode).toBe(200);
  });
});

describe("IAM-10 ports", () => {
  it("anonymising the owner deletes the subjects of their quotes under their own actor and keeps the quotes", async () => {
    const [mine, theirs] = [await save(owner, { insured_name: "Asha Rao", vehicle_no: "od 02 ab 1234" }), await save(stranger, { insured_name: "Bina Das" })];
    const as = principals.get(owner) as Principal;
    const result = await db.withTransaction(toActor(as), (trx) => quoteAnonymiser().anonymise(trx, owner));
    expect(result).toEqual({ retained: [] });
    const left = await db.withTransaction({ kind: "system" }, async (trx) => ({
      subjects: (await trx.selectFrom("quotes.subjects").select("quote_id").where("quote_id", "in", [mine.id, theirs.id]).execute()).map((row) => row.quote_id),
      quotes: (await trx.selectFrom("quotes.quotes").select("quote_id").where("quote_id", "=", mine.id).execute()).length,
    }));
    expect(left).toEqual({ subjects: [theirs.id], quotes: 1 });
  });

  it("exports the owner's quotes with their subjects and nobody else's", async () => {
    const exportOwner = await person(["agent"]);
    const mine = await save(exportOwner, { insured_name: "Asha Rao", vehicle_no: "od 02 ab 1234" });
    await save(stranger, { insured_name: "Bina Das" });
    const exported = await quoteExporter(db).export(exportOwner);
    expect(exported).toEqual({ quotes: [expect.objectContaining({ quote_id: mine.id, insured_name: "Asha Rao", vehicle_registration_number: "OD02AB1234", final_premium_amount: mine.final_premium })] });
    expect(JSON.stringify(exported)).not.toContain("Bina Das");
  });
});
