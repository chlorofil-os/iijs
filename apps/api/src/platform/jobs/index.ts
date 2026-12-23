// AP-08 jobs: public interface (specs/16 "## AP-08"). Background work on PostgreSQL through
// pg-boss (no Redis, C-11): queues, cron schedules, retries with backoff, dead letters.
//
// The LLD gives free functions; like AP-02 `createDb` and AP-06 `createCrypto`, the composition
// root builds one Jobs from the config and the database and hands it to the units that list
// AP-08. (confirm: factory shape)
//
// Lifecycle, driven by AP-00:
//   1. units call defineQueue (and schedule) while they are built, in both roles: a web node
//      enqueues into the same queues the worker drains;
//   2. start(): connects and creates or updates every defined queue and its dead-letter queue;
//   3. worker role only: startWorkers() registers the handlers, the schedules and the queue-depth
//      gauge;
//   4. stop(): stops fetching, waits for running handlers, closes the pg-boss pool.
//
// Database access (confirm, OPS): pg-boss keeps its own `pgboss` schema and its own small pool,
// connected as calc_app with the AP-01 DATABASE_URL. calc_app has no DDL (0010_roles_rls.sql), so
// the schema is installed and upgraded by a privileged step (`installSql()` below, run as
// calc_migrator), which also grants calc_app what pg-boss needs on it; `migrate` is off here.
// This pool and AP-02's are the only pools of the server; this one never sets actor settings and
// reaches only the pgboss schema.
import { PgBoss, fromKysely, getConstructionPlans } from "pg-boss";
import type { SendOptions } from "pg-boss";
import type { Config } from "../config/index.js";
import type { Database, Db } from "../db/index.js";
import { logger as rootLogger, metrics } from "../observability/index.js";
import type { Logger } from "../observability/index.js";
import { DEFAULT_RETRY, JobsError, assertQueueDef, assertQueueName } from "./queues.js";
import type { QueueDef } from "./queues.js";
import { buildJobHandler } from "./worker.js";

export { DEFAULT_RETRY, JobsError, deadLetterOf } from "./queues.js";
export type { JobContext, QueueDef } from "./queues.js";
export { SYSTEM_ACTOR } from "./worker.js";

/** The schema pg-boss lives in (HLD "Owns"). */
export const JOBS_SCHEMA = "pgboss";

/** Business schedules run on India time (behaviour 5). */
export const SCHEDULE_TIME_ZONE = "Asia/Kolkata";

/** Connections of the pg-boss pool. (confirm: no setting in AP-01; small, it only polls and writes job rows) */
const POOL_MAX = 4;

/** How often the worker reports the queue depth gauge. (confirm) */
const DEPTH_INTERVAL_MS = 30_000;

export type ProcessRole = "web" | "worker";

/** What `latestState` tells of the newest job of a key: waiting or running, done, or failed after its last retry; null when none is kept. */
export type JobOutcome = "pending" | "completed" | "failed";

export interface EnqueueOptions {
  /** At most one queued or active job per key (behaviour 4), on an `exclusive` queue. */
  singletonKey?: string;
  startAfter?: Date;
}

export interface Jobs {
  /** Registers a queue. Call before start(); a name may be defined once. Returns the definition. */
  defineQueue<P extends object>(def: QueueDef<P>): QueueDef<P>;
  /**
   * Validates the payload and writes the job. With `trx` the row goes through the caller's
   * transaction, so it exists only if the caller commits (behaviour 1); with null it is written at
   * once. Resolves to the job id, or null when `singletonKey` matched a job already waiting.
   * (confirm: the LLD returns `string`; pg-boss reports a dropped duplicate as null)
   */
  enqueue<P extends object>(trx: Db | null, queue: QueueDef<P>, payload: P, opts?: EnqueueOptions): Promise<string | null>;
  latestState<P extends object>(trx: Db, queue: QueueDef<P>, singletonKey: string): Promise<JobOutcome | null>;
  /**
   * A cron schedule (IST) that enqueues `payload` (default `{}`) on `queue`. `name` identifies the
   * schedule; registering the same name again replaces it. Call before startWorkers().
   */
  schedule<P extends object>(name: string, cron: string, queue: QueueDef<P>, payload?: P): void;
  /** Connects and creates or updates every defined queue. Both roles. */
  start(): Promise<void>;
  /** Worker role: runs the handlers, applies the schedules, reports queue depth. */
  startWorkers(): Promise<void>;
  /** Stops fetching, waits for running handlers, closes the pool. */
  stop(): Promise<void>;
}

