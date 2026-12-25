// WS-01 store: the PostgreSQL WorkspaceRepository over `workspace.workspaces`, `workspace.cards`,
// `workspace.tombstones` and (WS-02) `workspace.mutations`, through AP-02 only (specs/16 "## AP-02";
// specs/14 §2 rule 6).
//
// A write transaction locks the workspace row first (SELECT … FOR UPDATE): writes on one
// workspace are serialised, every card write draws the next value of the row's change_sequence,
// and those values commit in order, so a pull never sees a gap that later fills (WS-02
// behaviour 2). A committed change is announced with NOTIFY on channel `workspace_change`
// (payload `<workspace id>:<sequence>`), delivered at commit to every listener on any node (WS-02
// behaviour 5; the listener is WS-03's).
//
// A deleted workspace id is remembered in `workspace.deleted_workspaces` (migration 0029) and
// never created again: `transact` with `create` checks it first, and the insert trigger of 0029
// (SQLSTATE WS410) refuses a create that raced the delete, which `transact` answers as null.
import { sql } from "kysely";
import type { JsonValue } from "../../db/types.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import type {
  CardContent,
  CardRow,
  ChangePage,
  ChangeRow,
  RevCondition,
  StoredOutcome,
  TombstoneRow,
  WorkspaceRecord,
  WorkspaceRepository,
  WorkspaceOwnership,
  WorkspaceTx,
  WriteOutcome,
} from "./types.js";

/**
 * The actor of a repository built without one: `system`, for jobs and provisioning outside a
 * request. A request uses `as(callerActor)` (WS-07: the actor comes from the IAM-04 session).
 */
const SYSTEM: Actor = { kind: "system" };

/** The NOTIFY channel of committed workspace changes (WS-03 listens). */
export const CHANGE_CHANNEL = "workspace_change";

/** ISO 8601 UTC with microseconds, the contract's Timestamp (format date-time). */
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const iso = (column: string) => sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', ${ISO_UTC})`;

const jsonb = (value: unknown) => sql<JsonValue>`${JSON.stringify(value)}::jsonb`;

function recordQuery(trx: Db) {
  return trx
    .selectFrom("workspace.workspaces")
    .select([
      "workspace_id as id",
      "title",
      "document_revision as rev",
      iso("created_at").as("createdAt"),
      iso("updated_at").as("updatedAt"),
    ]);
}

function cardQuery(trx: Db, workspaceId: string) {
  return trx
    .selectFrom("workspace.cards")
    .select([
      "card_id",
      "parent_card_id",
      "order_key",
      "card_type",
      "title",
      "is_auto_title",
      "data",
      "capabilities",
      "tile",
      "binned",
      "revision",
      iso("created_at").as("createdAt"),
      iso("updated_at").as("updatedAt"),
    ])
    .where("workspace_id", "=", workspaceId);
}

type CardSelect = Awaited<ReturnType<ReturnType<typeof cardQuery>["executeTakeFirstOrThrow"]>>;

function cardRowOf(row: CardSelect): CardRow {
  const card: CardRow = {
    id: row.card_id,
    parentId: row.parent_card_id,
    orderKey: row.order_key,
    type: row.card_type,
    title: row.title,
    autoTitle: row.is_auto_title,
    data: row.data,
    capabilities: row.capabilities as Record<string, boolean>,
    rev: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (row.tile !== null) card.tile = row.tile as unknown as CardRow["tile"];
  if (row.binned !== null) card.binned = row.binned as unknown as CardRow["binned"];
  return card;
}

function tombstoneQuery(trx: Db, workspaceId: string) {
  return trx
    .selectFrom("workspace.tombstones")
    .select(["card_id", "revision", iso("deleted_at").as("deletedAt")])
    .where("workspace_id", "=", workspaceId);
}

/** The SQL form of a revision condition; null when nothing can match (an empty If-Match list). */
function conditionSql(condition: RevCondition) {
  switch (condition.kind) {
    case "absent":
      return sql<boolean>`document_revision = 0`;
    case "any":
      return sql<boolean>`document_revision > 0`;
    case "oneOf":
      if (condition.revs.length === 0) return null;
      return sql<boolean>`document_revision > 0 and document_revision in (${sql.join(condition.revs.map((rev) => sql`${rev}::bigint`))})`;
  }
}

/** SQLSTATE of trigger_workspaces_refuse_deleted_id (migration 0029): the id was deleted. */
const DELETED_ID = "WS410";

function isDeletedIdRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === DELETED_ID;
}

