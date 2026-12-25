// AP-16 events (specs/16 "## AP-16", LLD tests): no delivery after rollback; duplicate delivery
// harmless; unknown event name is a type error. Plus the LLD behaviour the tests lean on: one job
// per subscriber through the caller's transaction (behaviour 1), the catalogue of doc 14 §5
// (behaviour 2), payloads validated when published (behaviour 3).
//
// Two parts:
//  - with a recording fake of the AP-08 Jobs interface: what publish hands to enqueue and what a
//    subscriber queue's handler does with a delivered job, delivered once or twice;
//  - against the migrated dev database and the real AP-08 (web role, no workers): a job row in
//    pgboss exists only when the publisher commits. These run in the dev box, never on a host;
//    DATABASE_URL is the connection the dev stack injects, switched to calc_app at connection
//    start as in the AP-02 tests (confirm: the specs do not say how a test reaches the database
//    as calc_app). The subscriber queue of this file has a fixed name, so repeated runs reuse it;
//    the job rows a committed test writes are deleted by that test.
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";
import { loadConfig } from "../config/index.js";
import type { Config } from "../config/index.js";
import { createDb } from "../db/index.js";
import type { Actor, Database, Db } from "../db/index.js";
import { createJobs } from "../jobs/index.js";
import type { JobContext, Jobs, QueueDef } from "../jobs/index.js";
import { DOMAIN_EVENT_NAMES, EVENT_SCHEMAS, EventsError, createEvents } from "./index.js";
import type { DomainEvent, DomainEventName, EventOf, Events } from "./index.js";

const POLICY_ID = "0193a1b2-c3d4-7e5f-8a6b-0123456789ab";
const PARTNER_ID = "0193a1b2-c3d4-7e5f-8a6b-ba9876543210";
const BATCH_ID = "0193a1b2-c3d4-7e5f-8a6b-00000000b001";
const SYSTEM: Actor = { kind: "system" };

/** Doc 14 §5, in its order. */
const CATALOGUE = [
  "PartnerCreated",
  "PartnerKycVerified",
  "PartnerStatusChanged",
  "PolicyBooked",
  "PolicyEdited",
  "PolicyCancelled",
  "CommissionComputed",
  "CommissionRuleChanged",
  "PayoutBatchApproved",
  "PayoutPaid",
  "PayoutReversed",
  "QuoteSaved",
  "RateCardPublished",
  "GuidelinePublished",
  "InsurerOverridePublished",
  "UserDisabled",
  "UserRolesChanged",
  "UserAnonymised",
  "DocumentScanned",
] as const;

const BOOKED: DomainEvent = { name: "PolicyBooked", policyId: POLICY_ID, partnerId: PARTNER_ID };

// --- a recording fake of the AP-08 interface -------------------------------------------------

interface Enqueued {
  trx: Db | null;
  queue: string;
  payload: { eventId: string; event: DomainEvent };
}

function fakeJobs(): { jobs: Jobs; defs: Map<string, QueueDef<object>>; enqueued: Enqueued[] } {
  const defs = new Map<string, QueueDef<object>>();
  const enqueued: Enqueued[] = [];
  const jobs = {
    defineQueue<P extends object>(def: QueueDef<P>): QueueDef<P> {
      if (defs.has(def.name)) throw new Error(`queue ${def.name} defined twice`);
      defs.set(def.name, def as unknown as QueueDef<object>);
      return def;
    },
    async enqueue<P extends object>(trx: Db | null, queue: QueueDef<P>, payload: P): Promise<string> {
      // As AP-08 does: the payload must match the queue's schema.
      const parsed = queue.schema.safeParse(payload);
      if (!parsed.success) throw new Error(`payload invalid for ${queue.name}`);
      enqueued.push({ trx, queue: queue.name, payload: parsed.data as unknown as Enqueued["payload"] });
      return randomUUID();
    },
  } as unknown as Jobs;
  return { jobs, defs, enqueued };
}

