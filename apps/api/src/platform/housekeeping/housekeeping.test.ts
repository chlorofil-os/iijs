// AP-20 housekeeping tests (specs/16 "## AP-20", LLD "Tests"):
//  - rows older than the limit are removed, newer ones kept;
//  - a failing purger does not block the rest.
// Housekeeping knows no tables (behaviour 1): the purgers here are owning-unit stand-ins over
// in-memory rows, using the doc 05 §11.1 defaults. AP-08 is faked at its public interface: the
// test records the queues and schedules housekeeping registers and drives their handlers the way
// the AP-08 worker does (a handler that throws is a failed job, retried by AP-08). A job housekeeping
// enqueues (a summary whose write failed) is kept in `enqueued` and run by `drainEnqueued`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor, Db } from "../db/index.js";
import { DEFAULT_RETRY, deadLetterOf } from "../jobs/index.js";
import type { JobContext, Jobs, QueueDef } from "../jobs/index.js";
import type { Logger } from "../observability/index.js";
import { HousekeepingError, RETENTION_DEFAULTS, SUMMARY_QUEUE, createHousekeeping } from "./index.js";
import type { Purger, SweepRecorder, SweepSummary } from "./index.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NOW = new Date("2026-12-23T10:00:00.000Z");
const SYSTEM: Actor = { kind: "system" } as Actor;

interface Scheduled {
  name: string;
  cron: string;
  queue: string;
  payload: object | undefined;
}

let queues: Map<string, QueueDef<object>>;
let schedules: Scheduled[];
let jobs: Jobs;
let summaries: SweepSummary[];
let recorder: SweepRecorder;
let enqueued: { queue: string; payload: object }[];
let enqueueFails: boolean;

const silent: Logger = { info() {}, warn() {}, error() {}, child: () => silent };

function context(queue: string, jobId: string): JobContext {
  return {
    jobId,
    queue,
    retryCount: 0,
    signal: new AbortController().signal,
    actor: SYSTEM,
    withTransaction: async <T>(fn: (trx: Db) => Promise<T>) => fn({} as Db),
    logger: silent,
  };
}

/** One sweep as the AP-08 worker runs it: every scheduled queue's job, each on its own; a throw is a failed job. */
async function sweepAll(): Promise<Map<string, "completed" | "failed">> {
  const outcome = new Map<string, "completed" | "failed">();
  for (const s of schedules) {
    const def = queues.get(s.queue);
    if (def === undefined) throw new Error(`schedule ${s.name} names an undefined queue ${s.queue}`);
    try {
      await def.handler(def.schema.parse(s.payload ?? {}), context(def.name, `job-${def.name}`));
      outcome.set(def.name, "completed");
    } catch {
      outcome.set(def.name, "failed");
    }
  }
  return outcome;
}

/** Runs the jobs housekeeping enqueued, as the AP-08 worker would; a throw leaves the job queued (a retry). */
async function drainEnqueued(): Promise<void> {
  const pending = enqueued;
  enqueued = [];
  for (const job of pending) {
    const def = queues.get(job.queue);
    if (def === undefined) throw new Error(`enqueued on an undefined queue ${job.queue}`);
    try {
      await def.handler(def.schema.parse(job.payload), context(def.name, `job-${def.name}-retry`));
    } catch {
      enqueued.push(job);
    }
  }
}

/** An owning unit's rows: id and the instant its retention clock starts (expiry, revocation, creation). */
interface Row {
  id: string;
  since: Date;
}

