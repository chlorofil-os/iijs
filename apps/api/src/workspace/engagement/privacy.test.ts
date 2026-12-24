/**
 * WS-05, against the migrated dev database: the IAM-10 ports and AP-13's in-app channel under the RLS of migrations
 * 0050 and 0051. Deleting an account, as the user's own actor, removes the user's inbox, watches, user channels (with
 * their delivery log) and Web Push subscriptions and resets the preferences, and leaves another user's; the export
 * holds the user's own rows and no secret; the in-app channel writes once per source, and nothing into a workspace
 * nobody reaches or one WS-07 archived.
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../../iam/users/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Actor, Database } from "../../platform/db/index.js";
import { ensureWorkspaces, provisionKey, provisionedWorkspaceId, roleProvisioner, workspaceAnonymiser } from "../directory/index.js";
import { createWorkspaceRepository } from "../store/index.js";
import { createEngagementRepository, createInAppChannel, engagementAnonymiser, engagementExporter, workspaceAudience } from "./index.js";
import type { InAppInput } from "./index.js";

const SYSTEM: Actor = { kind: "system" };
const SECRET = "0123456789abcdef-export";
const made: string[] = [];
const users: string[] = [];
let db: Database;

/** A user, with the book WS-07 provisions unless `book` is false. */
async function person(book = true): Promise<{ actor: Actor; userId: string; ws: string }> {
  const { userId } = await db.withTransaction(SYSTEM, (trx) =>
    createUsers().createUser(trx, { fullName: "Engagement Test", mobile: `+9190${String(randomInt(1e7, 1e8))}`, status: "active", roles: ["agent"] }));
  users.push(userId);
  const actor: Actor = { kind: "agent", userId };
  const ws = provisionedWorkspaceId(provisionKey("book", userId));
  if (book) {
    const [provisioned] = await ensureWorkspaces({ repository: createWorkspaceRepository(db, actor), provisioner: roleProvisioner }, { userId, roles: ["agent"] });
    // AP-00 names the recipient's book by this id (wiring/notifications.ts inAppInputOf).
    expect(provisioned).toBe(ws);
    made.push(ws);
  }
  return { actor, userId, ws };
}

const input = (who: { userId: string; ws: string }, text: string, sourceKey = `notify.deliver:${randomUUID()}`): InAppInput => ({
  workspaceId: who.ws,
  userId: who.userId,
  kind: "payout-paid",
  level: "success",
  text,
  sourceKey,
  at: new Date().toISOString(),
});

/** Fills the user's WS-05 rows as the worker would (system): an inbox row, a watch, a user channel with a log row, a push subscription, preferences. */
async function engage(who: { userId: string; ws: string }, text: string): Promise<void> {
  const repository = createEngagementRepository(db);
  const inApp = createInAppChannel({ repository, audience: workspaceAudience(createUsers()) });
  expect(await inApp(null, input(who, text))).toBe("delivered");
  const at = new Date().toISOString();
  await repository.run(null, async (tx) => {
    await tx.insertWatch({ id: randomUUID(), userId: who.userId, workspaceId: who.ws, cardId: "root", subtree: true, createdAt: at });
    const channelId = randomUUID();
    await tx.insertChannel({
      id: channelId,
      kind: "webhook",
      title: "Hook",
      target: "user",
      ownerUserId: who.userId,
      workspaceId: null,
      config: { url: "https://hooks.example.com/e" },
      secretsEncrypted: new Uint8Array(Buffer.from(`enc:${SECRET}`)),
      enabled: true,
      status: "active",
      createdAt: at,
    });
    await tx.insertDelivery({
      id: randomUUID(),
      channelId,
      pushSubscriptionId: null,
      notificationId: null,
      workspaceId: who.ws,
      kind: "payout-paid",
      level: "success",
      text,
      cardId: null,
      isTest: false,
      status: "pending",
      attemptCount: 0,
      lastAttemptAt: null,
      errorKind: null,
      digest: null,
      digestAt: null,
      createdAt: at,
    });
    await tx.upsertPushSubscription({
      id: randomUUID(),
      userId: who.userId,
      endpoint: `https://push.example.com/${randomUUID()}`,
      p256dhKey: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
      authEncrypted: new Uint8Array(Buffer.from("enc:auth")),
      expiresAt: null,
    });
    await tx.putPreferences(who.userId, { matrix: { reminder: { inApp: "off" } }, digest: "daily", quietHours: { start: "22:00", end: "07:00", tz: "Asia/Kolkata" } });
  });
}

