// WS-05 engagement: where activity happens (specs/19 "## WS-05": the activity feed and card watches
// of the contract's applied writes; OQ-87). The writes are WS-01's and WS-02's, and WS-01 may not
// import this unit (specs/14), so AP-00 wraps the workspace repository the WS-01 card and document
// handlers and the WS-02 push write through: every write transaction records each card it writes
// or tombstones and, when the handler's work is done and before it commits, hands them to
// `recordWrites` in the same transaction. A transaction that rolls back records nothing.
//
//  - What a write was: a create (no live card before), a move (parent or order changed), an
//    update, or a delete (a tombstone, each card of a deleted subtree). Titles are the card's own
//    (cards hold no PII, doc 13 §3); the lineage is the card and its ancestors after the writes,
//    for a delete and for the origin of a move as they stood before.
//  - Grouping (activity.ts): the writes of one push mutation carry its `meta` (`tx.annotate`), and
//    the mutations with the same `meta.auditId` are one entry (one client tool call); the other
//    writes of the transaction are one entry, with the first `meta` without an audit id. A
//    document PUT is one `replace` entry.
//  - Each entry carries the highest change sequence its transaction drew (migration 0057): the
//    workspace stream sends it as `activity.appended` once its checkpoint reaches it.
//  - The record never fails a write (confirm, OQ-87): on PostgreSQL it runs in a savepoint that is
//    rolled back if it fails, and the failure is logged; the write still commits.
import { sql } from "kysely";
import type { Actor, Db } from "../../platform/db/index.js";
import { logger as rootLogger } from "../../platform/observability/index.js";
import type { Logger } from "../../platform/observability/index.js";
import type { CardContent, CardRow, WorkspaceRepository, WorkspaceTx, WriteNote } from "../store/index.js";
import type { RecordWritesInput, WriteMeta, WriteRecord } from "./activity.js";

export type RecordWritesPort = (trx: Db | null, input: RecordWritesInput) => Promise<void>;

/** One card write as it happened, its lineage resolved when the transaction's work is done. */
interface Pending {
  group: string;
  cardId: string;
  op: WriteRecord["op"];
  title: string | null;
  /** The parent before the write (a delete or a move), as it stood then. */
  parentBefore: string | null;
}

interface Group {
  meta?: WriteMeta;
  operation?: "replace";
}

const BATCH = "batch";

/** The user an actor writes as; null for the server's own writes. */
function userOf(actor: Actor | undefined): string | null {
  return actor === undefined || actor.kind === "system" || actor.userId === undefined ? null : actor.userId;
}

function opOf(before: CardRow | null, content: CardContent): WriteRecord["op"] {
  if (before === null) return "create";
  return before.parentId !== content.parentId || before.orderKey !== content.orderKey ? "move" : "update";
}

/** The writes of one transaction, collected through the wrapped WorkspaceTx. */
function recorder(tx: WorkspaceTx) {
  const pending: Pending[] = [];
  const groups = new Map<string, Group>([[BATCH, {}]]);
  /** Parents of the cards deleted in this transaction, as they stood before (their rows are gone). */
  const deletedParents = new Map<string, string | null>();
  let current = BATCH;
  /** The highest change sequence the transaction's writes drew (each write's rev). */
  let sequence: bigint | null = null;
  const drew = (rev: string): void => {
    const value = BigInt(rev);
    if (sequence === null || value > sequence) sequence = value;
  };

  function annotate(note: WriteNote): void {
    if (note.operation !== undefined) (groups.get(BATCH) as Group).operation = note.operation;
    const meta = note.meta;
    if (meta === undefined) {
      current = BATCH;
      return;
    }
    if (meta.auditId === undefined) {
      const batch = groups.get(BATCH) as Group;
      batch.meta ??= { ...meta };
      current = BATCH;
      return;
    }
    current = `audit:${meta.auditId}`;
    if (!groups.has(current)) groups.set(current, { meta: { ...meta } });
  }

  const wrapped: WorkspaceTx = {
    get workspaceId() { return tx.workspaceId; },
    get created() { return tx.created; },
    get documentRev() { return tx.documentRev; },
    get sequence() { return tx.sequence; },
    ...(tx.db === undefined ? {} : { db: tx.db }),
    getCard: (id) => tx.getCard(id),
    getTombstone: (id) => tx.getTombstone(id),
    listChildren: (parentId) => tx.listChildren(parentId),
    listCards: () => tx.listCards(),
    subtreeIds: (id) => tx.subtreeIds(id),
    getUi: () => tx.getUi(),
    touch: (change) => tx.touch(change),
    findMutation: (mutationId) => tx.findMutation(mutationId),
    saveMutation: (mutationId, outcome) => tx.saveMutation(mutationId, outcome),
    annotate,

    async writeCard(id, content) {
      const before = await tx.getCard(id);
      const written = await tx.writeCard(id, content);
      drew(written.rev);
      const op = opOf(before, content);
      pending.push({ group: current, cardId: id, op, title: content.title, parentBefore: op === "move" ? (before?.parentId ?? null) : null });
      return written;
    },

    async tombstoneCard(id) {
      const before = await tx.getCard(id);
      const tombstone = await tx.tombstoneCard(id);
      drew(tombstone.rev);
      deletedParents.set(id, before?.parentId ?? null);
      pending.push({ group: current, cardId: id, op: "delete", title: before?.title ?? null, parentBefore: before?.parentId ?? null });
      return tombstone;
    },
  };

  /** The card and its ancestors, card first; a card deleted here climbs through its old parent. */
  async function lineage(start: string | null, memo: Map<string, string[]>): Promise<string[]> {
    const out: string[] = [];
    const seen = new Set<string>();
    let id = start;
    while (id !== null && !seen.has(id)) {
      const known = memo.get(id);
      if (known !== undefined) {
        out.push(...known);
        break;
      }
      seen.add(id);
      out.push(id);
      if (deletedParents.has(id)) id = deletedParents.get(id) ?? null;
      else id = (await tx.getCard(id))?.parentId ?? null;
    }
    if (start !== null && out.length > 0) memo.set(start, out);
    return out;
  }

  /** The record inputs of the transaction, one per group with writes. */
  async function inputs(workspaceId: string, actorUserId: string | null): Promise<RecordWritesInput[]> {
    if (pending.length === 0) return [];
    const memo = new Map<string, string[]>();
    const byGroup = new Map<string, WriteRecord[]>();
    for (const p of pending) {
      const write: WriteRecord = { cardId: p.cardId, op: p.op, title: p.title, lineage: [] };
      if (p.op === "delete") write.lineage = [p.cardId, ...(await lineage(p.parentBefore, memo))];
      else write.lineage = await lineage(p.cardId, memo);
      if (p.op === "move") write.fromLineage = [p.cardId, ...(await lineage(p.parentBefore, memo))];
      byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), write]);
    }
    const out: RecordWritesInput[] = [];
    for (const [key, writes] of byGroup) {
      const group = groups.get(key) ?? {};
      out.push({
        workspaceId,
        actorUserId,
        writes,
        ...(group.meta === undefined ? {} : { meta: group.meta }),
        ...(key === BATCH && group.operation !== undefined ? { operation: group.operation } : {}),
        ...(sequence === null ? {} : { sequence: String(sequence) }),
      });
    }
    return out;
  }

  return { wrapped, inputs };
}