/** A stand-in owning-unit purger: deletes its own rows past `limitMs` at `now`, in batches (behaviour 4). */
function tablePurger(name: string, schedule: string, rows: Row[], limitMs: number, batch = 2, failAfterBatches = Infinity): Purger {
  let failuresLeft = failAfterBatches === Infinity ? 0 : 1;
  return {
    name,
    schedule,
    async run(now, onBatch) {
      let purged = 0;
      let batches = 0;
      for (;;) {
        if (batches === failAfterBatches && failuresLeft > 0) {
          failuresLeft -= 1;
          throw new Error("lock timeout");
        }
        const due = rows.filter((r) => now.getTime() - r.since.getTime() > limitMs).slice(0, batch);
        if (due.length === 0) return { purged };
        for (const r of due) rows.splice(rows.indexOf(r), 1);
        purged += due.length;
        batches += 1;
        onBatch?.(due.length);
      }
    },
  };
}

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  queues = new Map();
  schedules = [];
  summaries = [];
  enqueued = [];
  enqueueFails = false;
  recorder = { recordSweep: async (s) => void summaries.push(s) };
  jobs = {
    defineQueue: <P extends object>(def: QueueDef<P>) => {
      if (queues.has(def.name)) throw new Error(`queue ${def.name} defined twice`);
      queues.set(def.name, def as unknown as QueueDef<object>);
      return def;
    },
    schedule: <P extends object>(name: string, cron: string, queue: QueueDef<P>, payload?: P) => {
      schedules.push({ name, cron, queue: queue.name, payload });
    },
    enqueue: async <P extends object>(trx: Db | null, queue: QueueDef<P>, payload: P) => {
      if (trx !== null) throw new Error("housekeeping enqueues outside any transaction");
      if (enqueueFails) throw new Error("queue unavailable");
      enqueued.push({ queue: queue.name, payload: queue.schema.parse(payload) });
      return `job-${enqueued.length}`;
    },
    latestState: async () => null,
    start: async () => {},
    startWorkers: async () => {},
    stop: async () => {},
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AP-20 housekeeping: rows older than the limit removed, newer kept", () => {
  it("challenges are purged 24 h after expiry; younger ones stay", async () => {
    const rows: Row[] = [
      { id: "expired-25h", since: ago(25 * HOUR_MS) },
      { id: "expired-48h", since: ago(48 * HOUR_MS) },
      { id: "expired-30d", since: ago(30 * DAY_MS) },
      { id: "expired-23h", since: ago(23 * HOUR_MS) },
      { id: "expired-1h", since: ago(HOUR_MS) },
    ];
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("iam.challenges", "15 * * * *", rows, RETENTION_DEFAULTS.challengesAfterExpiryHours * HOUR_MS));

    const outcome = await sweepAll();

    expect(outcome.get("housekeeping.sweep.iam.challenges")).toBe("completed");
    expect(rows.map((r) => r.id).sort()).toEqual(["expired-1h", "expired-23h"]);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.purged).toBe(3);
  });

  it("each purger keeps its own limit: throttles 1 h, sessions 90 d, quote subjects 2 y", async () => {
    const throttles: Row[] = [
      { id: "t-old", since: ago(61 * 60 * 1000) },
      { id: "t-new", since: ago(59 * 60 * 1000) },
    ];
    const sessions: Row[] = [
      { id: "s-old", since: ago(91 * DAY_MS) },
      { id: "s-new", since: ago(89 * DAY_MS) },
    ];
    const subjects: Row[] = [
      { id: "q-old", since: new Date("2024-12-22T10:00:00.000Z") },
      { id: "q-new", since: new Date("2024-12-24T10:00:00.000Z") },
    ];
    const twoYearsMs = NOW.getTime() - new Date("2024-12-23T10:00:00.000Z").getTime();
    expect(RETENTION_DEFAULTS.quoteSubjectsYears).toBe(2);

    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("iam.throttles", "5 * * * *", throttles, RETENTION_DEFAULTS.throttlesAfterHours * HOUR_MS));
    housekeeping.registerPurger(tablePurger("iam.sessions", "40 2 * * *", sessions, RETENTION_DEFAULTS.sessionsAfterEndDays * DAY_MS));
    housekeeping.registerPurger(tablePurger("quotes.subjects", "10 3 * * *", subjects, twoYearsMs));

    await sweepAll();

    expect(throttles.map((r) => r.id)).toEqual(["t-new"]);
    expect(sessions.map((r) => r.id)).toEqual(["s-new"]);
    expect(subjects.map((r) => r.id)).toEqual(["q-new"]);
  });

  it("the purger is given the run time as `now`", async () => {
    const seen: Date[] = [];
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger({ name: "probe", schedule: "0 * * * *", run: async (now) => {
        seen.push(now);
        return { purged: 0 };
      },
    });

    await sweepAll();

    expect(seen.map((d) => d.toISOString())).toEqual([NOW.toISOString()]);
  });

  it("a second sweep is idempotent: nothing more is removed and it reports 0", async () => {
    const rows: Row[] = [
      { id: "old", since: ago(2 * DAY_MS) },
      { id: "new", since: ago(HOUR_MS) },
    ];
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("iam.challenges", "15 * * * *", rows, RETENTION_DEFAULTS.challengesAfterExpiryHours * HOUR_MS));

    await sweepAll();
    await sweepAll();

    expect(rows.map((r) => r.id)).toEqual(["new"]);
    expect(summaries.map((s) => s.purged)).toEqual([1, 0]);
  });

  it("the retention defaults are those of doc 05 §11.1", () => {
    expect(RETENTION_DEFAULTS).toEqual({
      challengesAfterExpiryHours: 24,
      throttlesAfterHours: 1,
      sessionsAfterEndDays: 90,
      quoteSubjectsYears: 2,
      quotesYears: 7,
    });
  });
});

