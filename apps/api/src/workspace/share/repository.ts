// WS-04 share: the PostgreSQL ShareRepository over `workspace.grants` and `workspace.links`
// (migration 0049), through AP-02 only (specs/14 §2 rule 6). Every call is one transaction as the
// repository's actor; a call made inside a WS-01 transaction of the same actor joins it (AP-02
// nested calls). Row level security scopes what an actor sees: the grants it holds and those of
// the workspaces it reaches. Redemption goes through the SECURITY DEFINER function
// workspace.redeem_link, because a redeemer does not reach the workspace before it holds the grant.
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import type { Role } from "../http.js";
import type { Grant, GrantInput, LinkInput, LinkToken, Redemption, ShareRepository } from "./types.js";

/** The actor of a repository built without one: `system`, for the event handlers. */
const SYSTEM: Actor = { kind: "system" };

/** ISO 8601 UTC with microseconds, the contract's Timestamp (as the store writes it). */
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const iso = (column: string) => sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', ${ISO_UTC})`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A grant that counts: direct, or from a link that is neither revoked nor expired. */
const GRANT_LIVE = sql<boolean>`(g.link_id is null or exists (
  select 1 from workspace.links l
   where l.link_id = g.link_id and l.revoked_at is null and (l.expires_at is null or l.expires_at > now())))`;

/** A link that counts. */
const LINK_LIVE = sql<boolean>`(revoked_at is null and (expires_at is null or expires_at > now()))`;

function grantQuery(trx: Db) {
  return trx
    .selectFrom("workspace.grants as g")
    .select([
      "g.grant_id",
      "g.workspace_id",
      "g.card_id",
      "g.grantee_user_id",
      "g.access_role",
      "g.created_by_user_id",
      "g.link_id",
      iso("g.created_at").as("createdAt"),
    ]);
}

type GrantSelect = Awaited<ReturnType<ReturnType<typeof grantQuery>["executeTakeFirstOrThrow"]>>;

function grantOf(row: GrantSelect): Grant {
  return {
    grantId: row.grant_id,
    workspaceId: row.workspace_id,
    cardId: row.card_id,
    granteeUserId: row.grantee_user_id,
    role: row.access_role as Role,
    createdBy: row.created_by_user_id,
    linkId: row.link_id,
    createdAt: row.createdAt,
  };
}

function linkQuery(trx: Db) {
  return trx
    .selectFrom("workspace.links")
    .select([
      "link_id",
      "token_hash",
      "workspace_id",
      "card_id",
      "created_by_user_id",
      iso("created_at").as("createdAt"),
      iso("expires_at").as("expiresAt"),
      iso("revoked_at").as("revokedAt"),
    ]);
}

type LinkSelect = Awaited<ReturnType<ReturnType<typeof linkQuery>["executeTakeFirstOrThrow"]>>;

function linkOf(row: LinkSelect): LinkToken {
  return {
    linkId: row.link_id,
    tokenHash: row.token_hash,
    workspaceId: row.workspace_id,
    cardId: row.card_id,
    role: "viewer",
    // to_char of NULL is NULL.
    expiresAt: (row.expiresAt as string | null) ?? null,
    revokedAt: (row.revokedAt as string | null) ?? null,
    createdBy: row.created_by_user_id,
    createdAt: row.createdAt,
  };
}

/** The ids of a direct grant an audit row names: no name, no card content (AP-07, OQ-88). */
interface GrantIds {
  grant_id: string;
  workspace_id: string;
  card_id: string;
  grantee_user_id: string;
}

/** Why a grant ended, in its audit row. */
type EndReason = "revoked" | "account_closed" | "staff_role_lost";

/** One audit row per direct grant that ended, in the transaction that ended it. */
async function auditEnded(trx: Db, ended: readonly GrantIds[], reason: EndReason): Promise<void> {
  for (const grant of ended) {
    await audit(trx, {
      action: "card_share_ended",
      entityType: "card_grant",
      entityId: grant.grant_id,
      metadata: { workspace_id: grant.workspace_id, card_id: grant.card_id, grantee_user_id: grant.grantee_user_id, reason },
    });
  }
}

