// WS-05 engagement: the rows the unit keeps and its repository port (specs/19 "## WS-05").
// Wire shapes follow the ChloroFilOS contract (`@chlorofil-os/core` dist/contract/openapi.d.ts,
// schemas ActivityEntry, Notification, NotificationCreate, ScheduledNotification, Watch, Channel,
// NotificationPreferences, PushSubscription); the tables are those of migration 0050.
import type { Actor, Db } from "../../platform/db/index.js";

export type NotificationLevel = "info" | "success" | "warning" | "error";

/** Contract NotificationAction. */
export interface NotificationAction {
  label: string;
  tool: string;
  args?: Record<string, unknown>;
}

/** Contract NotificationRecipients. */
export interface Recipients {
  principals?: string[];
  workspace?: true;
}

/** What a notification says, the same for every recipient. */
export interface NotificationBody {
  kind: string;
  level: NotificationLevel;
  text: string;
  cardId?: string;
  action?: NotificationAction;
}

/**
 * A notification posted and not yet fanned out (`workspace.scheduled_notifications`). Every
 * notification passes through this row and the AP-08 job that delivers it, also one to deliver
 * at once: the fan-out writes other users' inboxes and reads their channels, which the worker
 * does as `system` (behaviour 1).
 */
export interface PendingNotification {
  id: string;
  workspaceId: string;
  /** Contract ScheduleKey; null for an unkeyed one. */
  key: string | null;
  /** ISO 8601 UTC instant it is delivered at. */
  deliverAt: string;
  /** True when it was posted for later (listed by listScheduledNotifications, cancellable). */
  isScheduled: boolean;
  body: NotificationBody;
  recipients: Recipients;
  /** The sending user; null for the server's own kinds (notify, watches). */
  createdBy: string | null;
  createdAt: string;
}

/** One notification in one user's inbox (`workspace.notifications`). */
export interface InboxNotification {
  id: string;
  recipientUserId: string;
  workspaceId: string;
  kind: string;
  level: NotificationLevel;
  text: string;
  cardId: string | null;
  action: NotificationAction | null;
  /** Who sent it; null for the server's own kinds. */
  actorUserId: string | null;
  createdAt: string;
  readAt: string | null;
}

export type ActivityOperation = "create" | "update" | "move" | "delete" | "replace";
export type ActorKindOfActivity = "user" | "assistant" | "external" | "app" | "system";

/** One applied write batch (`workspace.activity`), contract ActivityEntry. */
export interface ActivityRow {
  id: string;
  workspaceId: string;
  at: string;
  actorUserId: string | null;
  actorKind: ActorKindOfActivity;
  operation: ActivityOperation;
  tool: string | null;
  auditId: string | null;
  cardIds: string[];
  summary: string;
  /**
   * The workspace change sequence the entry's writes reached (migration 0057): the workspace
   * stream sends the entry once its checkpoint reaches it. Null when the recorder gave none.
   */
  sequence: string | null;
}

/** One card watch (`workspace.watches`), contract Watch. */
export interface WatchRow {
  id: string;
  userId: string;
  workspaceId: string;
  cardId: string;
  subtree: boolean;
  createdAt: string;
}

export type ChannelTarget = "user" | "workspace";

/** A channel created from a connector (`workspace.connectors`), contract Channel. */
export interface ChannelRow {
  id: string;
  kind: string;
  title: string;
  target: ChannelTarget;
  /** The user who created it; for a user channel, its owner. */
  ownerUserId: string;
  /** Set for a workspace channel only. */
  workspaceId: string | null;
  /** The connector config without its secret fields. */
  config: Record<string, unknown>;
  /** The secret fields as JSON, envelope-encrypted by AP-06; null when the connector has none. */
  secretsEncrypted: Uint8Array | null;
  enabled: boolean;
  status: "active" | "pending" | "error";
  createdAt: string;
}

/** Contract NotificationPreferences. */
export interface Preferences {
  matrix: Record<string, Record<string, "on" | "off">>;
  digest: "instant" | "hourly" | "daily";
  quietHours?: { start: string; end: string; tz: string };
}

/** One browser's Web Push subscription (`workspace.push_subscriptions`). */
export interface PushSubscriptionRow {
  id: string;
  userId: string;
  endpoint: string;
  /** keys.p256dh: the browser's public key. */
  p256dhKey: string;
  /** keys.auth, envelope-encrypted by AP-06 (a secret the server reads to encrypt a push). */
  authEncrypted: Uint8Array;
  /** expirationTime as an ISO 8601 UTC instant, or null. */
  expiresAt: string | null;
}