async function deletedId(trx: Db, id: string): Promise<boolean> {
  const row = await trx
    .selectFrom("workspace.deleted_workspaces")
    .select("workspace_id")
    .where("workspace_id", "=", id)
    .executeTakeFirst();
  return row !== undefined;
}

/** After a write matched no row: the workspace is unknown, or its rev did not match. */
async function missingOrStale(trx: Db, id: string): Promise<WriteOutcome<never>> {
  const row = await trx
    .selectFrom("workspace.workspaces")
    .select("document_revision")
    .where("workspace_id", "=", id)
    .executeTakeFirst();
  if (row === undefined) return { outcome: "missing" };
  return { outcome: "stale", currentRev: row.document_revision === "0" ? null : row.document_revision };
}

/** The WS-07 columns of a new workspace row; a client-created one without ownership is a book. */
function ownershipColumns(ownership: WorkspaceOwnership | undefined) {
  if (ownership === undefined) return {};
  return {
    workspace_kind: ownership.kind,
    owner_user_id: ownership.ownerUserId,
    shared_role_names: sql<string[]>`${[...ownership.sharedRoleNames]}::text[]`,
    provision_key: ownership.provisionKey,
  };
}

/** The WorkspaceTx of one locked (or read) workspace row. */
function workspaceTx(trx: Db, workspaceId: string, created: boolean, documentRev: string, sequence: string): WorkspaceTx {
  let notified = false;

  /** Draws the next change sequence value; the row is locked by this transaction. */
  const nextSequence = async (): Promise<string> => {
    const row = await trx
      .updateTable("workspace.workspaces")
      .set({ change_sequence: sql`change_sequence + 1` })
      .where("workspace_id", "=", workspaceId)
      .returning("change_sequence")
      .executeTakeFirstOrThrow();
    if (!notified) {
      // One NOTIFY per transaction is enough: listeners read the feed from their checkpoint. It
      // is delivered at commit, with the sequence as it stands then read by the listener.
      notified = true;
      await sql`select pg_notify(${CHANGE_CHANNEL}, ${workspaceId})`.execute(trx);
    }
    return row.change_sequence;
  };

  const contentColumns = (content: CardContent) => ({
    parent_card_id: content.parentId,
    order_key: content.orderKey,
    card_type: content.type,
    title: content.title,
    is_auto_title: content.autoTitle,
    data: jsonb(content.data),
    capabilities: jsonb(content.capabilities),
    tile: content.tile === undefined ? null : jsonb(content.tile),
    binned: content.binned === undefined ? null : jsonb(content.binned),
  });

  return {
    workspaceId,
    created,
    documentRev,
    sequence,
    db: trx,

    async getCard(id) {
      const row = await cardQuery(trx, workspaceId).where("card_id", "=", id).executeTakeFirst();
      return row === undefined ? null : cardRowOf(row);
    },

    async getTombstone(id) {
      const row = await tombstoneQuery(trx, workspaceId).where("card_id", "=", id).executeTakeFirst();
      return row === undefined ? null : { id: row.card_id, rev: row.revision, deletedAt: row.deletedAt };
    },

    async listChildren(parentId) {
      const rows = await cardQuery(trx, workspaceId)
        .where("parent_card_id", "=", parentId)
        .orderBy("order_key")
        .orderBy(sql`card_id collate "C"`)
        .execute();
      return rows.map(cardRowOf);
    },

    async listCards() {
      const rows = await cardQuery(trx, workspaceId).execute();
      return rows.map(cardRowOf);
    },

    async subtreeIds(id) {
      // Depth first in sibling order: the path of (order_key, card_id) pairs sorts the walk.
      const result = await sql<{ card_id: string }>`
        with recursive walk as (
          select c.card_id, array[convert_to(c.order_key, 'UTF8') || '\\x00'::bytea || convert_to(c.card_id, 'UTF8')] as path
            from workspace.cards c
           where c.workspace_id = ${workspaceId} and c.card_id = ${id}
          union all
          select c.card_id, w.path || (convert_to(c.order_key, 'UTF8') || '\\x00'::bytea || convert_to(c.card_id, 'UTF8'))
            from workspace.cards c
            join walk w on c.parent_card_id = w.card_id
           where c.workspace_id = ${workspaceId} and cardinality(w.path) < 10000
        )
        select card_id from walk order by path`.execute(trx);
      return result.rows.map((row) => row.card_id);
    },

    async writeCard(id, content) {
      const revision = await nextSequence();
      const columns = { ...contentColumns(content), revision };
      const row = await trx
        .insertInto("workspace.cards")
        .values({ workspace_id: workspaceId, card_id: id, ...columns })
        .onConflict((conflict) => conflict.columns(["workspace_id", "card_id"]).doUpdateSet(columns))
        .returning(["card_id"])
        .executeTakeFirstOrThrow();
      await trx.deleteFrom("workspace.tombstones").where("workspace_id", "=", workspaceId).where("card_id", "=", row.card_id).execute();
      const written = await cardQuery(trx, workspaceId).where("card_id", "=", id).executeTakeFirstOrThrow();
      return cardRowOf(written);
    },

    async tombstoneCard(id) {
      const revision = await nextSequence();
      await trx.deleteFrom("workspace.cards").where("workspace_id", "=", workspaceId).where("card_id", "=", id).execute();
      await trx
        .insertInto("workspace.tombstones")
        .values({ workspace_id: workspaceId, card_id: id, revision })
        .onConflict((conflict) => conflict.columns(["workspace_id", "card_id"]).doUpdateSet({ revision, deleted_at: sql`now()` }))
        .execute();
      const row = await tombstoneQuery(trx, workspaceId).where("card_id", "=", id).executeTakeFirstOrThrow();
      return { id: row.card_id, rev: row.revision, deletedAt: row.deletedAt };
    },

    async getUi() {
      const row = await trx
        .selectFrom("workspace.workspaces")
        .select("ui")
        .where("workspace_id", "=", workspaceId)
        .executeTakeFirstOrThrow();
      return row.ui as Record<string, unknown> | null;
    },

    async touch(change = {}) {
      const title = change.title !== undefined && change.title.trim() !== "" ? change.title : undefined;
      const row = await trx
        .updateTable("workspace.workspaces")
        .set({
          document_revision: sql`document_revision + 1`,
          ...(change.ui === undefined ? {} : { ui: change.ui === null ? null : jsonb(change.ui) }),
          ...(title === undefined ? {} : { title }),
        })
        .where("workspace_id", "=", workspaceId)
        .returning("document_revision")
        .executeTakeFirstOrThrow();
      return row.document_revision;
    },

    async findMutation(mutationId) {
      const row = await trx
        .selectFrom("workspace.mutations")
        .select(["outcome", "outcome_entry"])
        .where("workspace_id", "=", workspaceId)
        .where("mutation_id", "=", mutationId)
        .executeTakeFirst();
      if (row === undefined) return null;
      return { outcome: row.outcome as StoredOutcome["outcome"], entry: row.outcome_entry as Record<string, unknown> };
    },

    async saveMutation(mutationId, stored) {
      await trx
        .insertInto("workspace.mutations")
        .values({
          workspace_id: workspaceId,
          mutation_id: mutationId,
          outcome: stored.outcome,
          outcome_entry: jsonb(stored.entry),
        })
        .execute();
    },
  };
}

