// IAM-03 throttles: public interface and implementation (specs/16 "## IAM-03"; doc 06 §1 "Rate
// limits"; doc 05 §2 "Rate limits"; S2, S7). Request and failure limits shared by every node
// without Redis:
//  - `hit`: a fixed-window counter in the UNLOGGED `iam.throttles`, one upsert statement; the
//    key is the HMAC (AP-06) of `kind:subject`, so no IP or target is stored in clear;
//  - `countChallenges`: OTP request limits count rows of `iam.challenges` (3 per 10 min per
//    target, 10 per hour per IP, behaviour 2), which a crash cannot reset.
// Callers run them in their own transaction as the `authentication` (or `system`) actor: RLS
// lets only those kinds see these tables (behaviour 4). A refused hit is answered by the caller
// as `too_many_attempts` (429) with `Retry-After = retryAfter`.
//
// Caveat (behaviour 5): `iam.throttles` is UNLOGGED, emptied by a crash or failover and not
// replicated; the counters then restart from zero. The per-challenge `attempt_count` still caps
// guesses.
import { sql } from "kysely";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { RETENTION_DEFAULTS } from "../../platform/housekeeping/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";

export interface HitResult {
  /** False once the window holds more than `limit` hits. */
  allowed: boolean;
  /** Whole seconds until the window ends; 0 when allowed. */
  retryAfter: number;
  /** Hits in the current window, this one included. */
  count: number;
}

/** OTP request limits of doc 06 §2 (`/auth/otp/request`). */
export const OTP_REQUEST_LIMITS = Object.freeze({
  perTarget: { limit: 3, windowSeconds: 10 * 60 },
  perIp: { limit: 10, windowSeconds: 60 * 60 },
});

export interface Throttles {
  /**
   * Counts one hit of `kind` for `subject` (an IP address or a target hash) and tells whether it
   * is within `limit` per `windowSeconds`. A refused hit is still counted. A resend or a new
   * code never resets a failure counter: nothing here resets a window early (behaviour 3).
   */
  hit(trx: Db, kind: string, subject: string, limit: number, windowSeconds: number): Promise<HitResult>;
  /** Challenges created in the last `sinceSeconds` for the target hash and/or the IP (both given: both must match). */
  countChallenges(trx: Db, by: { targetHash?: string; ip?: string }, sinceSeconds: number): Promise<number>;
  /** The current count of a counter without adding a hit (0 when none or the window has ended). */
  peek(trx: Db, kind: string, subject: string, windowSeconds: number): Promise<number>;
  /** Clears one counter (a successful sign-in may clear its failure counter; never a resend). */
  reset(trx: Db, kind: string, subject: string): Promise<void>;
}

const KIND = /^[a-z][a-z0-9_.]{0,59}$/;

function checkArgs(kind: string, limit: number, windowSeconds: number): void {
  if (!KIND.test(kind)) throw new TypeError(`throttles: invalid kind ${JSON.stringify(kind)}`);
  if (!Number.isInteger(limit) || limit < 1) throw new TypeError("throttles: limit must be a whole number from 1");
  if (!Number.isInteger(windowSeconds) || windowSeconds < 1) throw new TypeError("throttles: window must be whole seconds from 1");
}

export function createThrottles(crypto: Pick<Crypto, "hmac">): Throttles {
  const keyOf = (kind: string, subject: string): string => crypto.hmac(`${kind}:${subject}`);

  return {
    async hit(trx, kind, subject, limit, windowSeconds) {
      checkArgs(kind, limit, windowSeconds);
      const keyHash = keyOf(kind, subject);
      const window = sql`make_interval(secs => ${windowSeconds})`;
      // One statement: a new key starts a window; an existing key whose window has elapsed starts
      // a new one; otherwise the count goes up. Concurrent hits serialise on the row, so each is
      // counted once. In DO UPDATE the bare table name refers to the existing row.
      const row = await sql<{ hit_count: number; retry_after: number }>`
        insert into iam.throttles as t (key_hash, window_started_at, hit_count)
        values (${keyHash}, now(), 1)
        on conflict (key_hash) do update set
          window_started_at = case when t.window_started_at <= now() - ${window} then now() else t.window_started_at end,
          hit_count = case when t.window_started_at <= now() - ${window} then 1 else t.hit_count + 1 end
        returning hit_count,
          greatest(0, ceil(extract(epoch from (window_started_at + ${window} - now()))))::integer as retry_after`.execute(trx);
      const result = row.rows[0];
      if (result === undefined) throw new Error("throttles: the upsert returned no row");
      const allowed = result.hit_count <= limit;
      return { allowed, retryAfter: allowed ? 0 : Math.max(1, result.retry_after), count: result.hit_count };
    },

    async countChallenges(trx, by, sinceSeconds) {
      if (by.targetHash === undefined && by.ip === undefined) throw new TypeError("countChallenges: a target hash or an IP is required");
      let query = trx
        .selectFrom("iam.challenges")
        .select(sql<number>`count(*)::integer`.as("count"))
        .where("created_at", ">=", sql<string>`now() - make_interval(secs => ${sinceSeconds})`);
      if (by.targetHash !== undefined) query = query.where("target_hash", "=", by.targetHash);
      if (by.ip !== undefined) query = query.where("ip_address", "=", sql<string>`${by.ip}::inet`);
      const row = await query.executeTakeFirst();
      return row?.count ?? 0;
    },

    async peek(trx, kind, subject, windowSeconds) {
      checkArgs(kind, 1, windowSeconds);
      const row = await trx
        .selectFrom("iam.throttles")
        .select("hit_count")
        .where("key_hash", "=", keyOf(kind, subject))
        .where("window_started_at", ">", sql<string>`now() - make_interval(secs => ${windowSeconds})`)
        .executeTakeFirst();
      return row?.hit_count ?? 0;
    },

    async reset(trx, kind, subject) {
      checkArgs(kind, 1, 1);
      await trx.deleteFrom("iam.throttles").where("key_hash", "=", keyOf(kind, subject)).execute();
    },
  };
}

/** Rows deleted per statement, so the sweep never holds long locks (AP-20 behaviour 4). (confirm) */
const PURGE_BATCH = 5000;

/**
 * The AP-20 purger (behaviour 6): counters whose window started more than an hour ago, hourly.
 * Windows longer than an hour lose their count when swept. (confirm: the 1 h retention against
 * the 1 h per-IP window of OTP requests, which counts `iam.challenges`, not this table)
 */
export function throttlesPurger(db: Database): Purger {
  return {
    name: "iam.throttles",
    schedule: "7 * * * *",
    async run() {
      let purged = 0;
      for (;;) {
        const deleted = await db.withTransaction({ kind: "system" }, async (trx) => {
          const result = await sql`
            delete from iam.throttles where key_hash in (
              select key_hash from iam.throttles
               where window_started_at < now() - make_interval(hours => ${RETENTION_DEFAULTS.throttlesAfterHours})
               limit ${PURGE_BATCH})`.execute(trx);
          return Number(result.numAffectedRows ?? 0n);
        });
        purged += deleted;
        if (deleted < PURGE_BATCH) return { purged };
      }
    },
  };
}
