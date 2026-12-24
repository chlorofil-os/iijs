/**
 * WS-07 directory, the IAM-10 ports (doc 14 §6). `Anonymiser`: the personal workspaces of the user are archived in the
 * caller's transaction (migration 0051), which hides them from everyone but the system actor (WS-04 grantees and shared
 * staff included; their links are no longer redeemed) and freezes them; the cards stay as they are, so the answer names
 * them as kept (OQ-74). `DataExporter`: the cards of those workspaces.
 */
import { sql } from "kysely";
import type { Anonymiser, DataExporter } from "../../iam/privacy/index.js";
import { audit } from "../../platform/audit/index.js";
import type { Database } from "../../platform/db/index.js";

/** What the answer of `DELETE /me` names for a user with cards. */
export const WORKSPACE_RETAINED = "workspace and its cards: archived, not visible to anyone";

export function workspaceAnonymiser(): Anonymiser {
  return {
    name: "workspaces",
    async anonymise(trx, userId) {
      const { rows } = await sql<{ archived: number }>`select workspace.archive_workspaces_of(${userId}) as archived`.execute(trx);
      const archived = rows[0]?.archived ?? 0;
      if (archived === 0) return { retained: [] };
      await audit(trx, { action: "workspaces_archived", entityType: "user", entityId: userId, metadata: { request_kind: "erasure", rows: archived } });
      return { retained: [WORKSPACE_RETAINED] };
    },
  };
}

/** Read as the system actor and limited to the workspaces `userId` owns that are in use. */
export function workspaceExporter(db: Database): DataExporter {
  return {
    name: "workspaces",
    export: (userId) =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const workspaces = await trx.selectFrom("workspace.workspaces").select(["workspace_id", "title"])
          .where("owner_user_id", "=", userId).where("archived_at", "is", null).orderBy("created_at").orderBy("workspace_id").execute();
        const cards = workspaces.length === 0 ? [] : await trx.selectFrom("workspace.cards")
          .select(["workspace_id", "card_id", "parent_card_id", "card_type", "title", "data"])
          .where("workspace_id", "in", workspaces.map((row) => row.workspace_id)).orderBy("created_at").orderBy("card_id").execute();
        return {
          workspaces: workspaces.map((workspace) => ({
            ...workspace,
            cards: cards.filter((card) => card.workspace_id === workspace.workspace_id).map(({ workspace_id: _, ...card }) => card),
          })),
        };
      }),
  };
}
