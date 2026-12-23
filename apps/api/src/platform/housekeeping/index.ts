// AP-20 housekeeping: public interface (specs/16 "## AP-20"). Runs each module's retention sweep
// on a schedule without knowing its tables (doc 05 §11.1, doc 08 §4, NFR-5, M-10).
//
//  - Each owning unit implements `Purger` and deletes only its own rows, idempotently and in
//    limited batches so it never holds long locks (behaviours 1 and 4); this unit only schedules
//    and reports.
//  - Every purger gets its own AP-08 queue `housekeeping.sweep.<name>` and cron schedule (IST), so a
//    failing purger is retried and dead-lettered by AP-08 and alerted, and the others still run.
//  - A run is executed as the `system` actor (the handler's ctx); the purger opens its own
//    transactions through the system-actor `withTransaction` it was built with.
//  - Each run is audited as one summary row, counts only (behaviour 3). AP-07 is not a dependency
//    of this unit: AP-00 passes a `SweepRecorder` backed by AP-07. (confirm: port shape)
//  - A failed run is audited too (`outcome: "failed"`), with the rows the purger reported through
//    `onBatch` before it threw, so deletions a retry no longer sees still reach the audit trail.
//    (confirm: the LLD's `run(now)` has no progress argument; `onBatch` is optional so it stays
//    compatible.) When the summary write itself fails after a purge, the summary is handed to the
//    AP-08 queue `housekeeping.summary`, which retries the write alone: retrying the sweep would
//    re-run an idempotent purge and record 0. (confirm: a retried write may duplicate a row if
//    AP-07 committed but the job was not acknowledged.)
import { z } from "zod";
import { DEFAULT_RETRY, deadLetterOf } from "../jobs/index.js";
import type { JobContext, Jobs } from "../jobs/index.js";

/** The port the owning units implement (doc 14 §6). */
export interface Purger {
  /** Unique; letters, digits, `_`, `-`, `.` (part of a queue name), e.g. `iam.challenges`. */
  name: string;
  /** Five-field cron in IST. */
  schedule: string;
  /**
   * Deletes what is past retention at `now`, in batches; resolves to the number of rows purged.
   * Calls `onBatch(n)` after each committed batch of `n` rows, so a run that throws midway is still
   * audited with what it removed.
   */
  run(now: Date, onBatch?: (purged: number) => void): Promise<{ purged: number }>;
}

export type SweepOutcome = "completed" | "failed";

export interface SweepSummary {
  purger: string;
  /** `failed`: the purger threw or reported an invalid count; `purged` is what it reported through `onBatch`. */
  outcome: SweepOutcome;
  purged: number;
  startedAt: Date;
  finishedAt: Date;
  /** The AP-08 job id of the run. */
  jobId: string;
}

/** Writes the one audit row of a run (AP-07, wired by AP-00). Counts only, no values. */
export interface SweepRecorder {
  recordSweep(summary: SweepSummary): Promise<void>;
}

export interface Housekeeping {
  /** Call while the units are built, before jobs.start(). */
  registerPurger(p: Purger): void;
}

/**
 * Retention defaults of doc 05 §11.1, for the owning units' purgers. All (confirm with counsel)
 * and tunable; the units read them from here unless a setting overrides them. Records with no
 * automatic purge (policy, finance and audit records 10 y, security logs ≥ 1 y) are not listed:
 * nothing purges them.
 */
export const RETENTION_DEFAULTS = Object.freeze({
  /** IAM-05: challenges, 24 h after expiry (the sweep also writes `magic_link_expired`). */
  challengesAfterExpiryHours: 24,
  /** IAM-03: throttle rows after 1 h; swept hourly. */
  throttlesAfterHours: 1,
  /** IAM-04: sessions and refresh tokens, 90 d after absolute expiry or revocation. */
  sessionsAfterEndDays: 90,
  /** QUO-02: `quotes.subjects` after 2 years. */
  quoteSubjectsYears: 2,
  /** QUO-02: quotes after 7 years. */
  quotesYears: 7,
});

/** The AP-08 queue that retries a summary write that failed after its sweep. */
export const SUMMARY_QUEUE = "housekeeping.summary";

const PURGER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/;
const CRON = /^\S+(\s+\S+){4,5}$/;