/** A stand-in for the caller's transaction: publish must hand this very object to enqueue. */
const CALLER_TRX = Object.freeze({ caller: "trx" }) as unknown as Db;

function jobContext(jobId: string, queue: string, retryCount: number): JobContext {
  return {
    jobId,
    queue,
    retryCount,
    signal: new AbortController().signal,
    actor: SYSTEM,
    withTransaction: () => Promise.reject(new Error("not used by these handlers")),
    logger: {} as JobContext["logger"],
  };
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

describe("AP-16 catalogue (behaviour 2)", () => {
  it("is exactly the event list of doc 14 §5", () => {
    expect([...DOMAIN_EVENT_NAMES].sort()).toEqual([...CATALOGUE].sort());
    expectTypeOf<DomainEventName>().toEqualTypeOf<(typeof CATALOGUE)[number]>();
  });

  it("PayoutReversed carries the batch, the partner and the amount as a decimal string (doc 18 COM-05 behaviour 9)", () => {
    const event = { name: "PayoutReversed", batchId: BATCH_ID, partnerId: PARTNER_ID, amount: "12500.50" } as const;
    expectTypeOf(event).toExtend<EventOf<"PayoutReversed">>();
    expect(EVENT_SCHEMAS.PayoutReversed.safeParse(event).success).toBe(true);
    // money never as a float (doc 05 §0)
    expect(EVENT_SCHEMAS.PayoutReversed.safeParse({ ...event, amount: 12500.5 }).success).toBe(false);
  });
});

describe("AP-16 unknown event name is a type error", () => {
  it("does not type-check, and is refused at run time as well", async () => {
    const { jobs, defs, enqueued } = fakeJobs();
    const events = createEvents(jobs);

    // @ts-expect-error "PolicyDeleted" is not in the catalogue
    const unknown: DomainEvent = { name: "PolicyDeleted", policyId: POLICY_ID };
    expect(await caught(events.publish(CALLER_TRX, unknown))).toBeInstanceOf(EventsError);

    // @ts-expect-error "PolicyDeleted" is not in the catalogue
    expect(() => events.subscribe("PolicyDeleted", "TEST.handler", async () => undefined)).toThrow(EventsError);

    // A known name with the payload of another event is a type error too.
    // @ts-expect-error PolicyBooked has no batchId and needs partnerId
    const wrong: DomainEvent = { name: "PolicyBooked", policyId: POLICY_ID, batchId: BATCH_ID };
    expect(await caught(events.publish(CALLER_TRX, wrong))).toBeInstanceOf(EventsError);

    // The handler is typed by the event it subscribes to.
    events.subscribe("PolicyBooked", "TEST.typed", async (event) => {
      expectTypeOf(event).toEqualTypeOf<EventOf<"PolicyBooked">>();
      // @ts-expect-error a PolicyBooked event has no batchId
      void event.batchId;
    });

    expect(defs.size).toBe(1);
    expect(enqueued).toEqual([]);
  });
});

describe("AP-16 publish (behaviour 1, 3)", () => {
  it("enqueues one job per subscriber through the caller's transaction, all with one event id", async () => {
    const { jobs, defs, enqueued } = fakeJobs();
    const events = createEvents(jobs);
    events.subscribe("PolicyBooked", "COM-04.accrue", async () => undefined);
    events.subscribe("PolicyBooked", "AP-13.notify", async () => undefined);
    events.subscribe("PolicyCancelled", "COM-04.reverse", async () => undefined);

    const eventId = await events.publish(CALLER_TRX, BOOKED);

    expect(enqueued.map((job) => job.queue).sort()).toEqual(["events.PolicyBooked.AP-13.notify", "events.PolicyBooked.COM-04.accrue"]);
    for (const job of enqueued) {
      expect(job.trx).toBe(CALLER_TRX);
      expect(job.payload).toEqual({ eventId, event: BOOKED });
    }
    // each subscriber retries and dead-letters on its own queue
    const deadLetters = [...defs.values()].map((def) => def.deadLetter);
    expect(new Set(deadLetters).size).toBe(defs.size);
  });

  it("enqueues nothing for an event without subscribers, and still returns an event id", async () => {
    const { jobs, enqueued } = fakeJobs();
    const events = createEvents(jobs);
    const eventId = await events.publish(CALLER_TRX, { name: "CommissionRuleChanged", ruleId: POLICY_ID, seriesId: PARTNER_ID });
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(enqueued).toEqual([]);
  });

  it("refuses an invalid payload, so the publisher's transaction rolls back", async () => {
    const { jobs, enqueued } = fakeJobs();
    const events = createEvents(jobs);
    events.subscribe("PolicyBooked", "COM-04.accrue", async () => undefined);
    const invalid = { name: "PolicyBooked", policyId: "not-a-uuid", partnerId: PARTNER_ID } as DomainEvent;
    expect(await caught(events.publish(CALLER_TRX, invalid))).toBeInstanceOf(EventsError);
    expect(enqueued).toEqual([]);
  });

  it("refuses the same handler name twice for one event", () => {
    const { jobs } = fakeJobs();
    const events = createEvents(jobs);
    events.subscribe("QuoteSaved", "QUO-03.render", async () => undefined);
    expect(() => events.subscribe("QuoteSaved", "QUO-03.render", async () => undefined)).toThrow(EventsError);
  });
});

describe("AP-16 duplicate delivery harmless (behaviour 4)", () => {
  it("a redelivered job reaches the handler with the same event id, so a handler keyed on it acts once", async () => {
    const { jobs, defs, enqueued } = fakeJobs();
    const events = createEvents(jobs);

    // The pattern behaviour 4 asks of every handler: idempotent on eventId.
    const done = new Set<string>();
    const effects: string[] = [];
    const seen: Array<{ eventId: string; policyId: string }> = [];
    events.subscribe("PolicyBooked", "COM-04.accrue", async (event, eventId) => {
      seen.push({ eventId, policyId: event.policyId });
      if (done.has(eventId)) return;
      done.add(eventId);
      effects.push(`accrual for ${event.policyId}`);
    });

    const eventId = await events.publish(CALLER_TRX, BOOKED);
    const job = enqueued[0];
    const def = defs.get("events.PolicyBooked.COM-04.accrue");
    if (job === undefined || def === undefined) throw new Error("no job enqueued");

    // At-least-once: the same job delivered twice (a retry after a lost acknowledgement), and as
    // a second job with a new job id (a redrive from the dead-letter queue).
    await def.handler(job.payload, jobContext(randomUUID(), def.name, 0));
    await def.handler(job.payload, jobContext(randomUUID(), def.name, 1));
    await def.handler(job.payload, jobContext(randomUUID(), def.name, 0));

    expect(seen).toEqual([
      { eventId, policyId: POLICY_ID },
      { eventId, policyId: POLICY_ID },
      { eventId, policyId: POLICY_ID },
    ]);
    expect(effects).toEqual([`accrual for ${POLICY_ID}`]);
  });

  it("two publishes of the same facts are two events with different ids", async () => {
    const { jobs, enqueued } = fakeJobs();
    const events = createEvents(jobs);
    events.subscribe("PolicyBooked", "COM-04.accrue", async () => undefined);
    const first = await events.publish(CALLER_TRX, BOOKED);
    const second = await events.publish(CALLER_TRX, BOOKED);
    expect(first).not.toBe(second);
    expect(enqueued.map((job) => job.payload.eventId)).toEqual([first, second]);
  });

  it("a handler failure reaches AP-08, which retries and dead-letters (LLD Errors)", async () => {
    const { jobs, defs, enqueued } = fakeJobs();
    const events = createEvents(jobs);
    events.subscribe("PayoutReversed", "COM-04.adjust", async () => {
      throw new Error("handler failed");
    });
    await events.publish(CALLER_TRX, { name: "PayoutReversed", batchId: BATCH_ID, partnerId: PARTNER_ID, amount: "100.00" });
    const def = defs.get("events.PayoutReversed.COM-04.adjust");
    const job = enqueued[0];
    if (job === undefined || def === undefined) throw new Error("no job enqueued");
    expect(def.retryLimit).toBeGreaterThan(0);
    expect(def.deadLetter).not.toBe(def.name);
    expect(await caught(def.handler(job.payload, jobContext(randomUUID(), def.name, 0)))).toBeInstanceOf(Error);
  });
});

// --- against the dev database and the real AP-08 ---------------------------------------------

/** The URL as given when it already logs in as `role`, else with a role switch at connection start. */
function urlAs(url: string, role: string): string {
  const parsed = new URL(url);
  const user = parsed.searchParams.getAll("user").at(-1) ?? decodeURIComponent(parsed.username);
  if (user === role) return url;
  parsed.searchParams.set("options", `-crole=${role}`);
  return parsed.toString();
}

/** A Config whose `db` part points at the test database; every other value is a made-up fixture. */
function testConfig(): Config {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === "") {
    throw new Error("AP-16 events tests need DATABASE_URL (the migrated dev database); run them in the dev box");
  }
  const readonlyUrl = process.env.DATABASE_READONLY_URL;
  return loadConfig({
    NODE_ENV: "development",
    HTTP_HOST: "127.0.0.1",
    HTTP_PORT: "3000",
    PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: urlAs(url, "calc_app"),
    DATABASE_READONLY_URL: readonlyUrl !== undefined && readonlyUrl !== "" ? readonlyUrl : urlAs(url, "calc_readonly"),
    DATABASE_POOL_MAX: "2",
    CRYPTO_PEPPER: "pepper-fixture-0a1b2c3d4e5f",
    KEY_DRIVER: "file",
    KEY_REF: "/run/keys/kek.json",
    KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs",
    STORAGE_FS_ROOT: "/var/lib/calc/objects",
    OTP_DRIVER: "console",
    EMAIL_DRIVER: "console",
  });
}

