// DB-02, one business per file. Use the same connection as the domain transaction
// for enqueue. Each worker mutation is a single atomic SQLite statement.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface PersonalJob {
  id: string;
  queue: string;
  payload: unknown;
  attempts: number;
  token: string;
}

export function createPersonalQueue(db: DatabaseSync) {
  db.exec(`
    create table if not exists platform__jobs (
      id text primary key, queue text not null, dedupe_key text not null,
      payload text not null check(json_valid(payload)),
      available_at integer not null, attempts integer not null default 0,
      max_attempts integer not null check(max_attempts > 0),
      lease_token text, lease_until integer, last_error_code text,
      state text not null default 'pending' check(state in ('pending','running','done','dead')),
      check((state='running') = (lease_token is not null and lease_until is not null)),
      unique(queue, dedupe_key)
    ) strict;
    create index if not exists platform__jobs_ready on platform__jobs(queue,state,available_at);
    create index if not exists platform__jobs_leases on platform__jobs(queue,state,lease_until);
  `);
  const insert = db.prepare(`insert into platform__jobs
    (id,queue,dedupe_key,payload,available_at,max_attempts) values (?,?,?,?,?,?)
    on conflict(queue,dedupe_key) do nothing`);
  const expire = db.prepare(`update platform__jobs set state='dead',lease_token=null,
    lease_until=null,last_error_code='lease_expired'
    where queue=? and state='running' and lease_until<=? and attempts>=max_attempts`);
  const claim = db.prepare(`update platform__jobs set state='running',lease_token=?,lease_until=?,
    attempts=attempts+1 where id=(select id from platform__jobs where queue=? and attempts<max_attempts
    and ((state='pending' and available_at<=?) or (state='running' and lease_until<=?))
    order by available_at,id limit 1) returning id,payload,attempts`);
  const owned = "where id=? and state='running' and lease_token=? and lease_until>?";
  const extend = db.prepare("update platform__jobs set lease_until=max(lease_until,?) " + owned);
  const ack = db.prepare("update platform__jobs set state='done',lease_token=null,lease_until=null " + owned);
  const fail = db.prepare(`update platform__jobs set state=case when attempts>=max_attempts then 'dead' else 'pending' end,
    available_at=?,last_error_code=?,lease_token=null,lease_until=null ` + owned);
  function deadline(now: number, duration: number) {
    if (duration <= 0 || !Number.isSafeInteger(duration + now)) throw new RangeError("Invalid lease");
    return now + duration;
  }
  return {
    enqueue(queue: string, key: string, payload: unknown, availableAt: number, maxAttempts: number) {
      if (!queue || !key || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError("Invalid job");
      const body = JSON.stringify(payload);
      if (body === undefined) throw new TypeError("Job payload must be JSON");
      const id = randomUUID();
      return insert.run(id, queue, key, body, availableAt, maxAttempts).changes === 1 ? id : null;
    },
    claim(queue: string, now: number, leaseMs: number): PersonalJob | undefined {
      const until = deadline(now, leaseMs);
      expire.run(queue, now);
      const token = randomUUID();
      const row = claim.get(token, until, queue, now, now);
      if (!row) return undefined;
      return { id: String(row.id), queue, payload: JSON.parse(String(row.payload)), attempts: Number(row.attempts), token };
    },
    heartbeat(job: PersonalJob, now: number, leaseMs: number) {
      return extend.run(deadline(now, leaseMs), job.id, job.token, now).changes === 1;
    },
    acknowledge(job: PersonalJob, now: number) {
      return ack.run(job.id, job.token, now).changes === 1;
    },
    retry(job: PersonalJob, now: number, delayMs: number, code: string) {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(code)) throw new TypeError("Expected a job error code");
      return fail.run(deadline(now, delayMs), code, job.id, job.token, now).changes === 1;
    },
  };
}
