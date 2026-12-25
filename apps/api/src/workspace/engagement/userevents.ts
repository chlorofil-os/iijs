// WS-05 engagement: the events of the user stream (contract userStream, asyncapi channel userStream;
// OQ-87). Every change to a user's inbox and card watches is one event of that user's feed, written
// in the transaction of the change (migration 0055), whoever makes it: the fan-out job (`system`)
// that fills an inbox, the user who reads or deletes, a writer whose delete removes another user's
// watch. `withUserEvents` wraps the EngagementTx of both repositories, so no caller has to remember.
//
//  - notification.created: the contract Notification, for each inbox row inserted.
//  - notification.read: `{ ids, readAt }` of the rows a mark changed (none changed: no event).
//  - notification.deleted: `{ id }`.
//  - watch.changed: the contract Watch, on a new watch and on a changed `subtree`.
//  - watch.deleted: `{ id, workspaceId }`, whoever removed it (the card's delete too).
// Account deletion removes the user's feed with the rest (`removeUserData`), and tells nobody.
import type { EngagementTx, InboxNotification } from "./types.js";
import { listedWatch } from "./watches.js";

/** Contract Notification. */
export function listedNotification(row: InboxNotification): Record<string, unknown> {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kind: row.kind,
    level: row.level,
    text: row.text,
    ...(row.cardId === null ? {} : { cardId: row.cardId }),
    ...(row.action === null ? {} : { action: row.action }),
    // The sender's id only: the client names people from listPeople (behaviour 4).
    ...(row.actorUserId === null ? {} : { actor: { id: row.actorUserId } }),
    createdAt: row.createdAt,
    readAt: row.readAt,
  };
}

/** The same transaction, each inbox and watch change also appended to its user's feed. */
export function withUserEvents(tx: EngagementTx): EngagementTx {
  return {
    ...tx,

    async insertInbox(row) {
      await tx.insertInbox(row);
      await tx.appendUserEvent(row.recipientUserId, "notification.created", listedNotification(row));
    },

    async insertInboxOnce(row) {
      const inserted = await tx.insertInboxOnce(row);
      if (inserted) await tx.appendUserEvent(row.recipientUserId, "notification.created", listedNotification(row));
      return inserted;
    },

    async markRead(userId, selection, readAt) {
      const ids = await tx.markRead(userId, selection, readAt);
      if (ids.length > 0) await tx.appendUserEvent(userId, "notification.read", { ids, readAt });
      return ids;
    },

    async deleteInbox(userId, id) {
      const deleted = await tx.deleteInbox(userId, id);
      if (deleted) await tx.appendUserEvent(userId, "notification.deleted", { id });
      return deleted;
    },

    async insertWatch(row) {
      await tx.insertWatch(row);
      await tx.appendUserEvent(row.userId, "watch.changed", listedWatch(row, false));
    },

    async setWatchSubtree(id, subtree) {
      await tx.setWatchSubtree(id, subtree);
      const row = await tx.getWatch(id);
      if (row !== null) await tx.appendUserEvent(row.userId, "watch.changed", listedWatch(row, false));
    },

    async deleteWatch(id) {
      const row = await tx.getWatch(id);
      const deleted = await tx.deleteWatch(id);
      if (deleted && row !== null) await tx.appendUserEvent(row.userId, "watch.deleted", { id: row.id, workspaceId: row.workspaceId });
      return deleted;
    },
  };
}