describe("AP-20 housekeeping: a failing purger does not block the rest", () => {
  it("the others still purge and report while the failing one is a failed job", async () => {
    const before: Row[] = [
      { id: "a-old", since: ago(2 * DAY_MS) },
      { id: "a-new", since: ago(HOUR_MS) },
    ];
    const after: Row[] = [
      { id: "c-old", since: ago(2 * DAY_MS) },
      { id: "c-new", since: ago(HOUR_MS) },
    ];
    const limit = RETENTION_DEFAULTS.challengesAfterExpiryHours * HOUR_MS;
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("unit.a", "0 * * * *", before, limit));
    housekeeping.registerPurger({ name: "unit.b", schedule: "0 * * * *", run: async () => Promise.reject(new Error("database unavailable")) });
    housekeeping.registerPurger(tablePurger("unit.c", "0 * * * *", after, limit));

    const outcome = await sweepAll();

    expect(outcome.get("housekeeping.sweep.unit.a")).toBe("completed");
    expect(outcome.get("housekeeping.sweep.unit.b")).toBe("failed");
    expect(outcome.get("housekeeping.sweep.unit.c")).toBe("completed");
    expect(before.map((r) => r.id)).toEqual(["a-new"]);
    expect(after.map((r) => r.id)).toEqual(["c-new"]);
    // Every run writes one summary, the failed one too.
    expect(summaries.map((s) => [s.purger, s.outcome, s.purged])).toEqual([
      ["unit.a", "completed", 1],
      ["unit.b", "failed", 0],
      ["unit.c", "completed", 1],
    ]);
  });

  it("each purger has its own AP-08 queue, schedule, retries and dead letter, so AP-08 retries and alerts it alone", () => {
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger({ name: "unit.a", schedule: "0 * * * *", run: async () => ({ purged: 0 }) });
    housekeeping.registerPurger({ name: "unit.b", schedule: " 30 2 * * * ", run: async () => ({ purged: 0 }) });

    expect([...queues.keys()]).toEqual([SUMMARY_QUEUE, "housekeeping.sweep.unit.a", "housekeeping.sweep.unit.b"]);
    for (const def of queues.values()) {
      expect(def.retryLimit).toBe(DEFAULT_RETRY.retryLimit);
      expect(def.retryLimit).toBeGreaterThan(0);
      expect(def.retryBackoff).toBe(true);
      expect(def.deadLetter).toBe(deadLetterOf(def.name));
    }
    expect(schedules).toEqual([
      { name: "housekeeping.sweep.unit.a", cron: "0 * * * *", queue: "housekeeping.sweep.unit.a", payload: {} },
      { name: "housekeeping.sweep.unit.b", cron: "30 2 * * *", queue: "housekeeping.sweep.unit.b", payload: {} },
    ]);
  });

  it("a purger that reports an invalid count fails its own job only", async () => {
    const rows: Row[] = [{ id: "old", since: ago(2 * DAY_MS) }];
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger({ name: "bad", schedule: "0 * * * *", run: async () => ({ purged: -1 }) });
    housekeeping.registerPurger(tablePurger("good", "0 * * * *", rows, HOUR_MS));

    const outcome = await sweepAll();

    expect(outcome.get("housekeeping.sweep.bad")).toBe("failed");
    expect(outcome.get("housekeeping.sweep.good")).toBe("completed");
    expect(rows).toEqual([]);
    expect(summaries.map((s) => [s.purger, s.outcome])).toEqual([
      ["bad", "failed"],
      ["good", "completed"],
    ]);
  });
});