export type DeliveryStatus = "pending" | "retrying" | "sent" | "failed" | "skipped";

/**
 * One delivery through one channel (`workspace.delivery_log`): what is sent, and the outcome of
 * its attempts, rewritten on every attempt (behaviour 2). The AP-08 job carries only its id.
 */
export interface DeliveryRow {
  id: string;
  /** The channel delivered through; null for a Web Push delivery. */
  channelId: string | null;
  /** The browser subscription a Web Push delivery goes to; null for a channel delivery. */
  pushSubscriptionId: string | null;
  /** The inbox notification it mirrors; null for a workspace channel or a channel test. */
  notificationId: string | null;
  workspaceId: string | null;
  kind: string;
  level: NotificationLevel;
  text: string;
  cardId: string | null;
  isTest: boolean;
  status: DeliveryStatus;
  attemptCount: number;
  lastAttemptAt: string | null;
  /** NotifyError kind (AP-13) or `unexpected` of the last failed attempt. */
  errorKind: string | null;
  /**
   * The digest it waits in (contract NotificationPreferences.digest) and when that digest is sent:
   * every row of one channel due by then goes out as one delivery. Null for an instant delivery.
   */
  digest: "hourly" | "daily" | null;
  digestAt: string | null;
  createdAt: string;
}

/** The CloudEvents types of the user stream (asyncapi channel userStream), `user.reset` aside. */
export type UserEventType = "notification.created" | "notification.read" | "notification.deleted" | "watch.changed" | "watch.deleted";

/** One event of a user's feed (workspace.user_events). */
export interface UserEventRow {
  /** The stream position: a decimal string. */
  id: string;
  userId: string;
  type: UserEventType;
  data: Record<string, unknown>;
  /** ISO 8601 UTC. */
  at: string;
}

export interface ActivityQuery {
  /** Only entries older than this id (the cursor). */
  before?: string;
  limit: number;
  cardId?: string;
  actorUserId?: string;
  since?: string;
}

export interface InboxQuery {
  workspaceId?: string;
  unreadOnly: boolean;
  before?: string;
  limit: number;
}

export interface WatchQuery {
  workspaceId?: string;
  before?: string;
  limit: number;
}

/** The unit's tables inside one transaction. Lists answer at most `limit` + 1 rows. */
export interface EngagementTx {
  /** The AP-02 transaction (for AP-08 enqueue in the same commit); null in memory. */
  readonly db: Db | null;

  appendActivity(row: ActivityRow): Promise<void>;
  /** Newest first (by id). */
  listActivity(workspaceId: string, query: ActivityQuery): Promise<ActivityRow[]>;
  /**
   * The entries whose change sequence is after `after` and at most `upTo` (two checkpoints of
   * the workspace stream), oldest first (sequence, then id).
   */
  activityBetween(workspaceId: string, after: string, upTo: string): Promise<ActivityRow[]>;

  insertPending(row: PendingNotification): Promise<void>;
  /** Removes and returns the pending notification under `key` (about `cardId` when given). */
  removePendingByKey(workspaceId: string, key: string, cardId?: string): Promise<PendingNotification | null>;
  /** The pending notification under `key` (about `cardId` when given), left in place. */
  findPendingByKey(workspaceId: string, key: string, cardId?: string): Promise<PendingNotification | null>;
  /** Removes and returns a pending notification by id (the delivery job). */
  takePending(id: string): Promise<PendingNotification | null>;
  /** Scheduled ones only (isScheduled), soonest first, then by id. */
  listScheduled(workspaceId: string, offset: number, limit: number): Promise<PendingNotification[]>;

  insertInbox(row: InboxNotification): Promise<void>;
  /** Inserts the row unless one with its id is there already; whether it did (AP-13's in-app channel). */
  insertInboxOnce(row: InboxNotification): Promise<boolean>;
  /** Newest first (by id). */
  listInbox(userId: string, query: InboxQuery): Promise<InboxNotification[]>;
  countUnread(userId: string, workspaceId?: string): Promise<number>;
  /** Marks the caller's unread notifications read; the ids that changed. */
  markRead(userId: string, selection: { ids: string[] } | { before: string }, readAt: string): Promise<string[]>;
  deleteInbox(userId: string, id: string): Promise<boolean>;

  findWatch(userId: string, workspaceId: string, cardId: string): Promise<WatchRow | null>;
  getWatch(id: string): Promise<WatchRow | null>;
  insertWatch(row: WatchRow): Promise<void>;
  setWatchSubtree(id: string, subtree: boolean): Promise<void>;
  deleteWatch(id: string): Promise<boolean>;
  /** Newest first (by id). */
  listWatches(userId: string, query: WatchQuery): Promise<WatchRow[]>;
  /** Every watch on cards of a workspace. */
  watchesIn(workspaceId: string): Promise<WatchRow[]>;

