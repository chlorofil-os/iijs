/**
 * AP-00 wiring of POL-04 (AI-1) against the migrated and seeded dev database: a policy file stored through AP-10,
 * scanned, read by a stub pdfprep sidecar (a local HTTP server), masked, sent to a stub model (the SDK client over a
 * fake fetch) and returned as a draft. Routes, guard, documents, booking and row level security are the real ones;
 * the AI-1 flags are a stub of AP-11, so no shared setting is switched on. Every value below is a made-up fixture.
 */
import { randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUsers } from "../iam/users/index.js";
import { createPartners } from "../partners/partners/index.js";
import { createAccessGuard, toActor } from "../platform/authz/index.js";
import type { Principal, RoleName } from "../platform/authz/index.js";
import { loadConfig } from "../platform/config/index.js";
import { createCrypto } from "../platform/crypto/index.js";
import { createDb } from "../platform/db/index.js";
import type { Database } from "../platform/db/index.js";
import { createDocuments, devPassScanner } from "../platform/documents/index.js";
import type { Documents } from "../platform/documents/index.js";
import type { Events } from "../platform/events/index.js";
import { createApp } from "../platform/http/index.js";
import type { App } from "../platform/http/index.js";
import { SYSTEM_ACTOR } from "../platform/jobs/index.js";
import type { JobContext, Jobs } from "../platform/jobs/index.js";
import type { Fields, Logger } from "../platform/observability/index.js";
import { createSettings } from "../platform/settings/index.js";
import type { SettingDef, Settings } from "../platform/settings/index.js";
import { createStorage } from "../platform/storage/index.js";
import { bookingRoutes, createBooking, policyDocumentPolicy } from "../policies/booking/index.js";
import type { BookingRulesInForce } from "../policies/booking/index.js";
import { verhoeffCheckDigit } from "../policies/policy-extraction/index.js";
import type { BookingDraft } from "../policies/policy-extraction/index.js";
import { buildExtraction } from "./extraction.js";
import type { PlatformUnits } from "./platform.js";

const AADHAAR = "23456789012" + verhoeffCheckDigit("23456789012");
const PAN = "ABCPE1234F";
const PDF = "%PDF-1.4\n%fixture policy schedule\n";

const principals = new Map<string, Principal>();
const queued: { queue: string; payload: object }[] = [];
const users = createUsers();
const lines: { msg: string; fields: Fields }[] = [];
const flags = { ai: true, extraction: true };
let pages: { status: number; body: unknown } = { status: 200, body: { pages: [] } };
const sidecarBodies: string[] = [];
let modelAnswer: { status: number; text: string } = { status: 200, text: "{}" };
const modelBodies: string[] = [];
let sidecar: Server;
let db: Database;
let app: App;
let documents: Documents;
let extraction: ReturnType<typeof buildExtraction>;
let insurer: { insurer_id: string; insurer_name: string; slug: string };
let ops: string;
let otherOps: string;
let finance: string;
let partner: { id: string; userId: string };

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}
const system = <T>(fn: Parameters<Database["withTransaction"]>[1]) => db.withTransaction({ kind: "system" }, fn) as Promise<T>;
const sqlAs = (text: string) => system((trx) => sql.raw(text).execute(trx));
const call = (as: string, method: "GET" | "POST", url: string, payload?: object) =>
  app.server.inject({ method, url: `/api/v1${url}`, headers: { host: "localhost:3000", "x-test-user": as }, ...(payload === undefined ? {} : { payload }) });
const codeOf = (answer: { json: () => unknown }) => (answer.json() as { code?: string }).code;

const logger: Logger = (() => {
  const make = (bound: Fields): Logger => ({
    info: (msg, fields) => lines.push({ msg, fields: { ...bound, ...fields } }), warn: (msg, fields) => lines.push({ msg, fields: { ...bound, ...fields } }),
    error: (msg, fields) => lines.push({ msg, fields: { ...bound, ...fields } }), child: (fields) => make({ ...bound, ...fields }),
  });
  return make({});
})();
const context: JobContext = {
  jobId: "job-fixture", queue: "policies.extract", retryCount: 0, signal: new AbortController().signal, actor: SYSTEM_ACTOR,
  withTransaction: (fn) => db.withTransaction({ kind: "system" }, fn), logger,
};

