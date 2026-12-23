// AP-02 db (specs/16 "## AP-02", LLD tests): settings do not leak across transactions on one
// connection (read on the pooled connection between transactions); unset settings return no rows;
// calc_app cannot update immutable tables; numeric round-trips as string. Plus the LLD behaviour:
// commit and rollback, nested calls (also started together), the calc_readonly pool and the
// DbConstraintError mapping (also for a rule a trigger raises without a constraint name). Rules: doc 05 §11.2, §11.3.
//
// These tests need the migrated dev database (they run in the dev box, never on a host).
// DATABASE_URL is the connection the dev stack injects. When it does not log in as calc_app the
// tests ask the server to switch role at connection start (`options=-crole=<role>`), which needs
// a login that may SET ROLE to calc_app and calc_readonly (the dev stack's database owner may);
// the unit under test still receives a plain Config and hands its URLs to the driver unchanged.
// DATABASE_READONLY_URL, when set, is used as it is for the calc_readonly pool.
// (confirm: the specs do not say how a test reaches the database as calc_app / calc_readonly.)
// Rows written here are rolled back, or deleted by the test that committed them (iam.throttles,
// keys prefixed "ap02-test-").
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { DatabaseError, Pool } from "pg";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/index.js";
import type { Config } from "../config/index.js";
import { DbConstraintError, createDb } from "./index.js";
import type { Actor, Database, Db } from "./index.js";

const USER_ID = "0193a1b2-c3d4-7e5f-8a6b-0123456789ab";
const PARTNER_ID = "0193a1b2-c3d4-7e5f-8a6b-ba9876543210";
const SYSTEM: Actor = { kind: "system" };
const STAFF: Actor = { kind: "staff", userId: USER_ID };
const PARTNER: Actor = { kind: "partner", userId: USER_ID, partnerId: PARTNER_ID };

/** The URL as given when it already logs in as `role`, else with a role switch at connection start. */
function urlAs(url: string, role: string): string {
  const parsed = new URL(url);
  const user = parsed.searchParams.getAll("user").at(-1) ?? decodeURIComponent(parsed.username);
  if (user === role) return url;
  parsed.searchParams.set("options", `-crole=${role}`);
  return parsed.toString();
}

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === "") {
    throw new Error("AP-02 db tests need DATABASE_URL (the migrated dev database); run them in the dev box");
  }
  return url;
}