export class HousekeepingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HousekeepingError";
  }
}

const summaryPayload = z
  .object({
    purger: z.string().regex(PURGER_NAME),
    outcome: z.enum(["completed", "failed"]),
    purged: z.number().int().nonnegative(),
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime(),
    jobId: z.string().min(1),
  })
  .strict();
type SummaryPayload = z.infer<typeof summaryPayload>;

export function createHousekeeping(jobs: Jobs, recorder?: SweepRecorder): Housekeeping {
  const names = new Set<string>();

  const rec = recorder;
  const summaryQueue =
    rec === undefined
      ? undefined
      : jobs.defineQueue<SummaryPayload>({
          name: SUMMARY_QUEUE,
          schema: summaryPayload,
          retryLimit: DEFAULT_RETRY.retryLimit,
          retryBackoff: true,
          deadLetter: deadLetterOf(SUMMARY_QUEUE),
          async handler(payload) {
            await rec.recordSweep({ ...payload, startedAt: new Date(payload.startedAt), finishedAt: new Date(payload.finishedAt) });
          },
        });

  /** Writes the summary; when the write fails, queues it for AP-08 to retry. Throws only if both fail. */
  async function record(summary: SweepSummary, log: JobContext["logger"]): Promise<void> {
    if (rec === undefined || summaryQueue === undefined) return;
    try {
      await rec.recordSweep(summary);
      return;
    } catch (writeError) {
      log.warn("housekeeping summary write failed; queued for retry", { purger: summary.purger, outcome: summary.outcome, purged: summary.purged, error: errorName(writeError) });
    }
    const payload: SummaryPayload = { ...summary, startedAt: summary.startedAt.toISOString(), finishedAt: summary.finishedAt.toISOString() };
    try {
      await jobs.enqueue(null, summaryQueue, payload);
    } catch (queueError) {
      log.error("housekeeping summary lost: write and queue both failed", { purger: summary.purger, outcome: summary.outcome, purged: summary.purged, error: errorName(queueError) });
      throw queueError;
    }
  }

  return {
    registerPurger(p) {
      if (!PURGER_NAME.test(p.name)) throw new HousekeepingError(`invalid purger name ${JSON.stringify(p.name)}`);
      if (!CRON.test(p.schedule.trim())) throw new HousekeepingError(`purger ${p.name}: schedule is not a cron expression`);
      if (names.has(p.name)) throw new HousekeepingError(`purger ${p.name} is registered twice`);
      names.add(p.name);

      const queueName = `housekeeping.sweep.${p.name}`;
      const queue = jobs.defineQueue<Record<string, never>>({
        name: queueName,
        schema: z.object({}).strict() as unknown as z.ZodType<Record<string, never>>,
        retryLimit: DEFAULT_RETRY.retryLimit,
        retryBackoff: true,
        deadLetter: deadLetterOf(queueName),
        async handler(_payload, ctx) {
          const startedAt = new Date();
          let reported = 0;
          const onBatch = (n: number): void => {
            if (Number.isInteger(n) && n > 0) reported += n;
          };
          let purged = 0;
          try {
            ({ purged } = await p.run(startedAt, onBatch));
            if (!Number.isInteger(purged) || purged < 0) throw new HousekeepingError(`purger ${p.name} reported an invalid count`);
          } catch (runError) {
            const finishedAt = new Date();
            ctx.logger.error("housekeeping sweep failed", { purger: p.name, purged: reported, duration_ms: finishedAt.getTime() - startedAt.getTime(), error: errorName(runError) });
            try {
              await record({ purger: p.name, outcome: "failed", purged: reported, startedAt, finishedAt, jobId: ctx.jobId }, ctx.logger);
            } catch {
              // Already logged with the counts; the purger's error is what fails the job.
            }
            throw runError;
          }
          const finishedAt = new Date();
          ctx.logger.info("housekeeping sweep done", { purger: p.name, purged, duration_ms: finishedAt.getTime() - startedAt.getTime() });
          await record({ purger: p.name, outcome: "completed", purged, startedAt, finishedAt, jobId: ctx.jobId }, ctx.logger);
        },
      });
      jobs.schedule(queueName, p.schedule.trim(), queue, {});
    },
  };
}

/** The error's class name only: a message may carry row values. */
function errorName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}
