/**
 * WS-05, against the migrated dev database (migration 0055, OQ-87): the user stream feed under its RLS, and the
 * activity a WS-01 write records in its own transaction. A user reads their own events only; an inbox row the worker
 * writes (system) and a watch another user removes are events of the right user, in id order; the account's deletion
 * takes its events. Two transactions writing the events of the same users in opposite orders both commit (the feed
 * locks are taken ascending, up front). A card write records its activity as the writer's actor, and a record that fails in SQL is rolled
 * back to its savepoint while the write commits.
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../../iam/users/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Actor, Database } from "../../platform/db/index.js";
import type { Caller } from "../http.js";
import { ensureWorkspaces, provisionKey, provisionedWorkspaceId, roleProvisioner } from "../directory/index.js";
import { createStoreHandlers, createWorkspaceRepository } from "../store/index.js";
import { createEngagementRepository, createInAppChannel, recordingRepository, workspaceAudience } from "./index.js";

const SYSTEM: Actor = { kind: "system" };
const made: string[] = [];
const users: string[] = [];
let db: Database;

async function person(): Promise<{ actor: Actor; userId: string; ws: string; caller: Caller }> {
  const { userId } = await db.withTransaction(SYSTEM, (trx) =>
    createUsers().createUser(trx, { fullName: "Stream Test", mobile: `+9190${String(randomInt(1e7, 1e8))}`, status: "active", roles: ["agent"] }));
  users.push(userId);
  const actor: Actor = { kind: "agent", userId };
  const ws = provisionedWorkspaceId(provisionKey("book", userId));
  await ensureWorkspaces({ repository: createWorkspaceRepository(db, actor), provisioner: roleProvisioner }, { userId, roles: ["agent"] });
  made.push(ws);
  return { actor, userId, ws, caller: { userId, roles: ["agent"], actor, sessionId: null, via: "development", staff: false } };
}

const eventsOf = (actor: Actor, userId: string) => createEngagementRepository(db, actor).run(null, (tx) => tx.userEventsAfter(userId, "0", 100));

beforeAll(() => {
  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };
  db = createDb(loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "https://calc.example.in",
    DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  }));
});
afterAll(async () => {
  await db.withTransaction(SYSTEM, async (trx) => {
    await sql`delete from workspace.user_events where user_id = any (${users}::uuid[])`.execute(trx);
    await trx.deleteFrom("workspace.workspaces").where("workspace_id", "in", made).execute();
  });
  await db.close();
});

describe("workspace.user_events (migration 0055)", () => {
  it("a user reads their own events only, in id order, whoever wrote them", async () => {
    const ada = await person();
    const grace = await person();
    const repository = createEngagementRepository(db);
    const inApp = createInAppChannel({ repository, audience: workspaceAudience(createUsers()) });
    expect(await inApp(null, { workspaceId: ada.ws, userId: ada.userId, kind: "payout-paid", level: "success", text: "Payout paid", sourceKey: `t:${randomUUID()}`, at: new Date().toISOString() })).toBe("delivered");
    // Grace, another signed-in user, removes a watch of Ada's (as a delete of the watched card does).
    const watchId = randomUUID();
    await repository.run(null, (tx) => tx.insertWatch({ id: watchId, userId: ada.userId, workspaceId: ada.ws, cardId: "root", subtree: true, createdAt: new Date().toISOString() }));
    await createEngagementRepository(db, grace.actor).run(null, (tx) => tx.appendUserEvent(ada.userId, "watch.deleted", { id: watchId, workspaceId: ada.ws }));

    const mine = await eventsOf(ada.actor, ada.userId);
    expect(mine.map((e) => e.type)).toEqual(["notification.created", "watch.changed", "watch.deleted"]);
    expect(mine[0]?.data).toMatchObject({ kind: "payout-paid", text: "Payout paid", workspaceId: ada.ws });
    const ids = mine.map((e) => BigInt(e.id));
    expect([...ids].sort((a, b) => (a < b ? -1 : 1))).toEqual(ids);
    expect(await eventsOf(grace.actor, ada.userId)).toEqual([]);

    const head = await createEngagementRepository(db, ada.actor).run(null, (tx) => tx.userEventHead(ada.userId));
    expect(head).toBe(mine.at(-1)?.id);
    expect(await createEngagementRepository(db, ada.actor).run(null, (tx) => tx.userEventKept(ada.userId, head))).toBe(true);
    expect(await createEngagementRepository(db, grace.actor).run(null, (tx) => tx.userEventKept(grace.userId, head))).toBe(false);

    await createEngagementRepository(db, ada.actor).run(null, (tx) => tx.removeUserData(ada.userId));
    expect(await eventsOf(SYSTEM, ada.userId)).toEqual([]);
  });
});

describe("the feed locks of several users (OQ-87)", () => {
  it("two transactions writing the events of {A, B} and {B, A} at once both commit", async () => {
    const [a, b] = [(await person()).userId, (await person()).userId].sort() as [string, string];
    const repository = createEngagementRepository(db);
    const writer = (order: string[]) =>
      repository.run(null, async (tx) => {
        const trx = tx.db;
        if (trx === null) throw new Error("the PostgreSQL repository runs in a transaction");
        // A deadlock would be found after deadlock_timeout; a lock wait past this fails the test too.
        await sql`set local lock_timeout = '10s'`.execute(trx);
        await tx.lockUserFeeds(order);
        for (const userId of order) {
          await tx.appendUserEvent(userId, "notification.deleted", { id: `${order.join(">")}:${userId}` });
          // Both transactions are in flight while the other's events are written.
          await sql`select pg_sleep(0.3)`.execute(trx);
        }
      });
    await expect(Promise.all([writer([a, b]), writer([b, a])])).resolves.toBeDefined();
    for (const userId of [a, b]) {
      const events = await eventsOf(SYSTEM, userId);
      expect(events.map((e) => e.data["id"]).sort()).toEqual([`${a}>${b}:${userId}`, `${b}>${a}:${userId}`].sort());
    }
  });

  it("a feed lock asked for after a higher one is held is refused, never waited for", async () => {
    const [a, b] = [randomUUID(), randomUUID()].sort() as [string, string];
    await expect(
      createEngagementRepository(db).run(null, async (tx) => {
        await tx.lockUserFeeds([b]);
        await tx.lockUserFeeds([a]);
      }),
    ).rejects.toThrow(/ascending user id order/);
    // Asked for together, in any order, they are taken.
    await createEngagementRepository(db).run(null, (tx) => tx.lockUserFeeds([b, a, b]));
  });
});

describe("a WS-01 write records its activity in its own transaction", () => {
  const note = (id: string, title: string) => ({ id, parentId: "root", orderKey: "m", type: "note", title, autoTitle: false, data: {}, capabilities: {} });

  it("as the writer's actor; a record that fails is rolled back to its savepoint and the card is still saved", async () => {
    const ada = await person();
    const engagement = createEngagementRepository(db);
    const recording = recordingRepository(createWorkspaceRepository(db), {
      record: (trx, input) => engagement.run(trx, (tx) => tx.appendActivity({
        id: randomUUID(), workspaceId: input.workspaceId, at: new Date().toISOString(), actorUserId: input.actorUserId, actorKind: "user",
        operation: "create", tool: null, auditId: null, cardIds: input.writes.map((w) => w.cardId), summary: "Created a note",
        sequence: input.sequence ?? null,
      })),
    });
    const id = randomUUID();
    const created = await createStoreHandlers({ repository: recording }).createCard({ params: { ws: ada.ws }, query: {}, headers: {}, body: note(id, "Recorded"), caller: ada.caller });
    expect(created.status).toBe(201);
    const activity = await createEngagementRepository(db, ada.actor).run(null, (tx) => tx.listActivity(ada.ws, { limit: 10 }));
    expect(activity.map((row) => [row.actorUserId, row.cardIds])).toEqual([[ada.userId, [id]]]);
    // The entry keeps the change sequence its write drew (migration 0057): the card's rev, where the stream sends it.
    const rev = (await createWorkspaceRepository(db, ada.actor).transact(ada.ws, { write: false }, (tx) => tx.getCard(id)))?.rev ?? "";
    expect(activity[0]?.sequence).toBe(rev);
    const between = (after: string, upTo: string) =>
      createEngagementRepository(db, ada.actor).run(null, (tx) => tx.activityBetween(ada.ws, after, upTo));
    expect((await between(String(BigInt(rev) - 1n), rev)).map((row) => row.cardIds)).toEqual([[id]]);
    expect(await between(rev, String(BigInt(rev) + 10n))).toEqual([]);

    const failing = recordingRepository(createWorkspaceRepository(db), {
      record: async (trx) => { if (trx !== null) await sql`select 1 / 0`.execute(trx); },
    });
    const other = randomUUID();
    const saved = await createStoreHandlers({ repository: failing }).createCard({ params: { ws: ada.ws }, query: {}, headers: {}, body: note(other, "Still saved"), caller: ada.caller });
    expect(saved.status).toBe(201);
    const card = await createWorkspaceRepository(db, ada.actor).transact(ada.ws, { write: false }, (tx) => tx.getCard(other));
    expect(card?.title).toBe("Still saved");
  });
});