describe("AP-20 housekeeping: summary row and registration", () => {
  it("each run is recorded as one summary of counts, with no row values", async () => {
    const rows: Row[] = [
      { id: "secret-id-1", since: ago(2 * DAY_MS) },
      { id: "secret-id-2", since: ago(3 * DAY_MS) },
    ];
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("iam.challenges", "15 * * * *", rows, HOUR_MS));

    await sweepAll();

    expect(summaries).toHaveLength(1);
    const [summary] = summaries;
    expect(summary).toEqual({ purger: "iam.challenges", outcome: "completed", purged: 2, startedAt: NOW, finishedAt: NOW, jobId: "job-housekeeping.sweep.iam.challenges" });
    expect(JSON.stringify(summary)).not.toContain("secret-id");
  });

  it("runs without a recorder", async () => {
    const housekeeping = createHousekeeping(jobs);
    housekeeping.registerPurger({ name: "probe", schedule: "0 * * * *", run: async () => ({ purged: 4 }) });
    const outcome = await sweepAll();
    expect(outcome.get("housekeeping.sweep.probe")).toBe("completed");
    expect([...queues.keys()]).toEqual(["housekeeping.sweep.probe"]);
  });

  it("a run that fails midway is audited with the rows it removed, and the retry with the rest", async () => {
    // 650 expired sessions, batches of 200: three batches (600 rows) commit, the fourth times out.
    const sessions: Row[] = Array.from({ length: 650 }, (_, i) => ({ id: `s-${i}`, since: ago(91 * DAY_MS) }));
    sessions.push({ id: "s-live", since: ago(DAY_MS) });
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("iam.sessions", "40 2 * * *", sessions, RETENTION_DEFAULTS.sessionsAfterEndDays * DAY_MS, 200, 3));

    const first = await sweepAll();
    const retry = await sweepAll();

    expect(first.get("housekeeping.sweep.iam.sessions")).toBe("failed");
    expect(retry.get("housekeeping.sweep.iam.sessions")).toBe("completed");
    expect(sessions.map((r) => r.id)).toEqual(["s-live"]);
    expect(summaries.map((s) => [s.outcome, s.purged])).toEqual([
      ["failed", 600],
      ["completed", 50],
    ]);
    expect(summaries.reduce((n, s) => n + s.purged, 0)).toBe(650);
  });

  it("a summary write that fails after the purge is retried on its own queue, keeping the count; the sweep is not re-run", async () => {
    const rows: Row[] = Array.from({ length: 120 }, (_, i) => ({ id: `c-${i}`, since: ago(2 * DAY_MS) }));
    let writes = 0;
    recorder = {
      recordSweep: async (s) => {
        writes += 1;
        if (writes === 1) throw new Error("audit insert failed");
        summaries.push(s);
      },
    };
    let runs = 0;
    const purger = tablePurger("iam.challenges", "15 * * * *", rows, RETENTION_DEFAULTS.challengesAfterExpiryHours * HOUR_MS, 50);
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger({
      ...purger,
      run: (now, onBatch) => {
        runs += 1;
        return purger.run(now, onBatch);
      },
    });

    const outcome = await sweepAll();
    expect(outcome.get("housekeeping.sweep.iam.challenges")).toBe("completed");
    expect(summaries).toEqual([]);
    expect(enqueued.map((j) => j.queue)).toEqual([SUMMARY_QUEUE]);

    await drainEnqueued();

    expect(runs).toBe(1);
    expect(rows).toEqual([]);
    expect(enqueued).toEqual([]);
    expect(summaries).toEqual([
      { purger: "iam.challenges", outcome: "completed", purged: 120, startedAt: NOW, finishedAt: NOW, jobId: "job-housekeeping.sweep.iam.challenges" },
    ]);
    const summaryQueue = queues.get(SUMMARY_QUEUE);
    expect(summaryQueue?.retryLimit).toBeGreaterThan(0);
    expect(summaryQueue?.deadLetter).toBe(deadLetterOf(SUMMARY_QUEUE));
  });

  it("a failed run whose summary write fails queues the failed summary and still fails with the purger's error", async () => {
    const rows: Row[] = Array.from({ length: 5 }, (_, i) => ({ id: `r-${i}`, since: ago(2 * DAY_MS) }));
    let writes = 0;
    recorder = {
      recordSweep: async (s) => {
        writes += 1;
        if (writes === 1) throw new Error("audit insert failed");
        summaries.push(s);
      },
    };
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("unit.x", "0 * * * *", rows, HOUR_MS, 2, 1));
    const def = queues.get("housekeeping.sweep.unit.x");

    await expect(def?.handler({}, context("housekeeping.sweep.unit.x", "job-x"))).rejects.toThrow("lock timeout");
    await drainEnqueued();

    expect(summaries.map((s) => [s.outcome, s.purged])).toEqual([["failed", 2]]);
  });

  it("when both the summary write and the queue fail, the sweep job fails so AP-08 retries and alerts it", async () => {
    recorder = {
      recordSweep: async () => {
        throw new Error("audit insert failed");
      },
    };
    enqueueFails = true;
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger({ name: "probe", schedule: "0 * * * *", run: async () => ({ purged: 3 }) });

    const outcome = await sweepAll();

    expect(outcome.get("housekeeping.sweep.probe")).toBe("failed");
  });

  it("a queued summary carries counts only, no row values", async () => {
    const rows: Row[] = [{ id: "secret-id-9", since: ago(2 * DAY_MS) }];
    recorder = {
      recordSweep: async () => {
        throw new Error("audit insert failed for secret-id-9");
      },
    };
    const housekeeping = createHousekeeping(jobs, recorder);
    housekeeping.registerPurger(tablePurger("iam.challenges", "15 * * * *", rows, HOUR_MS));

    await sweepAll();

    expect(enqueued).toHaveLength(1);
    expect(JSON.stringify(enqueued)).not.toContain("secret-id");
  });

  it("refuses a duplicate name, an invalid name and a schedule that is not cron", () => {
    const housekeeping = createHousekeeping(jobs, recorder);
    const run = async () => ({ purged: 0 });
    housekeeping.registerPurger({ name: "iam.sessions", schedule: "0 * * * *", run });

    expect(() => housekeeping.registerPurger({ name: "iam.sessions", schedule: "0 * * * *", run })).toThrow(HousekeepingError);
    expect(() => housekeeping.registerPurger({ name: "has space", schedule: "0 * * * *", run })).toThrow(HousekeepingError);
    expect(() => housekeeping.registerPurger({ name: "a/b", schedule: "0 * * * *", run })).toThrow(HousekeepingError);
    expect(() => housekeeping.registerPurger({ name: "", schedule: "0 * * * *", run })).toThrow(HousekeepingError);
    expect(() => housekeeping.registerPurger({ name: "hourly", schedule: "hourly", run })).toThrow(HousekeepingError);
    expect(() => housekeeping.registerPurger({ name: "short", schedule: "0 * *", run })).toThrow(HousekeepingError);
    expect([...queues.keys()]).toEqual([SUMMARY_QUEUE, "housekeeping.sweep.iam.sessions"]);
  });
});