export function createShareRepository(db: Database, actor: Actor = SYSTEM): ShareRepository {
  const run = <T>(fn: (trx: Db) => Promise<T>): Promise<T> => db.withTransaction(actor, fn);

  return {
    as(next) {
      return createShareRepository(db, next);
    },

    grantsHeld: (userId, ws) =>
      run(async (trx) => {
        let query = grantQuery(trx).where("g.grantee_user_id", "=", userId).where(GRANT_LIVE);
        if (ws !== null) query = query.where("g.workspace_id", "=", ws);
        const rows = await query.orderBy("g.created_at").orderBy("g.grant_id").execute();
        return rows.map(grantOf);
      }),

    directGrantsOn: (ws, cardIds) =>
      run(async (trx) => {
        if (cardIds.length === 0) return [];
        const rows = await grantQuery(trx)
          .where("g.workspace_id", "=", ws)
          .where("g.card_id", "in", [...cardIds])
          .where("g.link_id", "is", null)
          .orderBy("g.created_at")
          .orderBy("g.grant_id")
          .execute();
        return rows.map(grantOf);
      }),

    putGrant: (input: GrantInput) =>
      run(async (trx) => {
        // One direct grant per card and user (uq_grants_workspace_id_card_id_grantee_user_id). The
        // owner who sets the role becomes its granter, so revokeAllOf removes the roles a user gave
        // and keeps those it did not (specs/19 WS-04 behaviour 4) (confirm).
        const result = await sql<{ grant_id: string }>`
          insert into workspace.grants (workspace_id, card_id, grantee_user_id, access_role, created_by_user_id)
          values (${input.workspaceId}, ${input.cardId}, ${input.granteeUserId}, ${input.role}, ${input.createdBy})
          on conflict (workspace_id, card_id, grantee_user_id) where link_id is null
          do update set access_role = excluded.access_role, created_by_user_id = excluded.created_by_user_id
          returning grant_id`.execute(trx);
        const grantId = result.rows[0]?.grant_id;
        if (grantId === undefined) throw new Error("putGrant: no row returned");
        // Made, or its role set again: one row each time, by the actor (AP-07, OQ-88).
        await audit(trx, {
          action: "card_shared",
          entityType: "card_grant",
          entityId: grantId,
          metadata: { workspace_id: input.workspaceId, card_id: input.cardId, grantee_user_id: input.granteeUserId, role: input.role },
        });
        return grantOf(await grantQuery(trx).where("g.grant_id", "=", grantId).executeTakeFirstOrThrow());
      }),

    deleteGrant: (ws, cardId, grantId) =>
      run(async (trx) => {
        if (!UUID.test(grantId)) return false;
        const ended = await trx
          .deleteFrom("workspace.grants")
          .where("grant_id", "=", grantId)
          .where("workspace_id", "=", ws)
          .where("card_id", "=", cardId)
          .where("link_id", "is", null)
          .returning(["grant_id", "workspace_id", "card_id", "grantee_user_id"])
          .execute();
        await auditEnded(trx, ended, "revoked");
        return ended.length > 0;
      }),

    liveLinksOn: (ws, cardId) =>
      run(async (trx) => {
        const rows = await linkQuery(trx)
          .where("workspace_id", "=", ws)
          .where("card_id", "=", cardId)
          .where(LINK_LIVE)
          .orderBy("created_at")
          .orderBy("link_id")
          .execute();
        return rows.map(linkOf);
      }),

    insertLink: (input: LinkInput) =>
      run(async (trx) => {
        const row = await trx
          .insertInto("workspace.links")
          .values({
            workspace_id: input.workspaceId,
            card_id: input.cardId,
            token_hash: input.tokenHash,
            access_role: input.role,
            expires_at: input.expiresAt,
            created_by_user_id: input.createdBy,
          })
          .returning("link_id")
          .executeTakeFirstOrThrow();
        return linkOf(await linkQuery(trx).where("link_id", "=", row.link_id).executeTakeFirstOrThrow());
      }),

    revokeLink: (ws, cardId, linkId) =>
      run(async (trx) => {
        if (!UUID.test(linkId)) return false;
        const result = await trx
          .updateTable("workspace.links")
          .set({ revoked_at: sql<string>`now()` })
          .where("link_id", "=", linkId)
          .where("workspace_id", "=", ws)
          .where("card_id", "=", cardId)
          .where(LINK_LIVE)
          .executeTakeFirst();
        if (Number(result.numUpdatedRows) === 0) return false;
        await trx.deleteFrom("workspace.grants").where("link_id", "=", linkId).execute();
        return true;
      }),

    redeem: (tokenHash, _redeemer) =>
      run(async (trx): Promise<Redemption | null> => {
        // The function takes the redeemer from the actor (platform.actor_user_id()): an actor
        // without a user id (system, a caller without a session) gets where the link points only.
        const result = await sql<{
          redeemed_grant_id: string | null;
          link_workspace_id: string;
          link_card_id: string;
          link_access_role: string;
          link_created_by_user_id: string;
        }>`select redeemed_grant_id, link_workspace_id, link_card_id, link_access_role, link_created_by_user_id
             from workspace.redeem_link(${tokenHash})`.execute(trx);
        const row = result.rows[0];
        if (row === undefined) return null;
        const where = { workspaceId: row.link_workspace_id, cardId: row.link_card_id, role: "viewer" as const };
        if (row.redeemed_grant_id === null) return { ...where, grant: null };
        // The redeemer now holds the grant, so RLS lets it read the row.
        const grant = await grantQuery(trx).where("g.grant_id", "=", row.redeemed_grant_id).executeTakeFirstOrThrow();
        return { ...where, grant: grantOf(grant) };
      }),

    revokeAllOf: (userId) =>
      run(async (trx) => {
        const links = await trx
          .updateTable("workspace.links")
          .set({ revoked_at: sql<string>`now()` })
          .where("created_by_user_id", "=", userId)
          .where("revoked_at", "is", null)
          .returning("link_id")
          .execute();
        if (links.length > 0) {
          await trx.deleteFrom("workspace.grants").where("link_id", "in", links.map((link) => link.link_id)).execute();
        }
        const grants = await trx
          .deleteFrom("workspace.grants")
          .where((eb) => eb.or([eb("grantee_user_id", "=", userId), eb("created_by_user_id", "=", userId)]))
          .returning(["grant_id", "workspace_id", "card_id", "grantee_user_id", "link_id"])
          .execute();
        await auditEnded(trx, grants.filter((grant) => grant.link_id === null), "account_closed");
        return links.length + grants.length;
      }),

    revokeGrantsTo: (userId) =>
      run(async (trx) => {
        const ended = await trx
          .deleteFrom("workspace.grants")
          .where("grantee_user_id", "=", userId)
          .where("link_id", "is", null)
          .returning(["grant_id", "workspace_id", "card_id", "grantee_user_id"])
          .execute();
        await auditEnded(trx, ended, "staff_role_lost");
        return ended.length;
      }),
  };
}
