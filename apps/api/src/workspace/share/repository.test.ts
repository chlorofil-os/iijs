// WS-04 share against the migrated dev database (specs/19 "## WS-04" Tests; migrations 0049, 0051). It
// runs in the dev box as calc_app, never on a host. Every test has its own workspaces and users
// (user ids are referenced by id only, so random ids serve).
//
// - token not stored in clear (workspace.links holds the SHA-256 only);
// - revoked link fails, and the grant its redemption made goes with it;
// - a grant opens the workspace row to the grantee (policy_workspaces_members) and to no one else;
// - a non-staff caller never reaches a board through a link (specs/19 WS-01 behaviour 5);
// - grants vanish when the user is disabled (revokeAllOf as the system actor);
// - an archived workspace (WS-07, migration 0051) is reached by no owner, grantee or shared staff,
//   while a live one stays open to its grantee, and a link into it is not redeemed.
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUsers } from "../../iam/users/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { randomToken, sha256 } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Actor, Database } from "../../platform/db/index.js";
import { createWorkspaceRepository } from "../store/index.js";
import type { CardContent, WorkspaceOwnership, WorkspaceRepository } from "../store/index.js";
import { createShareRepository } from "./index.js";
import type { ShareRepository } from "./index.js";

const keys = mkdtempSync(join(tmpdir(), "calc-share-"));
let db: Database;
let workspaces: WorkspaceRepository;
let shares: ShareRepository;

const SYSTEM: Actor = { kind: "system" };
/** An agent with a user row: the audit rows of grants name their actor (platform.audit_log references iam.users). */
const agent = async (): Promise<Actor> => {
  const { userId } = await db.withTransaction(SYSTEM, (trx) =>
    createUsers().createUser(trx, { fullName: "Share Test Agent", mobile: `+919${String(randomInt(1e8, 1e9))}`, status: "active", roles: ["agent"] }));
  return { kind: "agent", userId };
};

const content = (parentId: string | null, type: string): CardContent => ({
  parentId, orderKey: "V", type, title: type, autoTitle: false, data: { note: type }, capabilities: {},
});

/** A workspace with a root and one child card `A`; returns its id and the child's id. */
async function workspaceOf(actor: Actor, ownership: WorkspaceOwnership): Promise<{ ws: string; card: string }> {
  const ws = randomUUID();
  const card = randomUUID();
  const made = await workspaces.as(actor).transact(ws, { write: true, create: { title: "Share test", ownership } }, async (tx) => {
    await tx.writeCard("root", content(null, ownership.kind === "board" ? "board" : "book"));
    await tx.writeCard(card, content("root", "client"));
    await tx.touch({ title: "Share test" });
    return true;
  });
  expect(made).toBe(true);
  return { ws, card };
}

const book = (actor: Actor): WorkspaceOwnership => ({ kind: "book", ownerUserId: actor.userId ?? null, sharedRoleNames: [], provisionKey: null });

