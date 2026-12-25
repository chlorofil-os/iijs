// WS-05 engagement: card watches (contract `/me/watches`, kinds `card.changed` / `card.deleted`,
// doc 13 §2 "Operations watching partner/policy cards"). A watch follows one card, or with
// `subtree` the card and every card under it at the time of each write. Each activity entry whose
// writes touch it gives the watcher one notification through the fan-out, never for the
// watcher's own writes; the permanent delete of the watched card gives one last `card.deleted`
// and removes the watch. A watcher who can no longer reach the workspace gets nothing, and the
// watch is listed `inaccessible`. (confirm: access is the workspace's people (Audience) until
// WS-04 grants give card-level access)
import type { WriteRecord } from "./activity.js";
import type { NotificationCreate } from "./notifications.js";
import type { ActivityRow, EngagementTx, WatchRow } from "./types.js";

/** Whether `write` touches what `watch` follows. */
export function touches(watch: WatchRow, write: WriteRecord): boolean {
  if (write.cardId === watch.cardId) return true;
  if (!watch.subtree) return false;
  return write.lineage.includes(watch.cardId) || (write.fromLineage?.includes(watch.cardId) ?? false);
}

/** Contract Watch. */
export function listedWatch(row: WatchRow, inaccessible: boolean): Record<string, unknown> {
  const watch: Record<string, unknown> = {
    id: row.id,
    workspaceId: row.workspaceId,
    cardId: row.cardId,
    subtree: row.subtree,
    createdAt: row.createdAt,
  };
  if (inaccessible) watch["inaccessible"] = true;
  return watch;
}

/** One notification to one watcher. */
export interface WatchNotice {
  userId: string;
  create: NotificationCreate;
}

/** The watches `writes` remove: those whose card they delete. */
function removedBy(watches: readonly WatchRow[], writes: readonly WriteRecord[]): WatchRow[] {
  const deleted = new Set(writes.filter((w) => w.op === "delete").map((w) => w.cardId));
  return watches.filter((watch) => deleted.has(watch.cardId));
}

/**
 * Takes up front, in one ascending set, the feed locks of every user whose watch `writes` remove
 * (each removal is an event of its owner's feed; userevents.ts), so that a transaction recording
 * several entries never takes one of them out of order.
 */
export async function lockWatchFeeds(tx: EngagementTx, workspaceId: string, writes: readonly WriteRecord[]): Promise<void> {
  if (!writes.some((w) => w.op === "delete")) return;
  const owners = removedBy(await tx.watchesIn(workspaceId), writes).map((watch) => watch.userId);
  if (owners.length > 0) await tx.lockUserFeeds(owners);
}

/**
 * The notifications an activity entry gives the watchers of its workspace (one per watcher at
 * most), removing the watches of deleted cards. `members` gives the people of the workspace (asked
 * only when a watch is hit).
 */
export async function watchNotices(
  tx: EngagementTx,
  entry: ActivityRow,
  writes: readonly WriteRecord[],
  members: () => Promise<ReadonlySet<string>>,
): Promise<WatchNotice[]> {
  const watches = await tx.watchesIn(entry.workspaceId);
  if (watches.length === 0) return [];
  const deleted = new Map(writes.filter((w) => w.op === "delete").map((w) => [w.cardId, w]));
  // Every watch this entry removes has its owner's feed locked before the first removal.
  const removed = removedBy(watches, writes);
  if (removed.length > 0) await tx.lockUserFeeds(removed.map((watch) => watch.userId));
  const perUser = new Map<string, { gone?: WriteRecord; hit?: { watch: WatchRow; write: WriteRecord } }>();
  let people: ReadonlySet<string> | undefined;
  for (const watch of watches) {
    const hit = writes.find((w) => touches(watch, w));
    if (hit === undefined) continue;
    const gone = deleted.get(watch.cardId);
    // The watch goes with its card, for the writer too.
    if (gone !== undefined) await tx.deleteWatch(watch.id);
    if (watch.userId === entry.actorUserId) continue;
    people ??= await members();
    if (!people.has(watch.userId)) continue;
    const slot = perUser.get(watch.userId) ?? {};
    if (gone !== undefined) slot.gone ??= gone;
    else slot.hit ??= { watch, write: hit };
    perUser.set(watch.userId, slot);
  }
  const notices: WatchNotice[] = [];
  for (const [userId, { gone, hit }] of perUser) {
    const recipients = { principals: [userId] };
    if (gone !== undefined) {
      notices.push({ userId, create: { recipients, body: { kind: "card.deleted", level: "info", text: `Deleted ${gone.title ?? "a card"}` } } });
    } else if (hit !== undefined) {
      const cardId = hit.write.op === "delete" ? hit.watch.cardId : hit.write.cardId;
      notices.push({ userId, create: { recipients, body: { kind: "card.changed", level: "info", text: entry.summary, cardId } } });
    }
  }
  return notices;
}