function modelFetch() {
  return async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    modelBodies.push(String(init?.body));
    if (modelAnswer.status !== 200) {
      return new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "fixture upstream error" } }), { status: modelAnswer.status, headers: { "content-type": "application/json" } });
    }
    const events: [string, unknown][] = [
      ["message_start", { type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", model: "fixture-capable", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: modelAnswer.text } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } }],
      ["message_stop", { type: "message_stop" }],
    ];
    return new Response(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}

async function person(roles: RoleName[]): Promise<string> {
  const { userId } = await system<{ userId: string }>((trx) => users.createUser(trx, { fullName: "Test person", status: "active", roles, mobile: `9${String(randomInt(1e8, 1e9))}` }));
  principals.set(userId, { userId, roles } as unknown as Principal);
  return userId;
}

/** A booked policy with one stored file; scanned clean unless asked not to. */
async function policyFile(type: "current_policy" | "rc" = "current_policy", scan = true): Promise<string> {
  const booked = await call(ops, "POST", "/policies", {
    partner_id: partner.id, insurer_id: insurer.insurer_id, insurer_policy_number: `POL/${randomUUID().slice(0, 13).toUpperCase()}`, line_of_business: "motor",
    net_premium_amount: "10000.75", policy_start_on: "2026-12-01", policy_end_on: "2027-11-30", policyholder: { full_name: "Asha Rao", mobile_number: `9${String(randomInt(1e8, 1e9))}` },
    motor: { cover_type: "comprehensive", vehicle_class_code: "private-car", fuel_type: "petrol", vehicle_registration_number: "OD02AB1234", vehicle_make: "Maruti", vehicle_model: "Swift",
      seat_count: 5, engine_capacity_cc: 1197, own_damage_premium_amount: "7000.50", third_party_premium_amount: "3000.25" },
  });
  expect(booked.statusCode, booked.body).toBe(201);
  const policyId = booked.json<{ policy_id: string }>().policy_id;
  const principal = principals.get(ops) as Principal;
  const ref = await db.withTransaction(toActor(principal), (trx) => documents.upload(trx, principal, { policyId }, type, { bytes: new TextEncoder().encode(PDF) }));
  if (scan) await documents.scanQueue.handler({ documentId: ref.document_id }, context);
  return ref.document_id;
}

/** Starts an extraction as `as`, runs its job, and answers the draft route. */
async function extract(documentId: string, as = ops) {
  const started = await call(as, "POST", "/extract/policy", { document_id: documentId });
  expect(started.statusCode, started.body).toBe(202);
  const jobId = started.json<{ job_id: string }>().job_id;
  expect((await call(as, "GET", `/extract/policy/${jobId}`)).json()).toEqual({ state: "pending" });
  const job = queued.find((item) => item.queue === "policies.extract" && (item.payload as { extractionId: string }).extractionId === jobId);
  await extraction.queue.handler(job?.payload as never, context);
  return { jobId, answer: await call(as, "GET", `/extract/policy/${jobId}`) };
}

const field = (value: string | null, page: number | null = 1) => ({ value, page });
function answerWith(values: Record<string, string>): string {
  const names = ["insurer_name", "insurer_policy_number", "line_of_business", "policy_start_on", "policy_end_on", "issued_on", "net_premium_amount", "own_damage_premium_amount",
    "third_party_premium_amount", "cover_type", "vehicle_class", "fuel_type", "vehicle_registration_number", "vehicle_make", "vehicle_model", "policyholder_name", "policyholder_mobile"];
  return JSON.stringify({
    value: Object.fromEntries(names.map((name) => [name, values[name] === undefined ? field(null, null) : field(values[name] ?? null)])),
    confidence: Object.keys(values).map((name) => ({ field: name, confidence: 0.9 })),
  });
}

beforeAll(async () => {
  sidecar = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      sidecarBodies.push(Buffer.concat(chunks).toString("latin1"));
      response.writeHead(pages.status, { "content-type": "application/json" });
      response.end(JSON.stringify(pages.body));
    });
  });
  await new Promise<void>((resolve) => sidecar.listen(0, "127.0.0.1", resolve));
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp/calc-v2-extraction-tests", OTP_DRIVER: "console", EMAIL_DRIVER: "console",
    LLM_DRIVER: "claude", ANTHROPIC_API_KEY: "fixture-key", LLM_MODEL_FAST: "fixture-fast", LLM_MODEL_CAPABLE: "fixture-capable",
    PDFPREP_ADDRESS: `127.0.0.1:${String((sidecar.address() as AddressInfo).port)}`,
  });
  db = createDb(config);
  const jobs = {
    defineQueue: (def: unknown) => def, schedule: () => undefined,
    enqueue: async (_trx: unknown, queue: { name: string }, payload: object) => { queued.push({ queue: queue.name, payload }); return randomUUID(); },
    latestState: async () => "pending",
  } as unknown as Jobs;
  const events = { publish: async () => randomUUID(), subscribe: () => undefined } as unknown as Events;
  const storage = createStorage(config, createCrypto(config));
  documents = createDocuments({ db, jobs, storage, events });
  documents.registerOwnerPolicy("policy", policyDocumentPolicy);
  documents.registerScanner(devPassScanner);
  const real = createSettings(db);
  const settings = {
    ...real,
    getSetting: async (def: SettingDef<unknown, unknown>) => {
      if (def.key === "features.flags") return { idv_helper: false, quote_conversion: false, renewal_reminders: false, ai_features: flags.ai };
      if (def.key === "ai.policy_extraction") return flags.extraction;
      return real.getSetting(def);
    },
  } as unknown as Settings;
  const partners = createPartners({ users, events, settings: real, kycGates: async () => ({ pan: true, bank: true, authority_to_solicit: true }) });
  const booking = createBooking({ partners, events });
  const rules: BookingRulesInForce = { selfBooking: true, cutAndPay: false, quoteConversion: false, quoteValidityDays: 15 } as BookingRulesInForce;
  extraction = buildExtraction(config, { db, jobs, storage, documents, settings } as unknown as PlatformUnits, partners,
    { llm: { client: new Anthropic({ apiKey: "fixture-key", maxRetries: 0, fetch: modelFetch() }), log: logger } });
  app = await createApp({
    config, csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async (request) => principals.get(String(request.headers["x-test-user"])) ?? null), stepUp: () => async () => undefined },
  });
  app.register("/api/v1", [...bookingRoutes({ db, booking, partners, documents, rulesInForce: async () => rules }), ...extraction.routes]);
  await app.server.ready();
  for (const name of ["policies", "extraction"]) await sqlAs(`update platform.module_access set enabled = array_append(enabled, '${name}') where not '${name}' = any (enabled)`);
  insurer = (await system<{ rows: typeof insurer[] }>((trx) => sql`select insurer_id, insurer_name, slug from catalog.insurers where is_active and lines_of_business @> array['motor'] order by slug limit 1`.execute(trx))).rows[0] ?? insurer;
  [ops, otherOps, finance] = [await person(["operations"]), await person(["operations"]), await person(["finance"])];
  const partnerUser = await person(["partner"]);
  const { rows } = await system<{ rows: { partner_id: string }[] }>((trx) => sql`insert into partners.partners (user_id, partner_type, status) values (${partnerUser}, 'dealer', 'active') returning partner_id`.execute(trx));
  partner = { id: rows[0]?.partner_id ?? "", userId: partnerUser };
  principals.set(partnerUser, { userId: partnerUser, roles: ["partner"], partnerId: partner.id } as unknown as Principal);
});
beforeEach(() => {
  flags.ai = true;
  flags.extraction = true;
  modelAnswer = { status: 200, text: "{}" };
  modelBodies.length = 0;
  sidecarBodies.length = 0;
  lines.length = 0;
});
afterAll(async () => {
  await app.server.close();
  await db.close();
  sidecar.closeAllConnections();
  await new Promise<void>((resolve) => sidecar.close(() => resolve()));
});