  insertChannel(row: ChannelRow): Promise<void>;
  getChannel(id: string): Promise<ChannelRow | null>;
  /** The user channels of a user, or the channels of a workspace, oldest first. */
  listChannels(scope: { userId: string } | { workspaceId: string }): Promise<ChannelRow[]>;
  updateChannel(row: ChannelRow): Promise<void>;
  deleteChannel(id: string): Promise<boolean>;

  getPreferences(userId: string): Promise<Preferences | null>;
  putPreferences(userId: string, preferences: Preferences): Promise<void>;

  /** The browser subscriptions of a user, oldest first. */
  listPushSubscriptions(userId: string): Promise<PushSubscriptionRow[]>;
  getPushSubscription(id: string): Promise<PushSubscriptionRow | null>;
  /** Removes a subscription the push service no longer knows (404 / 410). */
  deletePushSubscriptionById(id: string): Promise<void>;
  /** Inserts or replaces the subscription of (user, endpoint); the id it has. */
  upsertPushSubscription(row: PushSubscriptionRow): Promise<string>;
  deletePushSubscription(userId: string, endpoint: string): Promise<void>;

  insertDelivery(row: DeliveryRow): Promise<void>;
  getDelivery(id: string): Promise<DeliveryRow | null>;
  /** Writes the outcome of an attempt. */
  updateDelivery(row: DeliveryRow): Promise<void>;
  /**
   * The digest rows of a channel not yet sent (pending or retrying) whose digest is due by
   * `upTo`, oldest first (created_at, then id).
   */
  digestRows(channelId: string, upTo: string): Promise<DeliveryRow[]>;

  /**
   * The user stream (migration 0055): takes the feed locks of `userIds` not yet held by this
   * transaction, ascending (userevents.ts). A transaction that writes several users' events asks
   * for all of them before its first event; one that sorts before a lock already held is refused.
   */
  lockUserFeeds(userIds: readonly string[]): Promise<void>;
  /** Appends one event to `userId`'s feed, in this transaction, under its feed lock. */
  appendUserEvent(userId: string, type: UserEventType, data: Record<string, unknown>): Promise<void>;
  /** The user's events after position `after`, oldest first, at most `limit`. */
  userEventsAfter(userId: string, after: string, limit: number): Promise<UserEventRow[]>;
  /** Whether the feed replays from `position`: "0", or an event of the user still kept. */
  userEventKept(userId: string, position: string): Promise<boolean>;
  /** The position of the user's newest event; "0" without one. */
  userEventHead(userId: string): Promise<string>;

  /**
   * IAM-10: removes what is the user's own, in the caller's transaction (the user's own actor on `DELETE /me`): the
   * push subscriptions and user channels (their delivery-log rows go with them), the watches and the inbox, and puts
   * the preferences back to the defaults (calc_app holds no DELETE on them, migration 0050).
   */
  removeUserData(userId: string): Promise<void>;
}

/** The unit's port to PostgreSQL. */
export interface EngagementRepository {
  /** The same repository acting as `actor` (AP-02; the caller's actor from the session). */
  as(actor: Actor): EngagementRepository;
  /**
   * Runs `fn` inside `trx` (the caller's transaction: what it writes commits with the caller's
   * work) or, with null, in a transaction of its own.
   */
  run<T>(trx: Db | null, fn: (tx: EngagementTx) => Promise<T>): Promise<T>;
}

/** Contract Person. */
export interface Person {
  id: string;
  name: string;
  avatarUrl?: string;
}

/**
 * Port: the people of a workspace, the `user` principals with access to it (contract listPeople;
 * behaviour 4, from IAM-01). AP-00 fills it (people.ts `workspaceAudience` reads the WS-07
 * membership columns and IAM-01). `trx` is the transaction the question is asked in. An archived
 * workspace has no people.
 */
export interface Audience {
  people(trx: Db | null, workspaceId: string): Promise<Person[]>;
  /**
   * Whether the workspace is archived (WS-07, migration 0051: its owner deleted their account). No user reaches it,
   * so nothing posted in it before is delivered any more, though the delivery jobs run as `system`, which sees it.
   */
  archived(trx: Db | null, workspaceId: string): Promise<boolean>;
}

/** The subset of `fetch` the webhook transport uses (injected for tests). */
export type FetchLike = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string | Uint8Array; signal?: AbortSignal; redirect?: "manual" },
) => Promise<{ ok: boolean; status: number }>;