/** What of the user's WS-05 rows the system actor still sees. */
const left = (userId: string) =>
  db.withTransaction(SYSTEM, async (trx) => {
    const { rows } = await sql<{ inbox: number; watches: number; channels: number; push: number; digest: string | null; quiet: string | null }>`
      select (select count(*)::int from workspace.notifications where recipient_user_id = ${userId}) as inbox,
        (select count(*)::int from workspace.watches where user_id = ${userId}) as watches,
        (select count(*)::int from workspace.connectors where owner_user_id = ${userId}) as channels,
        (select count(*)::int from workspace.push_subscriptions where user_id = ${userId}) as push,
        (select digest from workspace.notification_preferences where user_id = ${userId}) as digest,
        (select quiet_hours_start from workspace.notification_preferences where user_id = ${userId}) as quiet`.execute(trx);
    return rows[0];
  });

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
    // The workspaces take their inbox rows, watches and log rows along; user channels and subscriptions are by user.
    // The preference rows stay (calc_app holds no DELETE on them), as the users do.
    await sql`delete from workspace.connectors where owner_user_id = any (${users}::uuid[])`.execute(trx);
    await sql`delete from workspace.push_subscriptions where user_id = any (${users}::uuid[])`.execute(trx);
    await trx.deleteFrom("workspace.workspaces").where("workspace_id", "in", made).execute();
  });
  await db.close();
});

describe("a deleted account (engagementAnonymiser)", () => {
  it("removes the user's own rows as the user's actor, resets the preferences and keeps nothing for retention", async () => {
    const [me, other] = [await person(), await person()];
    await engage(me, "Mine");
    await engage(other, "Theirs");
    const before = { inbox: 1, watches: 1, channels: 1, push: 1, digest: "daily", quiet: "22:00" };
    expect(await left(me.userId)).toMatchObject(before);

    const anonymiser = engagementAnonymiser(createEngagementRepository(db));
    expect(anonymiser.name).toBe("notifications");
    expect(await db.withTransaction(me.actor, (trx) => anonymiser.anonymise(trx, me.userId))).toEqual({ retained: [] });
    expect(await left(me.userId)).toMatchObject({ inbox: 0, watches: 0, channels: 0, push: 0, digest: "instant", quiet: null });
    expect(await left(other.userId)).toMatchObject(before);
    const logOf = (userId: string) =>
      db.withTransaction(SYSTEM, async (trx) =>
        (await sql<{ n: number }>`select count(*)::int as n from workspace.delivery_log where workspace_id = ${provisionedWorkspaceId(provisionKey("book", userId))}`.execute(trx))
          .rows[0]?.n);
    expect(await logOf(me.userId)).toBe(0);
    expect(await logOf(other.userId)).toBe(1);
  });

  it("removes nothing of another user when run as someone else's actor", async () => {
    const [me, other] = [await person(), await person()];
    await engage(other, "Theirs");
    await db.withTransaction(me.actor, (trx) => engagementAnonymiser(createEngagementRepository(db)).anonymise(trx, other.userId));
    expect(await left(other.userId)).toMatchObject({ inbox: 1, channels: 1, push: 1, digest: "daily" });
  });
});

it("exports the user's notifications, preferences, watches and channels, without a secret and without anyone else's", async () => {
  const [me, other] = [await person(), await person()];
  await engage(me, "Mine to export");
  await engage(other, "Not mine");
  const exported = await engagementExporter(createEngagementRepository(db)).export(me.userId);
  expect(exported).toMatchObject({
    notifications: [{ workspace_id: me.ws, kind: "payout-paid", level: "success", text: "Mine to export", read_at: null }],
    preferences: { matrix: { reminder: { inApp: "off" } }, digest: "daily", quietHours: { start: "22:00", end: "07:00", tz: "Asia/Kolkata" } },
    watches: [{ workspace_id: me.ws, card_id: "root", subtree: true }],
    channels: [{ kind: "webhook", title: "Hook", config: { url: "https://hooks.example.com/e" }, enabled: true }],
  });
  const text = JSON.stringify(exported);
  expect(text).not.toContain("Not mine");
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain("push.example.com");
});

describe("the in-app channel (AP-13)", () => {
  const channel = () => createInAppChannel({ repository: createEngagementRepository(db), audience: workspaceAudience(createUsers()) });

  it("writes one row per source into the recipient's book, however often the source is handed", async () => {
    const me = await person();
    const once = input(me, "Paid");
    expect(await channel()(null, once)).toBe("delivered");
    expect(await channel()(null, once)).toBe("duplicate");
    expect(await left(me.userId)).toMatchObject({ inbox: 1 });
  });

  it("writes nothing, and fails nothing, for a user without a book or with an archived one", async () => {
    const [bookless, archived] = [await person(false), await person()];
    expect(await channel()(null, input(bookless, "Paid"))).toBe("no_access");
    await db.withTransaction(archived.actor, (trx) => workspaceAnonymiser().anonymise(trx, archived.userId));
    expect(await channel()(null, input(archived, "Paid"))).toBe("archived");
    expect(await left(bookless.userId)).toMatchObject({ inbox: 0 });
    expect(await left(archived.userId)).toMatchObject({ inbox: 0 });
  });
});
