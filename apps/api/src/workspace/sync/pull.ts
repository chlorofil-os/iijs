// WS-02 sync: pull (contract operation syncPull, specs/19 "## WS-02"). The change feed after a
// checkpoint, oldest first: each change is the full current record or a tombstone, a card
// changed several times appears once at its latest position (its revision). The checkpoint is
// the decimal change sequence of the workspace (opaque to the client).
import { DOCUMENT_LIMITS, cardRecord, tombstoneRecord } from "../store/index.js";
import type { ChangeRow, WorkspaceRepository } from "../store/index.js";

/** Page size without `limit` (the reference server's). */
export const DEFAULT_PULL_LIMIT = 200;

/** A checkpoint this server issues: a decimal change sequence a bigint holds. */
const CHECKPOINT = /^[0-9]{1,18}$/;

/** Contract PullResponse. */
export interface PullResult {
  changes: Record<string, unknown>[];
  checkpoint: string;
  hasMore: boolean;
}

function recordOf(change: ChangeRow): { record: Record<string, unknown>; rev: string } {
  return change.kind === "card"
    ? { record: cardRecord(change.card), rev: change.card.rev }
    : { record: tombstoneRecord(change.tombstone), rev: change.tombstone.rev };
}

/**
 * The page after checkpoint (null means all live records). Returns "missing" when the
 * workspace does not exist; "expired" (410) for a checkpoint this server cannot continue from:
 * not one it issued, or ahead of the feed (a workspace deleted and created again).
 * (confirm: tombstones are not purged yet, so no checkpoint expires by age; with the purge, a
 * checkpoint older than the oldest purged tombstone is expired too.)
 */
export async function pull(
  repository: WorkspaceRepository,
  ws: string,
  checkpoint: string | null,
  limit: number,
  visible?: (change: ChangeRow) => boolean,
): Promise<PullResult | "missing" | "expired"> {
  if (checkpoint !== null && !CHECKPOINT.test(checkpoint)) {
    // Unknown workspace stays 404 before any checkpoint question.
    return (await repository.getWorkspace(ws)) === null ? "missing" : "expired";
  }
  const capped = Math.min(limit, DOCUMENT_LIMITS.maxPullLimit);
  const page = await repository.changesAfter(ws, checkpoint ?? "0", capped, checkpoint === null);
  if (page === null) return "missing";
  if (checkpoint !== null && BigInt(checkpoint) > BigInt(page.sequence)) return "expired";
  const hasMore = page.changes.length > capped;
  const window = page.changes.slice(0, capped);
  const changes = window.map(recordOf);
  const last = changes.at(-1);
  const next = hasMore && last !== undefined ? last.rev : changes.length === 0 && checkpoint !== null ? checkpoint : page.sequence;
  // Filtered after paging: the checkpoint still moves past what the caller may not see.
  const shown = visible === undefined ? changes : changes.filter((_change, i) => visible(window[i] as ChangeRow));
  return { changes: shown.map((change) => change.record), checkpoint: next, hasMore };
}