describe("POL-04 policy extraction, end to end with a stub sidecar and model", () => {
  it("reads a stored, scanned policy file into a draft from masked text only", async () => {
    const documentId = await policyFile();
    pages = { status: 200, body: { pages: [
      { text: `${insurer.insurer_name}\nPolicy No OG-26-1801-0001 (ref 2301003112345678)\nMobile 9876543210\nPeriod 01/12/2026 to 30/11/2027\nInsured Asha Rao, PAN ${PAN}, Aadhaar ${AADHAAR}` },
      { text: "Net Premium Rs. 10,000.75\nOD 7,000.50  TP 3,000.25\nNominee: Ravi Kumar (Son)" },
    ] } };
    modelAnswer = { status: 200, text: answerWith({ insurer_name: insurer.insurer_name, insurer_policy_number: "OG-26-1801-0001", line_of_business: "Motor", policy_start_on: "01/12/2026",
      policy_end_on: "30/11/2027", net_premium_amount: "Rs. 10,000.75", own_damage_premium_amount: "7,000.50", third_party_premium_amount: "3,000.25", cover_type: "Package",
      policyholder_name: `Asha Rao ${PAN}`, policyholder_mobile: "98765 43210" }) };
    const { jobId, answer } = await extract(documentId);

    expect(answer.statusCode, answer.body).toBe(200);
    const { state, draft } = answer.json<{ state: string; draft: BookingDraft }>();
    expect(state).toBe("completed");
    expect(draft).toMatchObject({
      insurer_slug: { value: insurer.slug, confidence: "0.90", source_page: 1 }, insurer_policy_number: { value: "OG-26-1801-0001" }, line_of_business: { value: "motor" },
      policy_start_on: { value: "2026-12-01" }, policy_end_on: { value: "2027-11-30" }, net_premium_amount: { value: "10000.75" }, motor: { cover_type: { value: "comprehensive" } },
      policyholder: { full_name: { confidence: "0.00" }, mobile_number: { value: "9876543210" } },
    });
    expect(draft.policyholder.full_name.value).toBeUndefined();
    // The sidecar got the stored file; the model got text blocks only, masked.
    expect(sidecarBodies).toEqual([PDF]);
    const sent = JSON.parse(modelBodies[0] ?? "{}") as { model: string; messages: { content: { type: string }[] }[] };
    expect(sent.model).toBe("fixture-capable");
    expect(sent.messages[0]?.content.every((block) => block.type === "text")).toBe(true);
    for (const secret of [PAN, AADHAAR, "Ravi Kumar", "JVBER"]) expect(modelBodies[0]).not.toContain(secret);
    for (const kept of ["OG-26-1801-0001", "2301003112345678", "9876543210", "Asha Rao"]) expect(modelBodies[0]).toContain(kept);
    // Logs and the audit row hold counts, never a value of the draft.
    expect(JSON.stringify(lines)).not.toMatch(/OG-26-1801-0001|Asha Rao|10000\.75|9876543210/);
    expect(lines.find((line) => line.msg === "policy extraction finished")?.fields).toMatchObject({ outcome: "draft" });
    const audited = await system<{ rows: { action_name: string }[] }>((trx) => sql`select action_name from platform.audit_log where entity_id = ${jobId} order by action_name`.execute(trx));
    expect(audited.rows.map((row) => row.action_name)).toEqual(["policy.extracted", "policy.extraction_requested"]);
    // The draft is the requester's alone.
    expect((await call(otherOps, "GET", `/extract/policy/${jobId}`)).statusCode).toBe(404);
  });

  it("refuses with 403 feature_disabled while AI-1 is off, and sends nothing", async () => {
    const documentId = await policyFile();
    flags.extraction = false;
    const answer = await call(ops, "POST", "/extract/policy", { document_id: documentId });
    expect(answer.statusCode).toBe(403);
    expect(codeOf(answer)).toBe("feature_disabled");
    flags.extraction = true;
    flags.ai = false;
    expect(codeOf(await call(ops, "POST", "/extract/policy", { document_id: documentId }))).toBe("feature_disabled");
    expect(sidecarBodies).toEqual([]);
    expect(modelBodies).toEqual([]);
  });

  it("answers 403 feature_disabled for a job when AI-1 was switched off before it ran", async () => {
    const documentId = await policyFile();
    const started = await call(ops, "POST", "/extract/policy", { document_id: documentId });
    const jobId = started.json<{ job_id: string }>().job_id;
    flags.extraction = false;
    const job = queued.find((item) => (item.payload as { extractionId?: string }).extractionId === jobId);
    await extraction.queue.handler(job?.payload as never, context);
    const answer = await call(ops, "GET", `/extract/policy/${jobId}`);
    expect(answer.statusCode).toBe(403);
    expect(codeOf(answer)).toBe("feature_disabled");
    expect(sidecarBodies).toEqual([]);
    expect(modelBodies).toEqual([]);
  });

  it("answers 409 document_not_scanned for a file not scanned clean yet", async () => {
    const answer = await call(ops, "POST", "/extract/policy", { document_id: await policyFile("current_policy", false) });
    expect(answer.statusCode).toBe(409);
    expect(codeOf(answer)).toBe("document_not_scanned");
  });

  it("reads a policy's own file only, and not for a role the matrix leaves out", async () => {
    expect((await call(ops, "POST", "/extract/policy", { document_id: await policyFile("rc") })).statusCode).toBe(422);
    expect((await call(ops, "POST", "/extract/policy", { document_id: randomUUID() })).statusCode).toBe(404);
    expect((await call(finance, "POST", "/extract/policy", { document_id: randomUUID() })).statusCode).toBe(403);
  });

  it("answers 502 extraction_failed when the model fails upstream", async () => {
    pages = { status: 200, body: { pages: [{ text: "Policy No OG-26-1801-0002" }] } };
    modelAnswer = { status: 500, text: "" };
    const { answer } = await extract(await policyFile());
    expect(answer.statusCode).toBe(502);
    expect(codeOf(answer)).toBe("extraction_failed");
  });

  it("answers 502 extraction_failed when the sidecar cannot read the file, and sends nothing to the model", async () => {
    pages = { status: 422, body: { error: "unreadable" } };
    const { answer } = await extract(await policyFile());
    expect(answer.statusCode).toBe(502);
    expect(codeOf(answer)).toBe("extraction_failed");
    expect(modelBodies).toEqual([]);
  });
});
