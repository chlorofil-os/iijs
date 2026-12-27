// AP-02 db: the pools, the Kysely instances and the two ways into PostgreSQL (specs/16 "## AP-02";
// rules: doc 05 §11.2 and §11.3, doc 14 §2 rule 6).
//
// This file is the only place in the server that opens a transaction, calls set_config or touches
// a pool. Every statement of the server runs either inside withTransaction (role calc_app, actor
// settings set for that transaction only) or inside withReadonly (role calc_readonly).
import { AsyncLocalStorage } from "node:async_hooks";
import { Kysely, PostgresDialect, sql } from "kysely";
import type { DatabaseConnection, Driver, Transaction } from "kysely";
import pg from "pg";
import type { Pool } from "pg";
import { configurePgTypes } from "../../db/pg-types.js";
import type { DB } from "../../db/types.js";
import type { Config } from "../config/index.js";

export type ActorKind = "staff" | "system" | "partner" | "agent" | "authentication";

/**
 * Who a transaction acts as. Derived server-side from the session (IAM-04), never from input.
 * `system` is for jobs and seeds; `authentication` only for IAM units before a session exists.
 */
export interface Actor {
  kind: ActorKind;
  userId?: string;
  partnerId?: string;
}

/** The transaction handed to `fn` of withTransaction: the only handle a unit queries through. */
export type Db = Transaction<DB>;

/**
 * The handle handed to `fn` of withReadonly: select builders and raw `sql` reads.
 * (confirm: the LLD names `ReadonlyDb` without defining it. This is the read part of the Kysely
 * transaction type; the calc_readonly role and the read-only transaction are what refuse a write.)
 */
export type ReadonlyDb = Pick<Transaction<DB>, "selectFrom" | "selectNoFrom" | "getExecutor">;

/**
 * A unique, foreign-key, exclusion or check violation, named by its constraint. Callers translate
 * the name to a problem code. It carries the constraint name only: the message and detail the
 * database reports quote row values (doc 05 §11.4: a duplicate-key or FK error tells a caller
 * that a row they cannot see exists), so they are left behind.
 *
 * `constraintName` is the empty string when the database names no constraint: the business rules
 * the migrations raise from triggers (`raise exception … using errcode = 'check_violation'`)
 * carry SQLSTATE 23514 and no constraint name.
 * (confirm: the LLD maps every check violation to DbConstraintError(constraintName) and does not
 * say what the name of such a rule is. The empty string is the smallest answer; a caller can tell
 * these rules apart only once the triggers name them with `using constraint = …`.)
 */
export class DbConstraintError extends Error {
  readonly constraintName: string;

  constructor(constraintName: string) {
    super(constraintName === "" ? "database constraint violated (not named by the database)" : `database constraint violated: ${constraintName}`);
    this.name = "DbConstraintError";
    this.constraintName = constraintName;
  }
}

/**
 * The unit as AP-00 builds it.
 * (confirm: the HLD lists withTransaction and withReadonly but not how they get their pools or
 * how AP-00 "closes the pool" on stop. createDb(config) and close() are the smallest answer.)
 */
export interface Database {
  /**
   * Runs `fn` in one transaction as `actor`: COMMIT when it resolves, ROLLBACK when it rejects.
   * A call made while a transaction of this unit is already open on the same async path reuses
   * that transaction under a savepoint; it must name the same actor. Nested calls started
   * together inside one callback run one after the other.
   */
  withTransaction<T>(actor: Actor, fn: (trx: Db) => Promise<T>): Promise<T>;
  /** Runs `fn` in a read-only transaction on the calc_readonly pool (no actor: fixed policies). */
  withReadonly<T>(fn: (db: ReadonlyDb) => Promise<T>): Promise<T>;
  /**
   * Calls `onNotify` for every NOTIFY on `channel` (a lower-case identifier), until the returned function is called.
   * All channels share one dedicated calc_app connection, opened on the first call. When that connection breaks it
   * is opened again after a growing delay, and every handler is called once it is back: a NOTIFY sent meanwhile is
   * lost, so a reconnect counts as a change. Optional, so a test double of this unit need not offer it.
   * (TAR-04 behaviour 6: the fan-out of a tariff change to every process.)
   */
  listen?(channel: string, onNotify: () => void): () => void;
  /** Ends both pools and the listening connection. No call may follow. */
  close(): Promise<void>;
}