/** A Config whose `db` part points at the test database; every other value is a made-up fixture. */
function testConfig(poolMax: number): Config {
  const url = requireDatabaseUrl();
  const readonlyUrl = process.env.DATABASE_READONLY_URL;
  return loadConfig({
    NODE_ENV: "development",
    HTTP_HOST: "127.0.0.1",
    HTTP_PORT: "3000",
    PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: urlAs(url, "calc_app"),
    DATABASE_READONLY_URL: readonlyUrl !== undefined && readonlyUrl !== "" ? readonlyUrl : urlAs(url, "calc_readonly"),
    DATABASE_POOL_MAX: String(poolMax),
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

interface Settings {
  actor_kind: string | null;
  user_id: string | null;
  partner_id: string | null;
  role_name: string;
  backend_pid: number;
}

async function readSettings(trx: Db): Promise<Settings> {
  const result = await sql<Settings>`
    select current_setting('app.actor_kind', true) as actor_kind,
           current_setting('app.user_id', true) as user_id,
           current_setting('app.partner_id', true) as partner_id,
           current_user::text as role_name,
           pg_backend_pid() as backend_pid`.execute(trx);
  const row = result.rows[0];
  if (row === undefined) throw new Error("no settings row");
  return row;
}

async function transactionId(trx: Db): Promise<string> {
  const result = await sql<{ id: string }>`select pg_current_xact_id()::text as id`.execute(trx);
  const row = result.rows[0];
  if (row === undefined) throw new Error("no transaction id row");
  return row.id;
}

function throttleKey(): string {
  return `ap02-test-${randomUUID()}`;
}

async function insertThrottle(trx: Db, keyHash: string, hitCount = 1): Promise<void> {
  await trx
    .insertInto("iam.throttles")
    .values({ key_hash: keyHash, window_started_at: "2026-01-01T00:00:00Z", hit_count: hitCount })
    .execute();
}

async function throttleExists(trx: Db, keyHash: string): Promise<boolean> {
  const rows = await trx.selectFrom("iam.throttles").select("key_hash").where("key_hash", "=", keyHash).execute();
  return rows.length === 1;
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

/** An error shaped as node-postgres raises it, for the violation kinds that need no real table. */
function databaseError(code: string, constraint: string | undefined): DatabaseError {
  const error = new pg.DatabaseError("fixture", 7, "error");
  error.code = code;
  error.constraint = constraint;
  return error;
}

// One connection per pool: every transaction of `db` runs on the same pooled connection, which
// is what the leak tests need.
let db: Database;

// The unit keeps its pools to itself. The leak tests must read the pooled connection between
// transactions, where withTransaction has set nothing, so the driver's Pool.connect is wrapped
// for this file to remember which pool handed out a connection last.
const poolConnect = pg.Pool.prototype.connect;
let lastPool: Pool | undefined;

interface Leftover {
  actor_kind: string | null;
  user_id: string | null;
  partner_id: string | null;
  policy_actor_kind: string | null;
  policy_user_id: string | null;
  policy_partner_id: string | null;
  role_name: string;
  backend_pid: number;
  visible_class_count: string;
}

/**
 * Runs `fn` in a transaction of the unit, then reads the same pooled connection outside any
 * transaction: what the transaction left behind on it.
 */
async function leftoverAfter(actor: Actor, fn: (trx: Db) => Promise<unknown>): Promise<{ pid: number; left: Leftover }> {
  let pid: number | undefined;
  try {
    await db.withTransaction(actor, async (trx) => {
      pid = (await readSettings(trx)).backend_pid;
      await fn(trx);
    });
  } catch {
    // a rolled-back transaction is one of the cases
  }
  const pool = lastPool; // the calc_app pool: withTransaction was the last to take a connection
  if (pool === undefined || pid === undefined) throw new Error("the transaction did not take a pooled connection");
  const result = await pool.query<Leftover>(`
    select current_setting('app.actor_kind', true) as actor_kind,
           current_setting('app.user_id', true) as user_id,
           current_setting('app.partner_id', true) as partner_id,
           platform.actor_kind() as policy_actor_kind,
           platform.actor_user_id()::text as policy_user_id,
           platform.actor_partner_id()::text as policy_partner_id,
           current_user::text as role_name,
           pg_backend_pid() as backend_pid,
           (select count(*) from catalog.vehicle_classes)::text as visible_class_count`);
  const left = result.rows[0];
  if (left === undefined) throw new Error("no leftover row");
  return { pid, left };
}

function expectNothingLeft(pid: number, left: Leftover): void {
  expect(left.backend_pid).toBe(pid); // the very connection the transaction ran on
  expect(left.role_name).toBe("calc_app");
  // a transaction-local setting reverts to the empty string (or to unset on a new connection)
  expect(left.actor_kind ?? "").toBe("");
  expect(left.user_id ?? "").toBe("");
  expect(left.partner_id ?? "").toBe("");
  expect(left.policy_actor_kind).toBeNull();
  expect(left.policy_user_id).toBeNull();
  expect(left.policy_partner_id).toBeNull();
  expect(left.visible_class_count).toBe("0"); // no actor, no policy matches: fail closed
}

beforeAll(() => {
  pg.Pool.prototype.connect = function connect(this: Pool, ...args: unknown[]): unknown {
    lastPool = this;
    return (poolConnect as unknown as (...inner: unknown[]) => unknown).apply(this, args);
  } as unknown as typeof poolConnect;
  db = createDb(testConfig(1));
});

afterAll(async () => {
  await db.close();
  pg.Pool.prototype.connect = poolConnect;
});

describe("withTransaction: actor settings", () => {
  it("runs as calc_app with the three settings of the actor", async () => {
    const seen = await db.withTransaction(PARTNER, readSettings);
    expect(seen.role_name).toBe("calc_app");
    expect(seen.actor_kind).toBe("partner");
    expect(seen.user_id).toBe(USER_ID);
    expect(seen.partner_id).toBe(PARTNER_ID);
  });

  it("sets an absent user id and partner id to the empty string, which the policies read as no id", async () => {
    const seen = await db.withTransaction(SYSTEM, async (trx) => {
      const settings = await readSettings(trx);
      const ids = await sql<{ user_id: string | null; partner_id: string | null }>`
        select platform.actor_user_id()::text as user_id, platform.actor_partner_id()::text as partner_id`.execute(trx);
      return { settings, ids: ids.rows[0] };
    });
    expect(seen.settings.actor_kind).toBe("system");
    expect(seen.settings.user_id).toBe("");
    expect(seen.settings.partner_id).toBe("");
    expect(seen.ids).toEqual({ user_id: null, partner_id: null });
  });

  it("leaves no setting on the pooled connection after a committed transaction", async () => {
    const { pid, left } = await leftoverAfter(PARTNER, async (trx) => {
      // the transaction itself does see rows, so the empty read afterwards is the settings going
      const seen = await trx.selectFrom("catalog.vehicle_classes").select("vehicle_class_code").execute();
      expect(seen.length).toBeGreaterThan(0);
    });
    expectNothingLeft(pid, left);
  });

  it("leaves no setting on the pooled connection after a rolled-back transaction", async () => {
    const { pid, left } = await leftoverAfter(PARTNER, async () => {
      throw new Error("rollback fixture");
    });
    expectNothingLeft(pid, left);
  });

  it("leaves no setting on the pooled connection after a transaction with nested calls", async () => {
    const { pid, left } = await leftoverAfter(STAFF, async () => {
      await db.withTransaction(STAFF, readSettings);
      await caught(
        db.withTransaction(STAFF, async () => {
          throw new Error("inner fixture");
        }),
      );
    });
    expectNothingLeft(pid, left);
  });

  it("gives an actor with fewer ids none of the ids of the transaction before it", async () => {
    // user and partner id set, then an actor that names neither: read through the policy functions
    await db.withTransaction(PARTNER, readSettings);
    const ids = await db.withTransaction(SYSTEM, async (trx) => {
      const result = await sql<{ user_id: string | null; partner_id: string | null }>`
        select platform.actor_user_id()::text as user_id, platform.actor_partner_id()::text as partner_id`.execute(trx);
      return result.rows[0];
    });
    expect(ids).toEqual({ user_id: null, partner_id: null });
  });

  it("does not leak the settings of one transaction into the next on the same connection", async () => {
    const first = await db.withTransaction(PARTNER, readSettings);
    const second = await db.withTransaction(SYSTEM, readSettings);
    expect(second.backend_pid).toBe(first.backend_pid);
    expect(second.actor_kind).toBe("system");
    expect(second.user_id).toBe("");
    expect(second.partner_id).toBe("");
  });

  it("does not leak the settings of a rolled-back transaction either", async () => {
    const failure = new Error("rollback fixture");
    let firstPid: number | undefined;
    const error = await caught(
      db.withTransaction(PARTNER, async (trx) => {
        firstPid = (await readSettings(trx)).backend_pid;
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    const next = await db.withTransaction({ kind: "agent", userId: USER_ID }, readSettings);
    expect(next.backend_pid).toBe(firstPid);
    expect(next.actor_kind).toBe("agent");
    expect(next.partner_id).toBe("");
  });

  it("scopes rows by the actor: system reads the throttles table, a partner sees no row of it", async () => {
    const key = throttleKey();
    const failure = new Error("rollback fixture");
    const error = await caught(
      db.withTransaction(SYSTEM, async (trx) => {
        await insertThrottle(trx, key);
        expect(await throttleExists(trx, key)).toBe(true);
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    const partnerRows = await db.withTransaction(PARTNER, (trx) => trx.selectFrom("iam.throttles").select("key_hash").execute());
    expect(partnerRows).toEqual([]);
  });
});

describe("unset settings (a calc_app connection that did not go through withTransaction)", () => {
  it("returns no rows, before and after the unit used its own connection", async () => {
    const visible = await db.withTransaction(STAFF, (trx) =>
      trx.selectFrom("catalog.vehicle_classes").select("vehicle_class_code").execute(),
    );
    expect(visible.length).toBeGreaterThan(0);

    const client = new pg.Client({ connectionString: urlAs(requireDatabaseUrl(), "calc_app") });
    await client.connect();
    try {
      const who = await client.query<{ role_name: string; actor_kind: string | null }>(
        "select current_user::text as role_name, platform.actor_kind() as actor_kind",
      );
      expect(who.rows[0]).toEqual({ role_name: "calc_app", actor_kind: null });
      const rows = await client.query("select vehicle_class_code from catalog.vehicle_classes");
      expect(rows.rows).toEqual([]);
      const settings = await client.query("select setting_key from platform.settings");
      expect(settings.rows).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe("withTransaction: commit and rollback", () => {
  it("returns the value of fn and commits its writes", async () => {
    const key = throttleKey();
    try {
      const returned = await db.withTransaction(SYSTEM, async (trx) => {
        await insertThrottle(trx, key);
        return "done";
      });
      expect(returned).toBe("done");
      expect(await db.withTransaction(SYSTEM, (trx) => throttleExists(trx, key))).toBe(true);
    } finally {
      await db.withTransaction(SYSTEM, (trx) => trx.deleteFrom("iam.throttles").where("key_hash", "=", key).execute());
    }
    expect(await db.withTransaction(SYSTEM, (trx) => throttleExists(trx, key))).toBe(false);
  });

  it("rolls back every write and rethrows the same error when fn throws", async () => {
    const key = throttleKey();
    const failure = new Error("rollback fixture");
    const error = await caught(
      db.withTransaction(SYSTEM, async (trx) => {
        await insertThrottle(trx, key);
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    expect(await db.withTransaction(SYSTEM, (trx) => throttleExists(trx, key))).toBe(false);
  });
});

describe("withTransaction: nested calls", () => {
  it("reuses the outer transaction", async () => {
    const ids = await db.withTransaction(STAFF, async (outer) => {
      const outerId = await transactionId(outer);
      const outerPid = (await readSettings(outer)).backend_pid;
      const inner = await db.withTransaction(STAFF, async (trx) => ({
        id: await transactionId(trx),
        settings: await readSettings(trx),
      }));
      return { outerId, outerPid, inner };
    });
    expect(ids.inner.id).toBe(ids.outerId);
    expect(ids.inner.settings.backend_pid).toBe(ids.outerPid);
    expect(ids.inner.settings.actor_kind).toBe("staff");
    expect(ids.inner.settings.user_id).toBe(USER_ID);
  });

  it("rolls a failed nested call back to its savepoint and leaves the outer transaction usable", async () => {
    const kept = throttleKey();
    const dropped = throttleKey();
    const innerFailure = new Error("inner fixture");
    const outerFailure = new Error("outer fixture");
    const seen: { innerError?: unknown; keptInside?: boolean; droppedInside?: boolean } = {};
    const error = await caught(
      db.withTransaction(SYSTEM, async (outer) => {
        await insertThrottle(outer, kept);
        seen.innerError = await caught(
          db.withTransaction(SYSTEM, async (inner) => {
            await insertThrottle(inner, dropped);
            throw innerFailure;
          }),
        );
        seen.keptInside = await throttleExists(outer, kept);
        seen.droppedInside = await throttleExists(outer, dropped);
        throw outerFailure; // leave nothing behind
      }),
    );
    expect(error).toBe(outerFailure);
    expect(seen.innerError).toBe(innerFailure);
    expect(seen.keptInside).toBe(true);
    expect(seen.droppedInside).toBe(false);
  });

  it("keeps the writes of a nested call that succeeded, inside the outer transaction only", async () => {
    const key = throttleKey();
    const outerFailure = new Error("outer fixture");
    let insideOuter: boolean | undefined;
    const error = await caught(
      db.withTransaction(SYSTEM, async (outer) => {
        await db.withTransaction(SYSTEM, (inner) => insertThrottle(inner, key));
        insideOuter = await throttleExists(outer, key);
        throw outerFailure;
      }),
    );
    expect(error).toBe(outerFailure);
    expect(insideOuter).toBe(true);
    expect(await db.withTransaction(SYSTEM, (trx) => throttleExists(trx, key))).toBe(false);
  });

  it("runs nested calls started together one after the other, each under a savepoint of its own", async () => {
    const first = throttleKey();
    const second = throttleKey();
    const outerFailure = new Error("outer fixture");
    const seen: { results?: string[]; first?: boolean; second?: boolean; order: string[] } = { order: [] };
    const error = await caught(
      db.withTransaction(SYSTEM, async (outer) => {
        seen.results = await Promise.all([
          db.withTransaction(SYSTEM, async (trx) => {
            seen.order.push("first starts");
            await insertThrottle(trx, first);
            seen.order.push("first ends");
            return "first";
          }),
          db.withTransaction(SYSTEM, async (trx) => {
            seen.order.push("second starts");
            await insertThrottle(trx, second);
            await throttleExists(trx, second); // the second call outlasts the first
            seen.order.push("second ends");
            return "second";
          }),
        ]);
        seen.first = await throttleExists(outer, first);
        seen.second = await throttleExists(outer, second);
        throw outerFailure; // leave nothing behind
      }),
    );
    // without the ordering, releasing the first savepoint destroys the second and the outer call
    // rejects with SQLSTATE 3B001 although nothing failed
    expect(error).toBe(outerFailure);
    expect(seen.results).toEqual(["first", "second"]);
    expect(seen.order).toEqual(["first starts", "first ends", "second starts", "second ends"]);
    expect(seen.first).toBe(true);
    expect(seen.second).toBe(true);
  });

  it("keeps the writes of a nested call when a sibling started with it fails", async () => {
    const dropped = throttleKey();
    const kept = throttleKey();
    const innerFailure = new Error("inner fixture");
    const outerFailure = new Error("outer fixture");
    const seen: { settled?: PromiseSettledResult<void>[]; dropped?: boolean; kept?: boolean } = {};
    const error = await caught(
      db.withTransaction(SYSTEM, async (outer) => {
        seen.settled = await Promise.allSettled([
          db.withTransaction(SYSTEM, async (trx) => {
            await insertThrottle(trx, dropped);
            await throttleExists(trx, dropped); // fails after the sibling has been started
            throw innerFailure;
          }),
          db.withTransaction(SYSTEM, (trx) => insertThrottle(trx, kept)),
        ]);
        seen.dropped = await throttleExists(outer, dropped);
        seen.kept = await throttleExists(outer, kept);
        throw outerFailure;
      }),
    );
    expect(error).toBe(outerFailure);
    expect(seen.settled?.[0]).toEqual({ status: "rejected", reason: innerFailure });
    expect(seen.settled?.[1]?.status).toBe("fulfilled");
    expect(seen.dropped).toBe(false);
    // without the ordering, the rollback to the first savepoint undoes the sibling's write too
    expect(seen.kept).toBe(true);
  });

  it("lets a nested call make nested calls of its own, also started together", async () => {
    const keys = [throttleKey(), throttleKey(), throttleKey()];
    const [a, b, c] = keys as [string, string, string];
    const innerFailure = new Error("inner fixture");
    const outerFailure = new Error("outer fixture");
    const seen: { inside?: boolean[] } = {};
    const error = await caught(
      db.withTransaction(SYSTEM, async (outer) => {
        await db.withTransaction(SYSTEM, async (middle) => {
          await insertThrottle(middle, a);
          await Promise.allSettled([
            db.withTransaction(SYSTEM, (trx) => insertThrottle(trx, b)),
            db.withTransaction(SYSTEM, async (trx) => {
              await insertThrottle(trx, c);
              throw innerFailure;
            }),
          ]);
        });
        seen.inside = await Promise.all(keys.map((key) => throttleExists(outer, key)));
        throw outerFailure;
      }),
    );
    expect(error).toBe(outerFailure);
    expect(seen.inside).toEqual([true, true, false]);
  });

  it.each<[string, Actor, Actor]>([
    ["another kind", STAFF, { kind: "system", userId: USER_ID }],
    ["another user", STAFF, { kind: "staff", userId: PARTNER_ID }],
    ["another partner", PARTNER, { kind: "partner", userId: USER_ID, partnerId: USER_ID }],
    ["a dropped partner", PARTNER, { kind: "partner", userId: USER_ID }],
  ])("refuses a nested call with %s and never runs its fn", async (_name, outerActor, innerActor) => {
    let innerRan = false;
    const result = await db.withTransaction(outerActor, async (outer) => {
      const error = await caught(
        db.withTransaction(innerActor, async () => {
          innerRan = true;
        }),
      );
      return { error, after: await readSettings(outer) };
    });
    expect(result.error).toBeInstanceOf(Error);
    expect(innerRan).toBe(false);
    // the outer transaction is intact and still acts as the outer actor
    expect(result.after.actor_kind).toBe(outerActor.kind);
    expect(result.after.user_id).toBe(outerActor.userId ?? "");
    expect(result.after.partner_id).toBe(outerActor.partnerId ?? "");
  });

  it("starts a transaction of its own once the outer one has ended", async () => {
    const outerId = await db.withTransaction(STAFF, transactionId);
    const laterId = await db.withTransaction(SYSTEM, transactionId);
    expect(laterId).not.toBe(outerId);
  });
});

describe("immutable tables", () => {
  it("calc_app cannot update platform.audit_log", async () => {
    const error = await caught(
      db.withTransaction(SYSTEM, (trx) => trx.updateTable("platform.audit_log").set({ action_name: "ap02_test" }).execute()),
    );
    expect(error).toBeInstanceOf(pg.DatabaseError);
    expect((error as DatabaseError).code).toBe("42501"); // insufficient_privilege
  });

  it("calc_app cannot delete from commission.entries", async () => {
    const error = await caught(db.withTransaction(SYSTEM, (trx) => trx.deleteFrom("commission.entries").execute()));
    expect(error).toBeInstanceOf(pg.DatabaseError);
    expect((error as DatabaseError).code).toBe("42501");
  });
});

describe("numeric values", () => {
  it("come back as the exact strings, never as floats", async () => {
    const row = await db.withTransaction(SYSTEM, async (trx) => {
      const result = await sql<{ amount: unknown; percent: unknown; big: unknown }>`
        select 1234.50::numeric(12,2) as amount, 18.000::numeric(7,3) as percent,
               9999999999.99::numeric(12,2) as big`.execute(trx);
      return result.rows[0];
    });
    expect(row).toEqual({ amount: "1234.50", percent: "18.000", big: "9999999999.99" });
  });

  it("round-trip as strings through a parameter", async () => {
    const row = await db.withTransaction(SYSTEM, async (trx) => {
      const result = await sql<{ amount: unknown; percent: unknown }>`
        select ${"0.10"}::numeric(12,2) + ${"0.20"}::numeric(12,2) as amount,
               ${"12.500"}::numeric(7,3) as percent`.execute(trx);
      return result.rows[0];
    });
    expect(row).toEqual({ amount: "0.30", percent: "12.500" });
  });
});

describe("DbConstraintError", () => {
  it("maps a unique violation to the constraint name", async () => {
    const key = throttleKey();
    const error = await caught(
      db.withTransaction(SYSTEM, async (trx) => {
        await insertThrottle(trx, key);
        await insertThrottle(trx, key);
      }),
    );
    expect(error).toBeInstanceOf(DbConstraintError);
    expect((error as DbConstraintError).constraintName).toBe("pk_throttles");
    expect(await db.withTransaction(SYSTEM, (trx) => throttleExists(trx, key))).toBe(false);
  });

  it("maps a check violation to the constraint name", async () => {
    const error = await caught(db.withTransaction(SYSTEM, (trx) => insertThrottle(trx, throttleKey(), 0)));
    expect(error).toBeInstanceOf(DbConstraintError);
    expect((error as DbConstraintError).constraintName).toBe("ck_throttles_hit_count");
  });

  it("maps a foreign-key violation to the constraint name", async () => {
    // iam.consents admits only the caller's own row (policy_consents_self: partner or agent, own
    // user_id), so the actor is the user the row names; that user does not exist in iam.users.
    const missingUserId = randomUUID();
    const error = await caught(
      db.withTransaction({ kind: "partner", userId: missingUserId }, (trx) =>
        trx
          .insertInto("iam.consents")
          .values({ user_id: missingUserId, purpose: "ap02_test", notice_version: "ap02-test" })
          .execute(),
      ),
    );
    expect(error).toBeInstanceOf(DbConstraintError);
    expect((error as DbConstraintError).constraintName).toBe("fk_consents_user_id");
  });

  it.each([
    ["unique", "23505", "uq_fixture"],
    ["foreign-key", "23503", "fk_fixture"],
    ["exclusion", "23P01", "ex_fixture"],
    ["check", "23514", "ck_fixture"],
  ])("maps a %s violation raised by the driver (SQLSTATE %s)", async (_kind, code, constraint) => {
    const error = await caught(
      db.withTransaction(SYSTEM, async () => {
        throw databaseError(code, constraint);
      }),
    );
    expect(error).toBeInstanceOf(DbConstraintError);
    expect((error as DbConstraintError).constraintName).toBe(constraint);
    expect((error as DbConstraintError).name).toBe("DbConstraintError");
  });

  it("maps a check violation a trigger raises without a constraint name (SQLSTATE 23514, no constraint)", async () => {
    // the migrations raise their business rules this way: `raise exception … using errcode = 'check_violation'`
    const marker = `ap02-test-${randomUUID()}`;
    const raw = await caught(
      db.withTransaction(SYSTEM, (trx) =>
        sql`do $$ begin raise exception 'rule fixture %', ${sql.lit(marker)} using errcode = 'check_violation'; end $$`.execute(trx),
      ),
    );
    expect(raw).toBeInstanceOf(DbConstraintError);
    expect((raw as DbConstraintError).constraintName).toBe("");
    const text = [String(raw), (raw as Error).message, JSON.stringify(raw), (raw as Error).stack ?? ""].join("\n");
    expect(text).not.toContain(marker);
  });

  it("maps a check violation the driver reports with no constraint", async () => {
    const error = await caught(
      db.withTransaction(SYSTEM, async () => {
        throw databaseError("23514", undefined);
      }),
    );
    expect(error).toBeInstanceOf(DbConstraintError);
    expect((error as DbConstraintError).constraintName).toBe("");
  });

  it("maps the violation of a nested call, so the caller can translate it and carry on", async () => {
    const key = throttleKey();
    const outerFailure = new Error("outer fixture");
    const seen: { innerError?: unknown; stillThere?: boolean } = {};
    const error = await caught(
      db.withTransaction(SYSTEM, async (outer) => {
        await insertThrottle(outer, key);
        seen.innerError = await caught(db.withTransaction(SYSTEM, (inner) => insertThrottle(inner, key)));
        seen.stillThere = await throttleExists(outer, key);
        throw outerFailure;
      }),
    );
    expect(error).toBe(outerFailure);
    expect(seen.innerError).toBeInstanceOf(DbConstraintError);
    expect((seen.innerError as DbConstraintError).constraintName).toBe("pk_throttles");
    expect(seen.stillThere).toBe(true);
  });

  it("does not carry the row values the database reports with the violation", async () => {
    const key = throttleKey();
    const error = await caught(
      db.withTransaction(SYSTEM, async (trx) => {
        await insertThrottle(trx, key);
        await insertThrottle(trx, key);
      }),
    );
    expect(error).toBeInstanceOf(DbConstraintError);
    const text = [String(error), (error as Error).message, JSON.stringify(error), (error as Error).stack ?? ""].join("\n");
    expect(text).not.toContain(key);
  });

  it("leaves other database errors and other errors as they are", async () => {
    const notNull = databaseError("23502", undefined); // not_null_violation is not in the mapped list
    expect(
      await caught(
        db.withTransaction(SYSTEM, async () => {
          throw notNull;
        }),
      ),
    ).toBe(notNull);

    const syntax = await caught(db.withTransaction(SYSTEM, (trx) => sql`select from where`.execute(trx)));
    expect(syntax).toBeInstanceOf(pg.DatabaseError);
    expect(syntax).not.toBeInstanceOf(DbConstraintError);

    const plain = new TypeError("not a database error");
    expect(
      await caught(
        db.withTransaction(SYSTEM, async () => {
          throw plain;
        }),
      ),
    ).toBe(plain);
  });
});

describe("withReadonly", () => {
  it("runs as calc_readonly and reads through the fixed policies with no actor set", async () => {
    const seen = await db.withReadonly(async (ro) => {
      const who = await sql<{ role_name: string; actor_kind: string | null }>`
        select current_user::text as role_name, current_setting('app.actor_kind', true) as actor_kind`.execute(ro);
      const classes = await ro.selectFrom("catalog.vehicle_classes").select("vehicle_class_code").execute();
      return { who: who.rows[0], classes };
    });
    expect(seen.who?.role_name).toBe("calc_readonly");
    expect(seen.who?.actor_kind ?? "").toBe("");
    expect(seen.classes.length).toBeGreaterThan(0);
  });

  it("returns the value of fn and rethrows its error", async () => {
    expect(await db.withReadonly(async () => 42)).toBe(42);
    const failure = new Error("readonly fixture");
    expect(
      await caught(
        db.withReadonly(async () => {
          throw failure;
        }),
      ),
    ).toBe(failure);
  });

  it("cannot read a table that holds PII or secrets", async () => {
    const error = await caught(db.withReadonly((ro) => ro.selectFrom("iam.users").select("user_id").execute()));
    expect(error).toBeInstanceOf(pg.DatabaseError);
    expect((error as DatabaseError).code).toBe("42501");
  });

  it("cannot write", async () => {
    const error = await caught(
      db.withReadonly((ro) => sql`insert into iam.throttles (key_hash, window_started_at) values (${throttleKey()}, now())`.execute(ro)),
    );
    expect(error).toBeInstanceOf(pg.DatabaseError);
    // 25006 read_only_sql_transaction or 42501 insufficient_privilege: either way the write is refused
    expect(["25006", "42501"]).toContain((error as DatabaseError).code);
  });

  it("does not see the actor of a surrounding withTransaction", async () => {
    const seen = await db.withTransaction(PARTNER, () =>
      db.withReadonly(async (ro) => {
        const result = await sql<{ role_name: string; actor_kind: string | null }>`
          select current_user::text as role_name, current_setting('app.actor_kind', true) as actor_kind`.execute(ro);
        return result.rows[0];
      }),
    );
    expect(seen?.role_name).toBe("calc_readonly");
    expect(seen?.actor_kind ?? "").toBe("");
  });
});

describe("close", () => {
  it("ends both pools: no transaction can be opened afterwards", async () => {
    const other = createDb(testConfig(2));
    expect(await other.withTransaction(SYSTEM, async () => "open")).toBe("open");
    expect(await other.withReadonly(async () => "open")).toBe("open");
    await other.close();
    expect(await caught(other.withTransaction(SYSTEM, async () => "closed"))).toBeInstanceOf(Error);
    expect(await caught(other.withReadonly(async () => "closed"))).toBeInstanceOf(Error);
  });
});

describe("dedicated business placement", () => {
  it("binds both pools to the same business", async () => {
    const query = sql<{ tenant: string; epoch: string }>`
      select current_setting('app.tenant_id') as tenant, current_setting('app.placement_epoch') as epoch`;
    const read = await db.withReadonly(async (trx) => (await query.execute(trx)).rows[0]);
    const write = await db.withTransaction(SYSTEM, async (trx) => (await query.execute(trx)).rows[0]);
    expect(read).toEqual({ tenant: expect.stringMatching(/^[0-9a-f-]{36}$/), epoch: "1" });
    expect(write).toEqual(read);
  });

  it.each([{ tenantId: USER_ID }, { epoch: 2 }])("denies mismatched placement %j before repository access", async (change) => {
    const config = testConfig(1);
    const other = createDb({ ...config, placement: { ...config.placement, ...change } });
    let called = false;
    const access = async () => { called = true; };
    try {
      await expect(other.withTransaction(SYSTEM, access)).rejects.toThrow("Business unavailable");
      await expect(other.withReadonly(access)).rejects.toThrow("Business unavailable");
      expect(called).toBe(false);
    } finally {
      await other.close();
    }
  });
});

it("restricts workspace rows to their owner even for another authenticated actor", async () => {
  const id = randomUUID();
  const owner: Actor = { kind: "agent", userId: randomUUID() };
  const other: Actor = { kind: "agent", userId: randomUUID() };
  try {
    await db.withTransaction(owner, async tx => {
      await sql`insert into workspace.workspaces (workspace_id,title,owner_user_id)
        values (${id},'Fixture',${owner.userId})`.execute(tx);
    });
    for (const actor of [owner, other]) {
      await db.withTransaction(actor, async tx => {
        const { rows } = await sql`select 1 from workspace.workspaces where workspace_id = ${id}`.execute(tx);
        expect(rows).toHaveLength(actor === owner ? 1 : 0);
        if (actor === other) {
          const result = await sql`delete from workspace.workspaces where workspace_id = ${id} returning workspace_id`.execute(tx);
          expect(result.rows).toHaveLength(0);
        }
      });
    }
  } finally {
    await db.withTransaction(SYSTEM, async tx => {
      await sql`delete from workspace.workspaces where workspace_id = ${id}`.execute(tx);
    });
  }
});
