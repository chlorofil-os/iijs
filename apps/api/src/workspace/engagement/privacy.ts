// WS-05 engagement, the IAM-10 ports (doc 14 §6; specs/16 "## IAM-10"; doc 08 §4).
//
//  - `Anonymiser`: on `DELETE /me`, in the caller's transaction, what is the user's own goes: the inbox, the watches,
//    the user channels and the Web Push subscriptions (with their delivery-log rows), and the preferences are put back
//    to the defaults. Nothing of WS-05 is under statutory retention, so nothing is reported as kept. What belongs to a
//    workspace stays with it (its channels, activity and pending notifications, the notifications the user sent to
//    others): WS-07 archives the user's own workspaces, and nothing posted there is delivered any more.
//  - `DataExporter`: the user's own notifications, preferences, watches and user channels (without their secrets),
//    read as `system` and limited to the user by id. (confirm: the Web Push subscriptions, browser endpoints, are
//    left out of the export)
import type { Anonymiser, DataExporter } from "../../iam/privacy/index.js";
import type { EngagementRepository, EngagementTx, InboxNotification, WatchRow } from "./types.js";

/** The module name of both ports (the key of its part of the export). */
export const ENGAGEMENT_PRIVACY_NAME = "notifications";

/** Rows read per page of the export. */
const EXPORT_PAGE = 500;

async function everyNotification(tx: EngagementTx, userId: string): Promise<InboxNotification[]> {
  const all: InboxNotification[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await tx.listInbox(userId, { unreadOnly: false, limit: EXPORT_PAGE, ...(before === undefined ? {} : { before }) });
    all.push(...page.slice(0, EXPORT_PAGE));
    if (page.length <= EXPORT_PAGE) return all;
    before = page[EXPORT_PAGE - 1]?.id;
  }
}

async function everyWatch(tx: EngagementTx, userId: string): Promise<WatchRow[]> {
  const all: WatchRow[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await tx.listWatches(userId, { limit: EXPORT_PAGE, ...(before === undefined ? {} : { before }) });
    all.push(...page.slice(0, EXPORT_PAGE));
    if (page.length <= EXPORT_PAGE) return all;
    before = page[EXPORT_PAGE - 1]?.id;
  }
}

/** `repository` acts as the caller's transaction gives it (the user's own actor on `DELETE /me`). */
export function engagementAnonymiser(repository: EngagementRepository): Anonymiser {
  return {
    name: ENGAGEMENT_PRIVACY_NAME,
    anonymise: (trx, userId) =>
      repository.run(trx, async (tx) => {
        await tx.removeUserData(userId);
        return { retained: [] };
      }),
  };
}

/** `repository` acts as `system` (createEngagementRepository without an actor); every read names the user. */
export function engagementExporter(repository: EngagementRepository): DataExporter {
  return {
    name: ENGAGEMENT_PRIVACY_NAME,
    export: (userId) =>
      repository.run(null, async (tx) => ({
        notifications: (await everyNotification(tx, userId)).map((row) => ({
          id: row.id,
          workspace_id: row.workspaceId,
          kind: row.kind,
          level: row.level,
          text: row.text,
          card_id: row.cardId,
          action: row.action,
          created_at: row.createdAt,
          read_at: row.readAt,
        })),
        preferences: await tx.getPreferences(userId),
        watches: (await everyWatch(tx, userId)).map((row) => ({
          id: row.id,
          workspace_id: row.workspaceId,
          card_id: row.cardId,
          subtree: row.subtree,
          created_at: row.createdAt,
        })),
        channels: (await tx.listChannels({ userId })).map((row) => ({
          id: row.id,
          kind: row.kind,
          title: row.title,
          config: row.config,
          enabled: row.enabled,
          status: row.status,
          created_at: row.createdAt,
        })),
      })),
  };
}