/**
 * SQL that installs or upgrades the pgboss schema, for the privileged step that runs as
 * calc_migrator (see the header). The grants to calc_app are that step's own.
 */
export function installSql(): string {
  return getConstructionPlans(JOBS_SCHEMA);
}

interface ScheduleEntry {
  name: string;
  cron: string;
  queue: string;
  payload: object;
}

export function createJobs(config: Config, db: Database, role: ProcessRole, log: Logger = rootLogger): Jobs {
  const jobsLog = log.child({ unit: "jobs" });
  const queues = new Map<string, QueueDef<object>>();
  const schedules = new Map<string, ScheduleEntry>();
  let started = false;
  let working = false;
  let depthTimer: NodeJS.Timeout | undefined;

  const boss = new PgBoss({
    connectionString: config.db.appUrl,
    schema: JOBS_SCHEMA,
    max: POOL_MAX,
    application_name: `calc-v2-jobs-${role}`,
    migrate: false,
    createSchema: false,
    // Maintenance and cron run on worker nodes only; a web node only writes jobs.
    supervise: role === "worker",
    schedule: role === "worker",
  });
  // An unhandled "error" event would end the process; pg-boss retries its own loops.
  boss.on("error", (error) => jobsLog.error("pg-boss error", { error }));

  function known<P extends object>(queue: QueueDef<P>): QueueDef<object> {
    const def = queues.get(queue.name);
    if (def === undefined) throw new JobsError(`queue ${queue.name} is not defined`);
    return def;
  }

  async function ensureQueue(name: string, options: { retryLimit: number; retryBackoff: boolean; deadLetter?: string; exclusive?: boolean }): Promise<void> {
    // pg-boss refuses retryDelayMax without backoff (the dead-letter queues have none).
    const settings = {
      retryLimit: options.retryLimit,
      retryBackoff: options.retryBackoff,
      retryDelay: DEFAULT_RETRY.retryDelaySeconds,
      ...(options.retryBackoff ? { retryDelayMax: DEFAULT_RETRY.retryDelayMaxSeconds } : {}),
    };
    const existing = await boss.getQueue(name);
    if (existing === null) {
      await boss.createQueue(name, { ...settings, ...(options.exclusive === true ? { policy: "exclusive" as const } : {}), ...(options.deadLetter === undefined ? {} : { deadLetter: options.deadLetter }) });
    } else {
      await boss.updateQueue(name, { ...settings, ...(options.deadLetter === undefined ? {} : { deadLetter: options.deadLetter }) });
    }
  }

  async function reportDepth(): Promise<void> {
    try {
      // The dead-letter queues too: the OPS-09 alert on dead letters above zero reads their depth, so it
      // stays firing until the job is redriven or deleted.
      const names = new Set<string>();
      for (const def of queues.values()) names.add(def.name).add(def.deadLetter);
      const results = await boss.getQueues([...names]);
      for (const queue of results) metrics.setQueueDepth(queue.name, queue.queuedCount);
    } catch (error) {
      jobsLog.warn("queue depth not read", { error });
    }
  }

  return {
    defineQueue(def) {
      if (started) throw new JobsError(`queue ${def.name} defined after start()`);
      assertQueueDef(def);
      if (queues.has(def.name)) throw new JobsError(`queue ${def.name} is defined twice`);
      queues.set(def.name, def as unknown as QueueDef<object>);
      return def;
    },

    async enqueue(trx, queue, payload, opts = {}) {
      if (!started) throw new JobsError("enqueue before start()");
      const def = known(queue);
      // A payload that does not match is a programming error of the caller: thrown here, so the
      // caller's transaction rolls back, instead of a dead letter later.
      const parsed = def.schema.safeParse(payload);
      if (!parsed.success) {
        throw new JobsError(`payload for queue ${def.name} is invalid at ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
      }
      const options: SendOptions = {};
      if (opts.singletonKey !== undefined) options.singletonKey = opts.singletonKey;
      if (opts.startAfter !== undefined) options.startAfter = opts.startAfter;
      if (trx !== null) options.db = fromKysely(trx);
      return boss.send(def.name, parsed.data, options);
    },

    async latestState(trx, queue, singletonKey) {
      if (!started) throw new JobsError("latestState before start()");
      const found = await boss.findJobs(known(queue).name, { key: singletonKey, db: fromKysely(trx) });
      const newest = found.sort((a, b) => b.createdOn.getTime() - a.createdOn.getTime())[0];
      if (newest === undefined) return null;
      if (newest.state === "completed") return "completed";
      return newest.state === "failed" || newest.state === "cancelled" ? "failed" : "pending";
    },

    schedule(name, cron, queue, payload) {
      if (working) throw new JobsError(`schedule ${name} registered after startWorkers()`);
      assertQueueName(name);
      const def = known(queue);
      const data = (payload ?? {}) as object;
      const parsed = def.schema.safeParse(data);
      if (!parsed.success) throw new JobsError(`schedule ${name}: payload invalid for queue ${def.name}`);
      schedules.set(name, { name, cron, queue: def.name, payload: parsed.data });
    },

    async start() {
      if (started) return;
      await boss.start();
      for (const def of queues.values()) {
        await ensureQueue(def.deadLetter, { retryLimit: 0, retryBackoff: false });
        await ensureQueue(def.name, { retryLimit: def.retryLimit, retryBackoff: def.retryBackoff, deadLetter: def.deadLetter, exclusive: def.exclusive === true });
      }
      started = true;
      jobsLog.info("jobs started", { role, queues: queues.size });
    },

    async startWorkers() {
      if (!started) throw new JobsError("startWorkers before start()");
      if (role !== "worker") throw new JobsError("startWorkers runs in the worker role only");
      if (working) return;
      working = true;

      for (const def of queues.values()) {
        await boss.work(def.name, { includeMetadata: true, perJobResults: true, batchSize: 1 }, buildJobHandler(def, db, log));
      }

      // A pg-boss schedule is keyed by (queue, key); `key` is our schedule name. Schedules left
      // behind by a name that is no longer registered are removed, so a dropped purger stops.
      const wanted = new Set([...schedules.values()].map((entry) => `${entry.queue}\u0000${entry.name}`));
      for (const existing of await boss.getSchedules(undefined, undefined, { limit: 1000 })) {
        if (!wanted.has(`${existing.name}\u0000${existing.key}`)) await boss.unschedule(existing.name, existing.key);
      }
      for (const entry of schedules.values()) {
        await boss.schedule(entry.queue, entry.cron, entry.payload, { tz: SCHEDULE_TIME_ZONE, key: entry.name });
      }

      await reportDepth();
      depthTimer = setInterval(() => void reportDepth(), DEPTH_INTERVAL_MS);
      depthTimer.unref();
      jobsLog.info("workers started", { queues: queues.size, schedules: schedules.size });
    },

    async stop() {
      if (depthTimer !== undefined) clearInterval(depthTimer);
      depthTimer = undefined;
      if (!started) return;
      // Graceful: running handlers finish (AP-00 "drain in-flight jobs"); queued work stays queued.
      await boss.stop({ graceful: true, close: true });
      started = false;
      working = false;
    },
  };
}

export { createPersonalQueue } from "./sqlite.js";
export type { PersonalJob } from "./sqlite.js";
