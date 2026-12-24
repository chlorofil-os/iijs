// AP-08 jobs, queue definitions (specs/16 "## AP-08"). A queue is a name, a payload schema, its
// retry settings, its dead-letter queue and the handler that runs in the `worker` role.
import type { ZodType } from "zod";
import type { Actor, Db } from "../db/index.js";
import type { Logger } from "../observability/index.js";

/** What a handler gets besides its payload. */
export interface JobContext {
  /** The pg-boss job id: the idempotency key of a handler that has no business key (behaviour 4). */
  readonly jobId: string;
  readonly queue: string;
  /** 0 on the first run, then one more per retry. */
  readonly retryCount: number;
  /**
   * When the job was queued, the same on every run of it (pg-boss `createdOn`): the instant a handler stamps on what
   * it writes once per job. Set by the worker; a context built by hand may leave it out.
   */
  readonly createdAt?: Date;
  /** Aborted when the job expires or the worker stops. */
  readonly signal: AbortSignal;
  /** The `system` actor every handler runs as (behaviour 2). */
  readonly actor: Actor;
  /** AP-02 withTransaction as the `system` actor. */
  withTransaction<T>(fn: (trx: Db) => Promise<T>): Promise<T>;
  /** The process logger bound to the queue and the job id. */
  readonly logger: Logger;
}

/**
 * One queue. Payloads carry ids and non-PII facts only (behaviour 2): they sit in the pgboss tables
 * as plain JSON and are kept there after completion. An `exclusive` queue holds at most one waiting,
 * retrying or running job per `singletonKey`, fixed when the queue is first created; on any other
 * queue the key only names the job.
 */
export interface QueueDef<P extends object> {
  /** Letters, digits, `_`, `-`, `.` (the pg-boss rule without `/`). */
  name: string;
  schema: ZodType<P>;
  retryLimit: number;
  retryBackoff: boolean;
  exclusive?: boolean;
  /** The dead-letter queue; it is created with the queue and has no worker (operations redrive it). */
  deadLetter: string;
  handler(payload: P, ctx: JobContext): Promise<void>;
}

/**
 * Defaults for a queue that names none. The specs give no retry counts or backoff values per queue.
 * (confirm: 5 retries with exponential backoff from 10 s, capped at 15 min)
 */
export const DEFAULT_RETRY = Object.freeze({ retryLimit: 5, retryBackoff: true, retryDelaySeconds: 10, retryDelayMaxSeconds: 900 });

/** The conventional dead-letter queue name of a queue. (confirm: suffix) */
export function deadLetterOf(queue: string): string {
  return `${queue}.dead`;
}

const QUEUE_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

export class JobsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobsError";
  }
}

export function assertQueueName(name: string): void {
  if (!QUEUE_NAME.test(name)) throw new JobsError(`invalid queue name: ${JSON.stringify(name)}`);
}

export function assertQueueDef<P extends object>(def: QueueDef<P>): void {
  assertQueueName(def.name);
  assertQueueName(def.deadLetter);
  if (def.deadLetter === def.name) throw new JobsError(`queue ${def.name}: the dead-letter queue cannot be the queue itself`);
  if (!Number.isInteger(def.retryLimit) || def.retryLimit < 0) throw new JobsError(`queue ${def.name}: retryLimit must be a whole number >= 0`);
  if (typeof def.handler !== "function") throw new JobsError(`queue ${def.name}: handler missing`);
}
