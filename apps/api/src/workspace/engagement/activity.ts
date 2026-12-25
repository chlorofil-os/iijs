// WS-05 engagement: the activity feed (contract listActivity, ActivityEntry). One entry per
// client tool call whose writes carried `meta` (push mutations with the same `meta.auditId`), else
// one per write batch; each entry is also matched against the card watches (watches.ts).
//
// The writes reach this unit through `recordWrites`, which the writers call after they applied
// them, in the same transaction. (confirm: WS-01 and WS-02 do not call it yet; AP-00 wires it as a
// post-write hook once those units take one, specs/14 forbids WS-01 importing WS-05.)
import type { Db } from "../../platform/db/index.js";
import { readableIds } from "../store/index.js";
import type { AccessView, WorkspaceTx } from "../store/index.js";
import type { ActivityOperation, ActivityRow, ActorKindOfActivity, EngagementTx } from "./types.js";

/** One applied card write. */
export interface WriteRecord {
  cardId: string;
  op: Exclude<ActivityOperation, "replace">;
  /** The card's title (cards hold no PII, doc 13 §3); null when unknown. */
  title: string | null;
  /** The card and its ancestors at the time of the write, card first, root last. */
  lineage: string[];
  /** For a move: the lineage before it. */
  fromLineage?: string[];
}

/** Contract WriteMeta. */
export interface WriteMeta {
  tool: string;
  auditId?: string;
  caller: string;
}

export interface RecordWritesInput {
  workspaceId: string;
  /** The writing user; null for the server's own writes. */
  actorUserId: string | null;
  meta?: WriteMeta;
  /** `replace` for a whole-document PUT or an import; otherwise from the writes. */
  operation?: "replace";
  writes: WriteRecord[];
  /**
   * The highest change sequence the transaction of the writes drew (the recorder's; migration
   * 0057): the checkpoint at which the workspace stream sends the entry. Absent: never streamed.
   */
  sequence?: string;
}

/** Most card ids one entry keeps (the reference server's cut). */
const MAX_CARD_IDS = 100;

const VERBS: Record<ActivityOperation, string> = { create: "Created", update: "Changed", move: "Moved", delete: "Deleted", replace: "Saved" };

/** Contract ActivityActor.kind from `meta.caller`: `ui` is the user, `iframe:` / `card:` an app. */
export function actorKindOf(actorUserId: string | null, caller: string | undefined): ActorKindOfActivity {
  if (actorUserId === null) return "system";
  if (caller === "assistant" || caller === "external") return caller;
  if (caller !== undefined && /^(iframe|card):/.test(caller)) return "app";
  return "user";
}

/** One operation for several writes: theirs when they agree, else `update`. */
export function operationOf(writes: readonly WriteRecord[]): ActivityOperation {
  const ops = new Set(writes.map((w) => w.op));
  const [only] = ops;
  return ops.size === 1 && only !== undefined ? only : "update";
}

/** The verb and the first three of `titles` (null: a deleted card), with how many more. */
export function summaryOfTitles(operation: ActivityOperation, titles: readonly (string | null)[]): string {
  const named = titles.slice(0, 3).map((title) => title ?? "a deleted card");
  const more = titles.length > 3 ? ` and ${titles.length - 3} more` : "";
  return `${VERBS[operation]} ${named.join(", ")}${more}`;
}

/** Server wording: the verb and up to three card titles (no person is named, behaviour 5). */
export function summaryOf(operation: ActivityOperation, writes: readonly WriteRecord[], cardIds: readonly string[]): string {
  const titles = cardIds.map((id) => {
    const write = writes.find((w) => w.cardId === id);
    if (write === undefined || write.op === "delete") return null;
    return write.title ?? "a card";
  });
  return summaryOfTitles(operation, titles);
}

/** The activity entry of a write batch; null for an empty batch. */
export function activityEntryOf(id: string, at: string, input: RecordWritesInput): ActivityRow | null {
  if (input.writes.length === 0) return null;
  const cardIds = [...new Set(input.writes.map((w) => w.cardId))].slice(0, MAX_CARD_IDS);
  const operation = input.operation ?? operationOf(input.writes);
  return {
    id,
    workspaceId: input.workspaceId,
    at,
    actorUserId: input.actorUserId,
    actorKind: actorKindOf(input.actorUserId, input.meta?.caller),
    operation,
    tool: input.meta?.tool ?? null,
    auditId: input.meta?.auditId ?? null,
    cardIds,
    summary: summaryOf(operation, input.writes, cardIds),
    sequence: input.sequence ?? null,
  };
}

/**
 * Contract ActivityEntry, `cardIds` and `summary` as given (already cut to what the reader may
 * see: the stored summary names cards of the whole batch).
 */
export function listedActivity(row: ActivityRow, cardIds: readonly string[] = row.cardIds, summary: string = row.summary): Record<string, unknown> {
  const actor: Record<string, unknown> = { kind: row.actorKind };
  if (row.actorUserId !== null) actor["id"] = row.actorUserId;
  return {
    id: row.id,
    at: row.at,
    actor,
    operation: row.operation,
    ...(row.tool === null ? {} : { tool: row.tool }),
    ...(row.auditId === null ? {} : { auditId: row.auditId }),
    cardIds: [...cardIds],
    summary,
    undoable: row.auditId !== null,
  };
}

/** Appends the entry of a write batch; the entry, or null when there was nothing to record. */
export async function appendActivity(tx: EngagementTx, id: string, at: string, input: RecordWritesInput): Promise<ActivityRow | null> {
  const entry = activityEntryOf(id, at, input);
  if (entry !== null) await tx.appendActivity(entry);
  return entry;
}

export type RecordWrites = (trx: Db | null, input: RecordWritesInput) => Promise<void>;

/**
 * The contract ActivityEntry of each of `rows` the reader of `view` may see (L4), in order: as
 * stored for a workspace-wide role; for any other reader the cards of the entry it can read now
 * and a summary of their titles only (the stored one names every card of the batch), the entry
 * dropped when none is left. A deleted card is shown to no such reader: nothing tells whether it
 * was in a subtree the reader holds. Shared by GET …/activity and the workspace stream's
 * `activity.appended`. (confirm: the reference server keeps one summary)
 */
export async function readableActivity(wtx: WorkspaceTx, view: AccessView, rows: readonly ActivityRow[]): Promise<Record<string, unknown>[]> {
  if (rows.length === 0) return [];
  const readable = await readableIds(wtx, view);
  const items: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (readable === "all") {
      items.push(listedActivity(row));
      continue;
    }
    const shown = row.cardIds.filter((id) => readable.has(id));
    if (shown.length === 0) continue;
    if (shown.length === row.cardIds.length) {
      items.push(listedActivity(row));
      continue;
    }
    const titles: (string | null)[] = [];
    for (const id of shown) titles.push((await wtx.getCard(id))?.title ?? null);
    items.push(listedActivity(row, shown, summaryOfTitles(row.operation, titles)));
  }
  return items;
}
