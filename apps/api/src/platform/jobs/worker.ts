// AP-08 jobs, the worker side (specs/16 "## AP-08", behaviours 2 to 4): validates each payload,
// runs the handler as the `system` actor and tells pg-boss what became of each job.
//
//  - payload fails its schema → dead letter at once (LLD "Errors"); retrying cannot fix it;
//  - handler throws → `failed`: pg-boss retries with the queue's backoff and, after retryLimit,
//    copies the job to the dead-letter queue; that last failure raises the alert metric;
//  - handler resolves → `completed`.
import type { JobResult, JobWithMetadata } from "pg-boss";
import type { Actor, Database } from "../db/index.js";
import { logger as rootLogger, metrics } from "../observability/index.js";
import type { Logger } from "../observability/index.js";
import type { JobContext, QueueDef } from "./queues.js";

export const SYSTEM_ACTOR: Actor = Object.freeze({ kind: "system" }) as Actor;

/** Error details fit for a log line and the job's `output` column: no payload, no message text beyond the masked one. */
function describe(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: "NonError", message: String(error) };
}

export function buildJobHandler<P extends object>(
  def: QueueDef<P>,
  db: Database,
  log: Logger = rootLogger,
): (jobs: JobWithMetadata<unknown>[]) => Promise<JobResult[]> {
  const queueLog = log.child({ queue: def.name });

  async function runOne(job: JobWithMetadata<unknown>): Promise<JobResult> {
    const jobLog = queueLog.child({ job_id: job.id, retry_count: job.retryCount });

    const parsed = def.schema.safeParse(job.data);
    if (!parsed.success) {
      // Only the paths of the failing fields are logged, never the values.
      const paths = parsed.error.issues.map((issue) => issue.path.join("."));
      jobLog.error("job payload failed validation; moved to the dead-letter queue", { paths });
      metrics.countDeadLetter(def.name);
      return { id: job.id, status: "deadletter", output: { error: "payload_invalid", paths } };
    }

    const ctx: JobContext = {
      jobId: job.id,
      queue: def.name,
      retryCount: job.retryCount,
      createdAt: job.createdOn,
      signal: job.signal,
      actor: SYSTEM_ACTOR,
      withTransaction: (fn) => db.withTransaction(SYSTEM_ACTOR, fn),
      logger: jobLog,
    };

    const started = Date.now();
    try {
      await def.handler(parsed.data, ctx);
      jobLog.info("job completed", { duration_ms: Date.now() - started });
      return { id: job.id, status: "completed" };
    } catch (error) {
      const detail = describe(error);
      const exhausted = job.retryCount >= job.retryLimit;
      if (exhausted) {
        jobLog.error("job failed after its last retry; moved to the dead-letter queue", { error, duration_ms: Date.now() - started });
        metrics.countDeadLetter(def.name);
      } else {
        jobLog.warn("job failed; will be retried", { error, duration_ms: Date.now() - started });
      }
      return { id: job.id, status: "failed", output: { error: detail.name } };
    }
  }

  return async (jobs) => {
    const results: JobResult[] = [];
    // One after the other: a batch is a unit of fetching, not of concurrency.
    for (const job of jobs) results.push(await runOne(job));
    return results;
  };
}