// SQLSTATE class 23 codes that map to DbConstraintError (LLD "Errors"). not_null_violation
// (23502) and restrict_violation (23001) are not in the LLD list and stay as the driver raised them.
const CONSTRAINT_VIOLATION_CODES: ReadonlySet<string> = new Set([
  "23505", // unique_violation
  "23503", // foreign_key_violation
  "23P01", // exclusion_violation
  "23514", // check_violation
]);

function mapError(error: unknown): unknown {
  if (
    error instanceof pg.DatabaseError &&
    error.code !== undefined &&
    CONSTRAINT_VIOLATION_CODES.has(error.code)
  ) {
    // No constraint name: a rule raised from a trigger (see DbConstraintError).
    return new DbConstraintError(error.constraint ?? "");
  }
  return error;
}

/**
 * The PostgreSQL dialect with `mapError` on every query, so a unit can catch the constraint its own
 * statement broke while the transaction is still open.
 */
class MappedDialect extends PostgresDialect {
  override createDriver(): Driver {
    const driver = super.createDriver();
    const acquire = driver.acquireConnection.bind(driver);
    const mapped = new WeakSet<DatabaseConnection>();
    driver.acquireConnection = async (options) => {
      const connection = await acquire(options);
      if (!mapped.has(connection)) {
        const run = connection.executeQuery.bind(connection);
        connection.executeQuery = async (...args: Parameters<typeof run>) => run(...args).catch((error: unknown) => {
          throw mapError(error);
        }) as never;
        mapped.add(connection);
      }
      return connection;
    };
    return driver;
  }
}

/**
 * The scope of the current async path: the transaction itself (no parent) or one nested call
 * (a savepoint) inside it.
 */
interface OpenTransaction {
  readonly trx: Db;
  readonly actor: Actor;
  /** The scope this savepoint was taken in; undefined for the transaction itself. */
  readonly parent: OpenTransaction | undefined;
  /** Numbers the savepoints of the whole transaction; shared by all its scopes. */
  readonly savepoints: { count: number };
  /** False once the callback of this scope has settled. */
  open: boolean;
  /**
   * Settles when the last nested call started in this scope has released or rolled back its
   * savepoint. Never rejects. The next nested call of this scope waits for it.
   */
  tail: Promise<void>;
}

function sameActor(a: Actor, b: Actor): boolean {
  return a.kind === b.kind && a.userId === b.userId && a.partnerId === b.partnerId;
}

function createPool(connectionString: string, max: number): Pool {
  // The URL goes to the driver unchanged (AP-01 checked the role this URL logs in as).
  const pool = new pg.Pool({ connectionString, max });
  // node-postgres emits "error" on the pool when an idle connection breaks, and an unhandled
  // "error" event ends the process. The pool has already discarded that connection.
  // (confirm: the event is dropped here; AP-15 observability is not a dependency of this unit.)
  pool.on("error", () => {});
  // A connection that breaks while it is in use emits on the client instead: its query rejects and the
  // pool drops it, so the event itself needs no handling, only a listener.
  pool.on("connect", (client) => client.on("error", () => {}));
  return pool;
}