const DB_HANDLER = "ap16-test.rollback";
const DB_QUEUE = `events.PolicyBooked.${DB_HANDLER}`;

describe("AP-16 no delivery after rollback (behaviour 1, dev database)", () => {
  let db: Database;
  let jobs: Jobs;
  let events: Events;

  beforeAll(async () => {
    const config = testConfig();
    db = createDb(config);
    jobs = createJobs(config, db, "web");
    events = createEvents(jobs);
    // Never run here: the web role starts no workers, so a job row stays queued for the test.
    events.subscribe("PolicyBooked", DB_HANDLER, async () => undefined);
    await jobs.start();
  });

  afterAll(async () => {
    await jobs?.stop();
    await db?.close();
  });

  async function jobRows(eventId: string): Promise<number> {
    return db.withTransaction(SYSTEM, async (trx) => {
      const result = await sql<{ n: string }>`
        select count(*)::text as n from pgboss.job where name = ${DB_QUEUE} and data->>'eventId' = ${eventId}`.execute(trx);
      return Number(result.rows[0]?.n ?? "0");
    });
  }

  it("writes no job when the publisher rolls back", async () => {
    let eventId: string | undefined;
    const rollback = new Error("the publisher's change failed");
    const error = await caught(
      db.withTransaction(SYSTEM, async (trx) => {
        eventId = await events.publish(trx, BOOKED);
        throw rollback;
      }),
    );
    expect(error).toBe(rollback);
    if (eventId === undefined) throw new Error("publish did not run");
    expect(await jobRows(eventId)).toBe(0);
  });

  it("writes the job when the publisher commits", async () => {
    let eventId: string | undefined;
    try {
      await db.withTransaction(SYSTEM, async (trx) => {
        eventId = await events.publish(trx, BOOKED);
      });
      if (eventId === undefined) throw new Error("publish did not run");
      expect(await jobRows(eventId)).toBe(1);
    } finally {
      if (eventId !== undefined) {
        const id = eventId;
        await db.withTransaction(SYSTEM, (trx) => sql`delete from pgboss.job where name = ${DB_QUEUE} and data->>'eventId' = ${id}`.execute(trx));
      }
    }
  });
});