export function createWorkspaceRepository(db: Database, actor: Actor = SYSTEM): WorkspaceRepository {
  return {
    as: (actor) => createWorkspaceRepository(db, actor),

    listWorkspaces: () =>
      db.withTransaction(actor, (trx) => recordQuery(trx).orderBy("created_at").orderBy("workspace_id").execute()),

    getWorkspace: (id) =>
      db.withTransaction(actor, async (trx): Promise<WorkspaceRecord | null> => {
        const row = await recordQuery(trx).where("workspace_id", "=", id).executeTakeFirst();
        return row ?? null;
      }),

    transact: (id, options, fn) =>
      db
        .withTransaction(actor, async (trx) => {
          let created = false;
          // A deleted id is not created again; its row is missing, so the answer is null.
          if (options.create !== undefined && !(await deletedId(trx, id))) {
            const inserted = await trx
              .insertInto("workspace.workspaces")
              .values({
                workspace_id: id,
                title: options.create.title,
                ...ownershipColumns(options.create.ownership),
              })
              .onConflict((conflict) => conflict.column("workspace_id").doNothing())
              .returning("workspace_id")
              .executeTakeFirst();
            created = inserted !== undefined;
          }
          let query = trx
            .selectFrom("workspace.workspaces")
            .select(["document_revision", "change_sequence"])
            .where("workspace_id", "=", id);
          if (options.write) query = query.forUpdate();
          const row = await query.executeTakeFirst();
          if (row === undefined) return null;
          return fn(workspaceTx(trx, id, created, row.document_revision, row.change_sequence));
        })
        .catch((error: unknown) => {
          // The create raced the delete of this id and the trigger of 0029 refused it.
          if (isDeletedIdRefusal(error)) return null;
          throw error;
        }),

    deleteWorkspace: (id, condition) =>
      db.withTransaction(actor, async (trx) => {
        let query = trx.deleteFrom("workspace.workspaces").where("workspace_id", "=", id);
        if (condition !== undefined) {
          const where = conditionSql(condition);
          if (where === null) return missingOrStale(trx, id);
          query = query.where(where);
        }
        // Cards, tombstones and mutations go with the row (on delete cascade).
        const deleted = await query.returning("workspace_id").executeTakeFirst();
        if (deleted === undefined) return missingOrStale(trx, id);
        // Remembered in the same transaction: once the delete commits, no create of the id can.
        await trx
          .insertInto("workspace.deleted_workspaces")
          .values({ workspace_id: id })
          .onConflict((conflict) => conflict.column("workspace_id").doNothing())
          .execute();
        await sql`select pg_notify(${CHANGE_CHANNEL}, ${id})`.execute(trx);
        return { outcome: "done", value: null };
      }),

    wasDeleted: (id) => db.withTransaction(actor, (trx) => deletedId(trx, id)),

    changesAfter: (id, after, limit, live) =>
      db.withTransaction(actor, async (trx): Promise<ChangePage | null> => {
        // The sequence first: every revision up to it is committed (writers commit in sequence
        // order), so reading up to it can never skip a change that commits later.
        const head = await trx
          .selectFrom("workspace.workspaces")
          .select("change_sequence")
          .where("workspace_id", "=", id)
          .executeTakeFirst();
        if (head === undefined) return null;
        const sequence = head.change_sequence;
        const cards = await cardQuery(trx, id)
          .where("revision", ">", after)
          .where("revision", "<=", sequence)
          .orderBy("revision")
          .limit(limit + 1)
          .execute();
        const changes: { revision: bigint; row: ChangeRow }[] = cards.map((card) => ({
          revision: BigInt(card.revision),
          row: { kind: "card", card: cardRowOf(card) },
        }));
        if (!live) {
          const tombstones = await tombstoneQuery(trx, id)
            .where("revision", ">", after)
            .where("revision", "<=", sequence)
            .orderBy("revision")
            .limit(limit + 1)
            .execute();
          for (const tombstone of tombstones) {
            const row: TombstoneRow = { id: tombstone.card_id, rev: tombstone.revision, deletedAt: tombstone.deletedAt };
            changes.push({ revision: BigInt(tombstone.revision), row: { kind: "tombstone", tombstone: row } });
          }
          changes.sort((a, b) => (a.revision < b.revision ? -1 : a.revision > b.revision ? 1 : 0));
        }
        return { changes: changes.slice(0, limit + 1).map((change) => change.row), sequence };
      }),
  };
}