beforeAll(() => {
  writeFileSync(join(keys, "kek.json"), JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "https://calc.example.in",
    DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: join(keys, "kek.json"), KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  workspaces = createWorkspaceRepository(db);
  shares = createShareRepository(db);
});

afterAll(async () => {
  await db.close();
  rmSync(keys, { recursive: true });
});

describe("workspace.links", () => {
  it("holds the SHA-256 of the token, never the token", async () => {
    const owner = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    const token = randomToken(32);
    const link = await shares.as(owner).insertLink({ workspaceId: ws, cardId: card, tokenHash: sha256(token), role: "viewer", expiresAt: null, createdBy: owner.userId as string });
    expect(link.tokenHash).toBe(sha256(token));
    const rows = await db.withTransaction(SYSTEM, (trx) => trx.selectFrom("workspace.links").selectAll().where("workspace_id", "=", ws).execute());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).toBe(sha256(token));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("is redeemed into a viewer grant once per user; revoked, it is not redeemed and its grants go", async () => {
    const owner = await agent();
    const friend = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    const token = randomToken(32);
    const link = await shares.as(owner).insertLink({ workspaceId: ws, cardId: card, tokenHash: sha256(token), role: "viewer", expiresAt: null, createdBy: owner.userId as string });

    // Before redeeming, the friend does not see the workspace.
    expect(await workspaces.as(friend).getWorkspace(ws)).toBeNull();
    const first = await shares.as(friend).redeem(sha256(token), friend.userId as string);
    expect(first).toMatchObject({ workspaceId: ws, cardId: card, role: "viewer", grant: { granteeUserId: friend.userId, linkId: link.linkId, role: "viewer" } });
    const again = await shares.as(friend).redeem(sha256(token), friend.userId as string);
    expect(again?.grant?.grantId).toBe(first?.grant?.grantId);
    expect(await workspaces.as(friend).getWorkspace(ws)).not.toBeNull();

    expect(await shares.as(owner).revokeLink(ws, card, link.linkId)).toBe(true);
    expect(await shares.as(owner).revokeLink(ws, card, link.linkId)).toBe(false);
    expect(await shares.as(friend).redeem(sha256(token), friend.userId as string)).toBeNull();
    expect(await shares.as(friend).grantsHeld(friend.userId as string, ws)).toEqual([]);
    expect(await workspaces.as(friend).getWorkspace(ws)).toBeNull();
  });

  it("never opens a board to a non-staff caller", async () => {
    const creator = randomUUID();
    const board: WorkspaceOwnership = { kind: "board", ownerUserId: null, sharedRoleNames: ["operations"], provisionKey: null };
    const { ws, card } = await workspaceOf(SYSTEM, board);
    const token = randomToken(32);
    await shares.as(SYSTEM).insertLink({ workspaceId: ws, cardId: card, tokenHash: sha256(token), role: "viewer", expiresAt: null, createdBy: creator });
    const partner: Actor = { kind: "partner", userId: randomUUID(), partnerId: randomUUID() };
    expect(await shares.as(partner).redeem(sha256(token), partner.userId as string)).toBeNull();
    expect(await workspaces.as(partner).getWorkspace(ws)).toBeNull();
  });
});

describe("workspace.grants", () => {
  it("open the workspace row to the grantee only, and are replaced per card and user", async () => {
    const owner = await agent();
    const friend = await agent();
    const stranger = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    expect(await workspaces.as(friend).getWorkspace(ws)).toBeNull();

    const made = await shares.as(owner).putGrant({ workspaceId: ws, cardId: card, granteeUserId: friend.userId as string, role: "viewer", createdBy: owner.userId as string });
    const changed = await shares.as(owner).putGrant({ workspaceId: ws, cardId: card, granteeUserId: friend.userId as string, role: "editor", createdBy: owner.userId as string });
    expect(changed.grantId).toBe(made.grantId);
    expect(changed.role).toBe("editor");

    expect(await workspaces.as(friend).getWorkspace(ws)).not.toBeNull();
    expect(await workspaces.as(stranger).getWorkspace(ws)).toBeNull();
    expect((await shares.as(friend).grantsHeld(friend.userId as string, ws)).map((grant) => grant.cardId)).toEqual([card]);
    expect(await shares.as(owner).directGrantsOn(ws, [card, "root"])).toEqual([changed]);

    expect(await shares.as(owner).deleteGrant(ws, "root", made.grantId)).toBe(false);
    expect(await shares.as(owner).deleteGrant(ws, card, made.grantId)).toBe(true);
    expect(await workspaces.as(friend).getWorkspace(ws)).toBeNull();
  });

  it("vanish when the user is disabled: grants to and by the user, and the user's links", async () => {
    const owner = await agent();
    const friend = await agent();
    const stranger = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    await shares.as(owner).putGrant({ workspaceId: ws, cardId: "root", granteeUserId: friend.userId as string, role: "owner", createdBy: owner.userId as string });
    await shares.as(friend).putGrant({ workspaceId: ws, cardId: card, granteeUserId: stranger.userId as string, role: "viewer", createdBy: friend.userId as string });
    const token = randomToken(32);
    await shares.as(friend).insertLink({ workspaceId: ws, cardId: card, tokenHash: sha256(token), role: "viewer", expiresAt: null, createdBy: friend.userId as string });
    expect(await workspaces.as(stranger).getWorkspace(ws)).not.toBeNull();

    expect(await shares.as(SYSTEM).revokeAllOf(friend.userId as string)).toBeGreaterThanOrEqual(2);

    expect(await shares.as(SYSTEM).grantsHeld(friend.userId as string, null)).toEqual([]);
    expect(await shares.as(SYSTEM).grantsHeld(stranger.userId as string, null)).toEqual([]);
    expect(await workspaces.as(friend).getWorkspace(ws)).toBeNull();
    expect(await workspaces.as(stranger).getWorkspace(ws)).toBeNull();
    expect(await shares.as(stranger).redeem(sha256(token), stranger.userId as string)).toBeNull();
  });

  it("name the owner who set the current role as the granter, and are revoked with that owner only", async () => {
    const owner = await agent();
    const friend = await agent();
    const stranger = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    await shares.as(owner).putGrant({ workspaceId: ws, cardId: "root", granteeUserId: friend.userId as string, role: "owner", createdBy: owner.userId as string });
    const made = await shares.as(owner).putGrant({ workspaceId: ws, cardId: card, granteeUserId: stranger.userId as string, role: "viewer", createdBy: owner.userId as string });
    // A granter other than the actor is refused (policy_grants_creator on the proposed row, policy_grants_regranter on the update).
    await expect(
      shares.as(friend).putGrant({ workspaceId: ws, cardId: card, granteeUserId: stranger.userId as string, role: "owner", createdBy: owner.userId as string }),
    ).rejects.toThrow();
    const changed = await shares.as(friend).putGrant({ workspaceId: ws, cardId: card, granteeUserId: stranger.userId as string, role: "owner", createdBy: friend.userId as string });
    expect(changed.grantId).toBe(made.grantId);
    expect(changed.createdBy).toBe(friend.userId);

    await shares.as(SYSTEM).revokeAllOf(owner.userId as string);
    expect((await shares.as(SYSTEM).grantsHeld(stranger.userId as string, ws)).map((grant) => [grant.cardId, grant.role])).toEqual([[card, "owner"]]);
    await shares.as(SYSTEM).revokeAllOf(friend.userId as string);
    expect(await shares.as(SYSTEM).grantsHeld(stranger.userId as string, ws)).toEqual([]);
  });

  it("write one audit row, ids only, per grant made, changed and ended, by whoever did it (OQ-88)", async () => {
    const owner = await agent();
    const friend = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    const rowsOf = (grantId: string) => db.withTransaction(SYSTEM, (trx) =>
      trx.selectFrom("platform.audit_log").select(["action_name", "actor_user_id", sql<string>`metadata::text`.as("meta")])
        .where("entity_type", "=", "card_grant").where("entity_id", "=", grantId).orderBy("occurred_at").orderBy("audit_log_id").execute());
    const made = await shares.as(owner).putGrant({ workspaceId: ws, cardId: card, granteeUserId: friend.userId as string, role: "viewer", createdBy: owner.userId as string });
    await shares.as(owner).putGrant({ workspaceId: ws, cardId: card, granteeUserId: friend.userId as string, role: "editor", createdBy: owner.userId as string });
    expect(await shares.as(owner).deleteGrant(ws, card, made.grantId)).toBe(true);
    expect(await shares.as(owner).deleteGrant(ws, card, made.grantId)).toBe(false);

    const rows = await rowsOf(made.grantId);
    expect(rows.map((row) => [row.action_name, row.actor_user_id])).toEqual([
      ["card_shared", owner.userId], ["card_shared", owner.userId], ["card_share_ended", owner.userId]]);
    const meta = rows.map((row) => JSON.parse(row.meta) as Record<string, unknown>);
    expect(meta[1]).toEqual({ workspace_id: ws, card_id: card, grantee_user_id: friend.userId, role: "editor" });
    expect(meta[2]).toEqual({ workspace_id: ws, card_id: card, grantee_user_id: friend.userId, reason: "revoked" });
    expect(JSON.stringify(rows)).not.toContain("Share Test");

    // Ended for a closed account, as the system actor.
    const again = await shares.as(owner).putGrant({ workspaceId: ws, cardId: card, granteeUserId: friend.userId as string, role: "viewer", createdBy: owner.userId as string });
    await shares.as(SYSTEM).revokeAllOf(friend.userId as string);
    expect((await rowsOf(again.grantId)).map((row) => [row.action_name, row.actor_user_id, (JSON.parse(row.meta) as { reason?: string }).reason]))
      .toEqual([["card_shared", owner.userId, undefined], ["card_share_ended", null, "account_closed"]]);
  });

  it("to a user are ended without a staff role, audited; their link grants and the grants they gave stay (OQ-88)", async () => {
    const owner = await agent();
    const friend = await agent();
    const stranger = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    const direct = await shares.as(owner).putGrant({ workspaceId: ws, cardId: "root", granteeUserId: friend.userId as string, role: "owner", createdBy: owner.userId as string });
    const given = await shares.as(friend).putGrant({ workspaceId: ws, cardId: card, granteeUserId: stranger.userId as string, role: "viewer", createdBy: friend.userId as string });
    const token = randomToken(32);
    await shares.as(owner).insertLink({ workspaceId: ws, cardId: card, tokenHash: sha256(token), role: "viewer", expiresAt: null, createdBy: owner.userId as string });
    expect((await shares.as(friend).redeem(sha256(token), friend.userId as string))?.grant).not.toBeNull();

    expect(await shares.as(SYSTEM).revokeGrantsTo(friend.userId as string)).toBe(1);
    expect(await shares.as(SYSTEM).revokeGrantsTo(friend.userId as string)).toBe(0);

    const held = await shares.as(SYSTEM).grantsHeld(friend.userId as string, ws);
    expect(held.map((grant) => [grant.cardId, grant.linkId === null])).toEqual([[card, false]]);
    expect((await shares.as(SYSTEM).grantsHeld(stranger.userId as string, ws)).map((grant) => grant.grantId)).toEqual([given.grantId]);
    const ended = await db.withTransaction(SYSTEM, (trx) =>
      trx.selectFrom("platform.audit_log").select(sql<string>`metadata->>'reason'`.as("reason"))
        .where("entity_type", "=", "card_grant").where("entity_id", "=", direct.grantId).where("action_name", "=", "card_share_ended").execute());
    expect(ended).toEqual([{ reason: "staff_role_lost" }]);
  });
});

describe("an archived workspace (WS-07, migration 0051)", () => {
  /** Archives the personal workspaces of `owner` in the owner's own transaction, as `DELETE /me` does. */
  const archive = (owner: Actor) =>
    db.withTransaction(owner, async (trx) => {
      const { rows } = await sql<{ archived: number }>`select workspace.archive_workspaces_of(${owner.userId as string}) as archived`.execute(trx);
      return rows[0]?.archived;
    });

  /** How many cards of `ws` RLS lets `actor` read. */
  const cardsSeen = (actor: Actor, ws: string) =>
    db.withTransaction(actor, async (trx) => {
      const { rows } = await sql<{ cards: number }>`select count(*)::int as cards from workspace.cards where workspace_id = ${ws}`.execute(trx);
      return rows[0]?.cards;
    });

  it("is reached by neither its owner, a grantee nor shared staff, while a live workspace stays open to its grantee", async () => {
    const owner = await agent();
    const friend = await agent();
    const other = await agent();
    const { userId: staffUserId } = await db.withTransaction(SYSTEM, (trx) =>
      createUsers().createUser(trx, { fullName: "Share Test Staff", mobile: `+919${String(randomInt(1e8, 1e9))}`, status: "active", roles: ["operations"] }));
    const staff: Actor = { kind: "staff", userId: staffUserId };
    // A book of the owner that staff of a role share as well, so each clause of policy_workspaces_members opens it.
    const { ws, card } = await workspaceOf(owner, { kind: "book", ownerUserId: owner.userId as string, sharedRoleNames: ["operations"], provisionKey: null });
    const live = await workspaceOf(other, book(other));
    await shares.as(owner).putGrant({ workspaceId: ws, cardId: card, granteeUserId: friend.userId as string, role: "viewer", createdBy: owner.userId as string });
    await shares.as(other).putGrant({ workspaceId: live.ws, cardId: live.card, granteeUserId: friend.userId as string, role: "viewer", createdBy: other.userId as string });
    const cards = await cardsSeen(SYSTEM, ws);
    expect(cards).toBeGreaterThan(0);
    for (const actor of [owner, friend, staff]) {
      expect(await workspaces.as(actor).getWorkspace(ws)).not.toBeNull();
      expect(await cardsSeen(actor, ws)).toBe(cards);
    }

    expect(await archive(owner)).toBe(1);

    for (const actor of [owner, friend, staff]) {
      expect(await workspaces.as(actor).getWorkspace(ws)).toBeNull();
      expect(await cardsSeen(actor, ws)).toBe(0);
    }
    expect(await workspaces.as(SYSTEM).getWorkspace(ws)).not.toBeNull();
    expect(await cardsSeen(SYSTEM, ws)).toBe(cards);
    expect(await workspaces.as(friend).getWorkspace(live.ws)).not.toBeNull();
    expect(await cardsSeen(friend, live.ws)).toBeGreaterThan(0);
    expect(await archive(owner)).toBe(0);
  });

  it("does not redeem a link into it, for a user or without one, and records no grant", async () => {
    const owner = await agent();
    const friend = await agent();
    const { ws, card } = await workspaceOf(owner, book(owner));
    const token = randomToken(32);
    await shares.as(owner).insertLink({ workspaceId: ws, cardId: card, tokenHash: sha256(token), role: "viewer", expiresAt: null, createdBy: owner.userId as string });
    expect(await shares.redeem(sha256(token), null)).toMatchObject({ workspaceId: ws, cardId: card, grant: null });

    expect(await archive(owner)).toBe(1);

    expect(await shares.as(friend).redeem(sha256(token), friend.userId as string)).toBeNull();
    expect(await shares.redeem(sha256(token), null)).toBeNull();
    expect(await shares.as(SYSTEM).grantsHeld(friend.userId as string, ws)).toEqual([]);
    expect(await workspaces.as(friend).getWorkspace(ws)).toBeNull();
  });
});