export interface RecordingOptions {
  record: RecordWritesPort;
  /**
   * Before the first entry, takes what all the entries of the transaction will need at once (the
   * user feed locks of the watches they remove, in ascending order). Fails as a record fails.
   */
  prepare?: (db: Db, inputs: readonly RecordWritesInput[]) => Promise<void>;
  log?: Logger;
}

/**
 * The workspace repository whose write transactions record their card writes through `record`
 * (WS-05 `recordWrites`) before they commit. Reads pass through unchanged.
 */
export function recordingRepository(inner: WorkspaceRepository, options: RecordingOptions, actor?: Actor): WorkspaceRepository {
  const log = options.log ?? rootLogger;
  return {
    as: (next) => recordingRepository(inner.as(next), options, next),
    listWorkspaces: () => inner.listWorkspaces(),
    getWorkspace: (id) => inner.getWorkspace(id),
    deleteWorkspace: (id, condition) => inner.deleteWorkspace(id, condition),
    wasDeleted: (id) => inner.wasDeleted(id),
    changesAfter: (id, after, limit, live) => inner.changesAfter(id, after, limit, live),
    transact(id, transactOptions, fn) {
      if (!transactOptions.write) return inner.transact(id, transactOptions, fn);
      return inner.transact(id, transactOptions, async (tx) => {
        const { wrapped, inputs } = recorder(tx);
        const result = await fn(wrapped);
        const entries = await inputs(tx.workspaceId, userOf(actor));
        if (entries.length > 0 && tx.db !== undefined && options.prepare !== undefined) await prepareSafely(tx.db, entries);
        for (const input of entries) await recordSafely(tx.db ?? null, input);
        return result;
      });
    },
  };

  /** Prepares the entries; a failure is rolled back to a savepoint and logged, never thrown. */
  async function prepareSafely(db: Db, entries: readonly RecordWritesInput[]): Promise<void> {
    await sql`savepoint engagement_prepare`.execute(db);
    try {
      await options.prepare?.(db, entries);
      // Released, not rolled back: the locks it took stay with the transaction.
      await sql`release savepoint engagement_prepare`.execute(db);
    } catch (error) {
      await sql`rollback to savepoint engagement_prepare`.execute(db);
      log.warn("activity not prepared", { workspace_id: entries[0]?.workspaceId, err: error });
    }
  }

  /** Records one entry; a failure is rolled back to a savepoint and logged, never thrown. */
  async function recordSafely(db: Db | null, input: RecordWritesInput): Promise<void> {
    if (db !== null) await sql`savepoint engagement_activity`.execute(db);
    try {
      await options.record(db, input);
      if (db !== null) await sql`release savepoint engagement_activity`.execute(db);
    } catch (error) {
      if (db !== null) await sql`rollback to savepoint engagement_activity`.execute(db);
      log.warn("activity not recorded", { workspace_id: input.workspaceId, writes: input.writes.length, err: error });
    }
  }
}
