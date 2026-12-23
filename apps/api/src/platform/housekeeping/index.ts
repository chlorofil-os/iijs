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
import { z } from "zod";
import { DEFAULT_RETRY, deadLetterOf } from "../jobs/index.js";
import type { Jobs } from "../jobs/index.js";

/** The port the owning units implement (doc 14 §6). */
export interface Purger {
  /** Unique; letters, digits, `_`, `-`, `.` (part of a queue name), e.g. `iam.challenges`. */
  name: string;
  /** Five-field cron in IST. */
  schedule: string;
  /** Deletes what is past retention at `now`, in batches; resolves to the number of rows purged. */
  run(now: Date): Promise<{ purged: number }>;
}

export interface SweepSummary {
  purger: string;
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

const PURGER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/;
const CRON = /^\S+(\s+\S+){4,5}$/;

export class HousekeepingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HousekeepingError";
  }
}

export function createHousekeeping(jobs: Jobs, recorder?: SweepRecorder): Housekeeping {
  const names = new Set<string>();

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
          const { purged } = await p.run(startedAt);
          const finishedAt = new Date();
          if (!Number.isInteger(purged) || purged < 0) throw new HousekeepingError(`purger ${p.name} reported an invalid count`);
          ctx.logger.info("housekeeping sweep done", { purger: p.name, purged, duration_ms: finishedAt.getTime() - startedAt.getTime() });
          if (recorder !== undefined) await recorder.recordSweep({ purger: p.name, purged, startedAt, finishedAt, jobId: ctx.jobId });
        },
      });
      jobs.schedule(queueName, p.schedule.trim(), queue, {});
    },
  };
}