export function createDb(config: Config): Database {
  // numeric, int8, timestamps, dates and intervals come back as their exact text (LLD behaviour 4):
  // money and percentages cross this boundary as strings, never as floats.
  configurePgTypes();

  // (confirm: one DATABASE_POOL_MAX is given; it is applied to each of the two pools.)
  const app = new Kysely<DB>({ dialect: new MappedDialect({ pool: createPool(config.db.appUrl, config.db.poolMax) }) });
  const readonly = new Kysely<DB>({
    dialect: new MappedDialect({ pool: createPool(config.db.readonlyUrl, config.db.poolMax) }),
  });
  const current = new AsyncLocalStorage<OpenTransaction>();

  // Nested calls made in one scope run one after the other, in the order they were made.
  // PostgreSQL savepoints are a stack: RELEASE or ROLLBACK TO of a savepoint also destroys every
  // savepoint taken after it. Two sibling calls started together (Promise.all) would otherwise
  // hold savepoint 1 and savepoint 2 at once, and the end of the first would end the second.
  // Each nested call is a scope of its own, so a call made inside it does not wait for it.
  // (Statements the outer callback itself runs while a nested call is in flight are not ordered
  // by this: they land inside that call's savepoint.)
  async function nested<T>(scope: OpenTransaction, actor: Actor, fn: (trx: Db) => Promise<T>): Promise<T> {
    if (!sameActor(scope.actor, actor)) {
      // (confirm: the LLD gives no error type for this; it is a programming error, not a problem code.)
      throw new Error("withTransaction: a nested call may not change the actor");
    }
    const previous = scope.tail;
    let finished: () => void = () => {};
    scope.tail = new Promise<void>((resolve) => {
      finished = resolve;
    });
    await previous;
    try {
      if (!scope.open) {
        // The enclosing callback settled without awaiting this call.
        throw new Error("withTransaction: the enclosing transaction ended before this nested call started");
      }
      scope.savepoints.count += 1;
      const savepoint = sql.raw(`ap02_savepoint_${scope.savepoints.count}`);
      await sql`savepoint ${savepoint}`.execute(scope.trx);
      const inner: OpenTransaction = {
        trx: scope.trx,
        actor: scope.actor,
        parent: scope,
        savepoints: scope.savepoints,
        open: true,
        tail: Promise.resolve(),
      };
      let result: T;
      try {
        try {
          result = await current.run(inner, () => fn(scope.trx));
        } finally {
          inner.open = false;
        }
      } catch (error) {
        try {
          await sql`rollback to savepoint ${savepoint}`.execute(scope.trx);
          await sql`release savepoint ${savepoint}`.execute(scope.trx);
        } catch {
          // The connection is gone or the transaction cannot continue; the outer transaction
          // fails on its next statement or at COMMIT. The error of fn is the one to report.
        }
        throw mapError(error);
      }
      try {
        await sql`release savepoint ${savepoint}`.execute(scope.trx);
      } catch (error) {
        throw mapError(error);
      }
      return result;
    } finally {
      finished();
    }
  }

  async function withTransaction<T>(actor: Actor, fn: (trx: Db) => Promise<T>): Promise<T> {
    // The innermost scope of this async path that is still open; a finished savepoint scope
    // hands a late call to the scope around it.
    let scope = current.getStore();
    while (scope !== undefined && !scope.open) scope = scope.parent;
    if (scope !== undefined) return nested(scope, actor, fn);

    try {
      // BEGIN on a calc_app connection; COMMIT when the callback resolves, ROLLBACK when it rejects.
      return await app.transaction().execute(async (trx) => {
        await bindPlacement(trx, true);
        // Transaction-local (third argument true): the settings revert at COMMIT or ROLLBACK, so
        // the next transaction on this pooled connection starts with none and matches no policy.
        // Never SET, never set_config(…, false). An absent id is the empty string, which
        // platform.actor_user_id() and platform.actor_partner_id() read as no id.
        await sql`select set_config('app.actor_kind', ${actor.kind}, true),
                         set_config('app.user_id', ${actor.userId ?? ""}, true),
                         set_config('app.partner_id', ${actor.partnerId ?? ""}, true)`.execute(trx);
        const store: OpenTransaction = {
          trx,
          actor: { kind: actor.kind, userId: actor.userId, partnerId: actor.partnerId },
          parent: undefined,
          savepoints: { count: 0 },
          open: true,
          tail: Promise.resolve(),
        };
        try {
          return await current.run(store, () => fn(trx));
        } finally {
          // Work that outlives fn on this async path must not reuse a finished transaction.
          store.open = false;
        }
      });
    } catch (error) {
      throw mapError(error);
    }
  }

  // Development may discover the dedicated database identity once from the writer.
  // A replica must agree even if the first request is a read.
  let tenantId = config.placement.tenantId;
  async function bindPlacement(trx: Db, write: boolean): Promise<void> {
    if (tenantId === null && !write) {
      const first = await sql<{ tenant_id: string }>`select tenant_id from iam.business_placement where is_active`.execute(app);
      tenantId ??= first.rows[0]?.tenant_id ?? null;
      if (tenantId === null) throw new Error("Business unavailable");
    }
    const source = write ? sql`iam.lock_business_placement()` : sql`iam.business_placement`;
    const { rows } = await sql<{ tenant_id: string; epoch: number }>`
      select tenant_id, epoch from ${source} where is_active`.execute(trx);
    const placement = rows[0];
    if (!placement || rows.length !== 1 || placement.epoch !== config.placement.epoch ||
        (tenantId !== null && placement.tenant_id !== tenantId)) throw new Error("Business unavailable");
    tenantId ??= placement.tenant_id;
    await sql`select set_config('app.tenant_id', ${tenantId}, true),
                     set_config('app.placement_epoch', ${String(placement.epoch)}, true)`.execute(trx);
  }

  async function withReadonly<T>(fn: (db: ReadonlyDb) => Promise<T>): Promise<T> {
    // (confirm: the LLD does not say whether a read runs in a transaction. One read-only
    // transaction per call: the database refuses a write whatever the grants are.)
    return readonly.transaction().execute(async (trx) => {
      await sql`set transaction read only`.execute(trx);
      await bindPlacement(trx, false);
      return fn(trx);
    });
  }

  // TAR-04 behaviour 6: behind PgBouncer in transaction mode NOTIFY is not delivered, so DATABASE_LISTEN_URL may name
  // the primary directly; unset, the calc_app URL itself.
  const listener = createListener(config.dbListen?.url.reveal() ?? config.db.appUrl);

  async function close(): Promise<void> {
    // destroy() ends the pool of each instance.
    await Promise.all([app.destroy(), readonly.destroy(), listener.close()]);
  }

  return { withTransaction, withReadonly, listen: listener.listen, close };
}

