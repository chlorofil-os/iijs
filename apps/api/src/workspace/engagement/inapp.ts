// WS-05 engagement: the in-app channel of AP-13 (specs/19 "## WS-05" public interface: notifications of the domain
// modules "through AP-13's in-app channel"; doc 14 §6 port `InAppChannel`). AP-13 hands it every notification it
// queues, beside the email or SMS; AP-00 names the workspace the notification belongs to.
//
//  - Written straight into the recipient's inbox (contract listNotifications), in the AP-13 job's transaction, which
//    runs as `system` (the only actor that writes an inbox, migration 0050). No pending row, no second job, and no
//    delivery through the recipient's channels or Web Push: AP-13 sends the email or SMS itself. (confirm)
//  - Once per source: the notification id is a UUID v7 whose time is the instant the source was queued and whose
//    other bits are derived from the source key and the recipient, so the same source meets its own row and adds
//    nothing (AP-08 behaviour 4: the job id is the idempotency key of a handler with no business key).
//  - Nothing, and no error, when the recipient does not reach the workspace (none provisioned yet), when it is
//    archived (WS-07, migration 0051), or when the recipient turned the kind off for `inApp` (behaviour 6).
//  - The server's own kind: no sender (contract Notification.actor absent), no card, no action.
import { createHash } from "node:crypto";
import type { Db } from "../../platform/db/index.js";
import { DEFAULT_PREFERENCES, KIND, allowed } from "./notifications.js";
import type { Audience, EngagementRepository, NotificationLevel } from "./types.js";

/** The inbox holds 1 to 500 characters (ck_notifications_notification_text). */
const MAX_TEXT = 500;

export interface InAppInput {
  /** The workspace it belongs to (AP-00: the recipient's own). */
  workspaceId: string;
  userId: string;
  /** Contract NotificationKind. */
  kind: string;
  level: NotificationLevel;
  /** The text; cut to the inbox's 500 characters. Never a credential, an OTP or another person's data (behaviour 5). */
  text: string;
  /** Names what is delivered (AP-13: its job): one notification per source and recipient. */
  sourceKey: string;
  /** When the source was queued (ISO 8601): the notification's instant, the same every time the source is handed. */
  at: string;
}

/** What became of one hand-over. */
export type InAppOutcome = "delivered" | "duplicate" | "muted" | "no_access" | "archived";

export interface InAppDeps {
  repository: EngagementRepository;
  audience: Audience;
}

/** The in-app channel: `trx` is the caller's transaction (null: one of its own). */
export type InAppDelivery = (trx: Db | null, input: InAppInput) => Promise<InAppOutcome>;

/**
 * The id of the notification a source gives a recipient: the 48-bit millisecond time of `at` first (UUID v7 layout,
 * so the inbox stays in time order), then bits of SHA-256 over the source key and the recipient.
 */
export function inAppNotificationId(at: string, sourceKey: string, userId: string): string {
  const time = Date.parse(at);
  if (!Number.isFinite(time) || time < 0) throw new TypeError("in-app: at must be a date-time");
  const bytes = createHash("sha256").update(`calc-v2/notification/${sourceKey}\u0000${userId.toLowerCase()}`).digest().subarray(0, 16);
  bytes.writeUIntBE(time, 0, 6);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** At most `MAX_TEXT` characters (code points), the last one an ellipsis when cut. */
function cut(text: string): string {
  const chars = [...text.trim()];
  return chars.length <= MAX_TEXT ? chars.join("") : `${chars.slice(0, MAX_TEXT - 1).join("")}…`;
}

export function createInAppChannel({ repository, audience }: InAppDeps): InAppDelivery {
  return async (trx, input) => {
    // A hand-over that breaks these rules is a programming error of the caller, not a recipient's.
    if (!KIND.test(input.kind) || input.kind.length > 64) throw new TypeError("in-app: invalid kind");
    if (input.sourceKey === "") throw new TypeError("in-app: sourceKey must be set");
    const text = cut(input.text);
    if (text === "") throw new TypeError("in-app: text must be set");
    const id = inAppNotificationId(input.at, input.sourceKey, input.userId);
    const workspaceId = input.workspaceId.toLowerCase();
    const userId = input.userId.toLowerCase();

    return repository.run(trx, async (tx): Promise<InAppOutcome> => {
      if (await audience.archived(tx.db, workspaceId)) return "archived";
      if (!(await audience.people(tx.db, workspaceId)).some((person) => person.id.toLowerCase() === userId)) return "no_access";
      const preferences = (await tx.getPreferences(userId)) ?? DEFAULT_PREFERENCES;
      if (!allowed(preferences, input.kind, "inApp")) return "muted";
      const written = await tx.insertInboxOnce({
        id,
        recipientUserId: userId,
        workspaceId,
        kind: input.kind,
        level: input.level,
        text,
        cardId: null,
        action: null,
        actorUserId: null,
        createdAt: new Date(Date.parse(input.at)).toISOString(),
        readAt: null,
      });
      return written ? "delivered" : "duplicate";
    });
  };
}