const CHANNEL = /^[a-z_][a-z0-9_]{0,62}$/;
const RECONNECT_MS = [1000, 2000, 5000, 10000, 30000];

/** One LISTEN connection for every channel of a process (`Database.listen`). */
export function createListener(connectionString: string, connect: () => pg.Client = () => new pg.Client({ connectionString })) {
  const handlers = new Map<string, Set<() => void>>();
  let client: pg.Client | undefined;
  let opening: Promise<void> | undefined;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function notifyAll(channel?: string): void {
    for (const [name, set] of handlers) {
      if (channel !== undefined && name !== channel) continue;
      for (const handler of set) {
        try { handler(); } catch { /* a handler's error is its own; the others still run */ }
      }
    }
  }

  function retry(): void {
    if (closed || timer !== undefined || handlers.size === 0) return;
    const delay = RECONNECT_MS[Math.min(failures, RECONNECT_MS.length - 1)];
    failures += 1;
    timer = setTimeout(() => { timer = undefined; void open(true); }, delay);
    timer.unref?.();
  }

  function open(reconnect: boolean): Promise<void> {
    if (closed || opening !== undefined) return opening ?? Promise.resolve();
    const next = connect();
    let broken = false;
    const lost = () => {
      if (broken) return;
      broken = true;
      if (client === next) client = undefined;
      next.removeAllListeners("notification");
      void next.end().catch(() => {});
      retry();
    };
    next.on("error", lost);
    next.on("end", lost);
    next.on("notification", message => notifyAll(message.channel));
    opening = (async () => {
      try {
        await next.connect();
        for (const name of handlers.keys()) await next.query(`listen ${name}`);
        if (closed) { await next.end(); return; }
        client = next;
        failures = 0;
        // A NOTIFY sent while no connection listened is lost: tell every handler that something may have changed.
        if (reconnect) notifyAll();
      } catch {
        lost();
      } finally {
        opening = undefined;
      }
    })();
    return opening;
  }

  function listen(channel: string, onNotify: () => void): () => void {
    if (!CHANNEL.test(channel)) throw new Error(`listen: invalid channel name ${JSON.stringify(channel)}`);
    if (closed) throw new Error("listen: the database is closed");
    let set = handlers.get(channel);
    if (set === undefined) {
      set = new Set();
      handlers.set(channel, set);
      // A connection that is open listens on the new channel now; one being opened reads the map when it is up.
      // A repeated LISTEN is a no-op, so a channel added while the connection opens is listened on once it is up.
      if (client !== undefined) client.query(`listen ${channel}`).catch(() => {});
      else if (opening !== undefined) void opening.then(() => client?.query(`listen ${channel}`).catch(() => {}));
    }
    set.add(onNotify);
    if (client === undefined && opening === undefined && timer === undefined) void open(false);
    return () => {
      const current = handlers.get(channel);
      current?.delete(onNotify);
      if (current?.size === 0) {
        handlers.delete(channel);
        if (client !== undefined) client.query(`unlisten ${channel}`).catch(() => {});
      }
    };
  }

  async function close(): Promise<void> {
    closed = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    await opening;
    const current = client;
    client = undefined;
    if (current !== undefined) {
      current.removeAllListeners();
      current.on("error", () => {});
      await current.end().catch(() => {});
    }
  }

  return { listen, close };
}
