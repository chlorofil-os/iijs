// WS-05 engagement: the PostgreSQL EngagementRepository over the tables of migration 0050, through
// AP-02 only (specs/16 "## AP-02"; specs/14 §2 rule 6). Statements are plain SQL with bound
// parameters (kysely `sql`), every table schema-qualified. Who may read or write which row is RLS
// (0050): the inbox, preferences and push subscriptions are the actor's own, the fan-out job runs
// as `system`.
//
// Ids are UUID v7 minted by the unit (doc 05 §0); "newest first" is `order by <id> desc`, which is
// creation order to the millisecond. Instants are returned as the contract's Timestamp (ISO 8601
// UTC with microseconds, as the WS-01 repository writes them).
import { sql } from "kysely";
import type { RawBuilder } from "kysely";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";
import type {
  ActivityRow,
  ChannelRow,
  DeliveryRow,
  EngagementRepository,
  EngagementTx,
  InboxNotification,
  NotificationAction,
  NotificationLevel,
  PendingNotification,
  Preferences,
  PushSubscriptionRow,
  Recipients,
  UserEventRow,
  UserEventType,
  WatchRow,
} from "./types.js";
import { feedLocksToTake, withUserEvents } from "./userevents.js";

/** The actor of a repository built without one: `system`, the fan-out and delivery jobs. */
const SYSTEM: Actor = { kind: "system" };

const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const iso = (column: string): RawBuilder<string> => sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', ${ISO_UTC})`;
const jsonb = (value: unknown): RawBuilder<unknown> => sql`${value === null || value === undefined ? null : JSON.stringify(value)}::jsonb`;
const textArray = (values: readonly string[]): RawBuilder<unknown> => sql`${[...values]}::text[]`;
const bytes = (value: Uint8Array | null): Buffer | null => (value === null ? null : Buffer.from(value));

async function rows<T>(trx: Db, query: RawBuilder<T>): Promise<T[]> {
  return (await query.execute(trx)).rows;
}

async function first<T>(trx: Db, query: RawBuilder<T>): Promise<T | null> {
  return (await query.execute(trx)).rows[0] ?? null;
}

async function affected(trx: Db, query: RawBuilder<unknown>): Promise<number> {
  return Number((await query.execute(trx)).numAffectedRows ?? 0n);
}

// ---------------------------------------------------------------- row mapping

interface ActivitySelect {
  activity_id: string;
  workspace_id: string;
  at: string;
  actor_user_id: string | null;
  actor_kind: ActivityRow["actorKind"];
  operation: ActivityRow["operation"];
  tool_name: string | null;
  audit_entry_id: string | null;
  card_ids: string[];
  summary: string;
  change_sequence: string | null;
}

const activitySelect = sql`activity_id, workspace_id, ${iso("occurred_at")} as at, actor_user_id, actor_kind, operation, tool_name,
  audit_entry_id, card_ids, summary, change_sequence::text as change_sequence`;

const activityOf = (r: ActivitySelect): ActivityRow => ({
  id: r.activity_id,
  workspaceId: r.workspace_id,
  at: r.at,
  actorUserId: r.actor_user_id,
  actorKind: r.actor_kind,
  operation: r.operation,
  tool: r.tool_name,
  auditId: r.audit_entry_id,
  cardIds: r.card_ids,
  summary: r.summary,
  sequence: r.change_sequence,
});

interface PendingSelect {
  scheduled_notification_id: string;
  workspace_id: string;
  schedule_key: string | null;
  deliver_at: string;
  is_scheduled: boolean;
  notification_kind: string;
  level: NotificationLevel;
  notification_text: string;
  card_id: string | null;
  action: NotificationAction | null;
  recipients: Recipients;
  created_by_user_id: string | null;
  created_at: string;
}

const pendingColumns = sql`scheduled_notification_id, workspace_id, schedule_key, ${iso("deliver_at")} as deliver_at, is_scheduled,
  notification_kind, level, notification_text, card_id, action, recipients, created_by_user_id, ${iso("created_at")} as created_at`;

const pendingOf = (r: PendingSelect): PendingNotification => ({
  id: r.scheduled_notification_id,
  workspaceId: r.workspace_id,
  key: r.schedule_key,
  deliverAt: r.deliver_at,
  isScheduled: r.is_scheduled,
  body: {
    kind: r.notification_kind,
    level: r.level,
    text: r.notification_text,
    ...(r.card_id === null ? {} : { cardId: r.card_id }),
    ...(r.action === null ? {} : { action: r.action }),
  },
  recipients: r.recipients,
  createdBy: r.created_by_user_id,
  createdAt: r.created_at,
});

interface InboxSelect {
  notification_id: string;
  recipient_user_id: string;
  workspace_id: string;
  notification_kind: string;
  level: NotificationLevel;
  notification_text: string;
  card_id: string | null;
  action: NotificationAction | null;
  actor_user_id: string | null;
  created_at: string;
  read_at: string | null;
}

const inboxColumns = sql`notification_id, recipient_user_id, workspace_id, notification_kind, level, notification_text, card_id, action,
  actor_user_id, ${iso("created_at")} as created_at, case when read_at is null then null else ${iso("read_at")} end as read_at`;

const inboxOf = (r: InboxSelect): InboxNotification => ({
  id: r.notification_id,
  recipientUserId: r.recipient_user_id,
  workspaceId: r.workspace_id,
  kind: r.notification_kind,
  level: r.level,
  text: r.notification_text,
  cardId: r.card_id,
  action: r.action,
  actorUserId: r.actor_user_id,
  createdAt: r.created_at,
  readAt: r.read_at,
});

interface WatchSelect {
  watch_id: string;
  user_id: string;
  workspace_id: string;
  card_id: string;
  is_subtree: boolean;
  created_at: string;
}

const watchColumns = sql`watch_id, user_id, workspace_id, card_id, is_subtree, ${iso("created_at")} as created_at`;

const watchOf = (r: WatchSelect): WatchRow => ({
  id: r.watch_id,
  userId: r.user_id,
  workspaceId: r.workspace_id,
  cardId: r.card_id,
  subtree: r.is_subtree,
  createdAt: r.created_at,
});

interface ChannelSelect {
  connector_id: string;
  connector_kind: string;
  title: string;
  target: ChannelRow["target"];
  owner_user_id: string;
  workspace_id: string | null;
  config: Record<string, unknown>;
  secret_config_encrypted: Buffer | null;
  is_enabled: boolean;
  status: ChannelRow["status"];
  created_at: string;
}

const channelColumns = sql`connector_id, connector_kind, title, target, owner_user_id, workspace_id, config, secret_config_encrypted,
  is_enabled, status, ${iso("created_at")} as created_at`;

const channelOf = (r: ChannelSelect): ChannelRow => ({
  id: r.connector_id,
  kind: r.connector_kind,
  title: r.title,
  target: r.target,
  ownerUserId: r.owner_user_id,
  workspaceId: r.workspace_id,
  config: r.config,
  secretsEncrypted: r.secret_config_encrypted === null ? null : new Uint8Array(r.secret_config_encrypted),
  enabled: r.is_enabled,
  status: r.status,
  createdAt: r.created_at,
});

interface DeliverySelect {
  delivery_id: string;
  connector_id: string | null;
  push_subscription_id: string | null;
  notification_id: string | null;
  workspace_id: string | null;
  notification_kind: string;
  level: NotificationLevel;
  notification_text: string;
  card_id: string | null;
  is_test: boolean;
  status: DeliveryRow["status"];
  attempt_count: number;
  last_attempt_at: string | null;
  error_kind: string | null;
  digest: DeliveryRow["digest"];
  digest_at: string | null;
  created_at: string;
}

const deliveryColumns = sql`delivery_id, connector_id, push_subscription_id, notification_id, workspace_id, notification_kind, level,
  notification_text, card_id, is_test, status, attempt_count,
  case when last_attempt_at is null then null else ${iso("last_attempt_at")} end as last_attempt_at, error_kind, digest,
  case when digest_at is null then null else ${iso("digest_at")} end as digest_at, ${iso("created_at")} as created_at`;

const deliveryOf = (r: DeliverySelect): DeliveryRow => ({
  id: r.delivery_id,
  channelId: r.connector_id,
  pushSubscriptionId: r.push_subscription_id,
  notificationId: r.notification_id,
  workspaceId: r.workspace_id,
  kind: r.notification_kind,
  level: r.level,
  text: r.notification_text,
  cardId: r.card_id,
  isTest: r.is_test,
  status: r.status,
  attemptCount: r.attempt_count,
  lastAttemptAt: r.last_attempt_at,
  errorKind: r.error_kind,
  digest: r.digest,
  digestAt: r.digest_at,
  createdAt: r.created_at,
});

interface PushSelect {
  push_subscription_id: string;
  user_id: string;
  endpoint: string;
  p256dh_key: string;
  auth_key_encrypted: Buffer;
  expires_at: string | null;
}

const pushColumns = sql`push_subscription_id, user_id, endpoint, p256dh_key, auth_key_encrypted,
  case when expires_at is null then null else ${iso("expires_at")} end as expires_at`;

const pushOf = (r: PushSelect): PushSubscriptionRow => ({
  id: r.push_subscription_id,
  userId: r.user_id,
  endpoint: r.endpoint,
  p256dhKey: r.p256dh_key,
  authEncrypted: new Uint8Array(r.auth_key_encrypted),
  expiresAt: r.expires_at,
});

// ---------------------------------------------------------------- the transaction

/** The user feed locks each open transaction holds (they end with it). */
const feedLocksHeld = new WeakMap<Db, Set<string>>();

/** Takes the feed locks of `userIds` this transaction does not hold yet, ascending (userevents.ts). */
async function lockUserFeeds(trx: Db, userIds: readonly string[]): Promise<void> {
  let held = feedLocksHeld.get(trx);
  if (held === undefined) {
    held = new Set();
    feedLocksHeld.set(trx, held);
  }
  for (const id of feedLocksToTake(held, userIds)) {
    // The user's events commit in id order: the lock waits for an earlier writer of this user's feed.
    await sql`select pg_advisory_xact_lock(hashtextextended(${`workspace.user_events:${id}`}, 0))`.execute(trx);
    held.add(id);
  }
}

function engagementTx(trx: Db): EngagementTx {
  return {
    db: trx,

    async appendActivity(row) {
      await sql`insert into workspace.activity
          (activity_id, workspace_id, occurred_at, actor_user_id, actor_kind, operation, tool_name, audit_entry_id, card_ids, summary,
           change_sequence)
        values (${row.id}, ${row.workspaceId}, ${row.at}::timestamptz, ${row.actorUserId}, ${row.actorKind}, ${row.operation},
          ${row.tool}, ${row.auditId}, ${textArray(row.cardIds)}, ${row.summary}, ${row.sequence}::bigint)`.execute(trx);
    },

    async activityBetween(workspaceId, after, upTo) {
      const result = await rows(
        trx,
        sql<ActivitySelect>`select ${activitySelect} from workspace.activity
          where workspace_id = ${workspaceId}
            and change_sequence > ${after}::bigint and change_sequence <= ${upTo}::bigint
          order by change_sequence, activity_id`,
      );
      return result.map(activityOf);
    },

    async listActivity(workspaceId, query) {
      const result = await rows(
        trx,
        sql<ActivitySelect>`select ${activitySelect} from workspace.activity
          where workspace_id = ${workspaceId}
            and (${query.before ?? null}::uuid is null or activity_id < ${query.before ?? null}::uuid)
            and (${query.cardId ?? null}::text is null or ${query.cardId ?? null}::text = any (card_ids))
            and (${query.actorUserId ?? null}::text is null or actor_user_id::text = ${query.actorUserId ?? null}::text)
            and (${query.since ?? null}::timestamptz is null or occurred_at >= ${query.since ?? null}::timestamptz)
          order by activity_id desc
          limit ${query.limit + 1}`,
      );
      return result.map(activityOf);
    },

    async insertPending(row) {
      await sql`insert into workspace.scheduled_notifications
          (scheduled_notification_id, workspace_id, schedule_key, deliver_at, is_scheduled, notification_kind, level, notification_text,
           card_id, action, recipients, created_by_user_id, created_at)
        values (${row.id}, ${row.workspaceId}, ${row.key}, ${row.deliverAt}::timestamptz, ${row.isScheduled}, ${row.body.kind},
          ${row.body.level}, ${row.body.text}, ${row.body.cardId ?? null}, ${jsonb(row.body.action ?? null)}, ${jsonb(row.recipients)},
          ${row.createdBy}, ${row.createdAt}::timestamptz)`.execute(trx);
    },

    async removePendingByKey(workspaceId, key, cardId) {
      const row = await first(
        trx,
        sql<PendingSelect>`delete from workspace.scheduled_notifications
          where workspace_id = ${workspaceId} and schedule_key = ${key}
            and (${cardId ?? null}::text is null or card_id = ${cardId ?? null}::text)
          returning ${pendingColumns}`,
      );
      return row === null ? null : pendingOf(row);
    },

    async findPendingByKey(workspaceId, key, cardId) {
      const row = await first(
        trx,
        sql<PendingSelect>`select ${pendingColumns} from workspace.scheduled_notifications
          where workspace_id = ${workspaceId} and schedule_key = ${key}
            and (${cardId ?? null}::text is null or card_id = ${cardId ?? null}::text)`,
      );
      return row === null ? null : pendingOf(row);
    },

    async takePending(id) {
      const row = await first(
        trx,
        sql<PendingSelect>`delete from workspace.scheduled_notifications where scheduled_notification_id = ${id} returning ${pendingColumns}`,
      );
      return row === null ? null : pendingOf(row);
    },

    async listScheduled(workspaceId, offset, limit) {
      const result = await rows(
        trx,
        sql<PendingSelect>`select ${pendingColumns} from workspace.scheduled_notifications
          where workspace_id = ${workspaceId} and is_scheduled
          order by deliver_at, scheduled_notification_id
          offset ${offset} limit ${limit + 1}`,
      );
      return result.map(pendingOf);
    },

    async insertInbox(row) {
      await sql`insert into workspace.notifications
          (notification_id, recipient_user_id, workspace_id, notification_kind, level, notification_text, card_id, action, actor_user_id,
           created_at, read_at)
        values (${row.id}, ${row.recipientUserId}, ${row.workspaceId}, ${row.kind}, ${row.level}, ${row.text}, ${row.cardId},
          ${jsonb(row.action)}, ${row.actorUserId}, ${row.createdAt}::timestamptz, ${row.readAt}::timestamptz)`.execute(trx);
    },

    async insertInboxOnce(row) {
      return (
        (await affected(
          trx,
          sql`insert into workspace.notifications
              (notification_id, recipient_user_id, workspace_id, notification_kind, level, notification_text, card_id, action, actor_user_id,
               created_at, read_at)
            values (${row.id}, ${row.recipientUserId}, ${row.workspaceId}, ${row.kind}, ${row.level}, ${row.text}, ${row.cardId},
              ${jsonb(row.action)}, ${row.actorUserId}, ${row.createdAt}::timestamptz, ${row.readAt}::timestamptz)
            on conflict on constraint pk_notifications do nothing`,
        )) > 0
      );
    },

    async listInbox(userId, query) {
      const result = await rows(
        trx,
        sql<InboxSelect>`select ${inboxColumns} from workspace.notifications
          where recipient_user_id = ${userId}
            and (${query.workspaceId ?? null}::uuid is null or workspace_id = ${query.workspaceId ?? null}::uuid)
            and (not ${query.unreadOnly} or read_at is null)
            and (${query.before ?? null}::uuid is null or notification_id < ${query.before ?? null}::uuid)
          order by notification_id desc
          limit ${query.limit + 1}`,
      );
      return result.map(inboxOf);
    },

    async countUnread(userId, workspaceId) {
      const row = await first(
        trx,
        sql<{ unread: string }>`select count(*) as unread from workspace.notifications
          where recipient_user_id = ${userId} and read_at is null
            and (${workspaceId ?? null}::uuid is null or workspace_id = ${workspaceId ?? null}::uuid)`,
      );
      return Number(row?.unread ?? 0);
    },

    async markRead(userId, selection, readAt) {
      const result =
        "ids" in selection
          ? await rows(
              trx,
              sql<{ notification_id: string }>`update workspace.notifications set read_at = ${readAt}::timestamptz
                where recipient_user_id = ${userId} and read_at is null and notification_id::text = any (${[...selection.ids]}::text[])
                returning notification_id`,
            )
          : await rows(
              trx,
              sql<{ notification_id: string }>`update workspace.notifications set read_at = ${readAt}::timestamptz
                where recipient_user_id = ${userId} and read_at is null and created_at <= ${selection.before}::timestamptz
                returning notification_id`,
            );
      return result.map((r) => r.notification_id);
    },

    async deleteInbox(userId, id) {
      return (
        (await affected(
          trx,
          sql`delete from workspace.notifications where recipient_user_id = ${userId} and notification_id::text = ${id}`,
        )) > 0
      );
    },

    async findWatch(userId, workspaceId, cardId) {
      const row = await first(
        trx,
        sql<WatchSelect>`select ${watchColumns} from workspace.watches
          where user_id = ${userId} and workspace_id = ${workspaceId} and card_id = ${cardId}`,
      );
      return row === null ? null : watchOf(row);
    },

    async getWatch(id) {
      const row = await first(trx, sql<WatchSelect>`select ${watchColumns} from workspace.watches where watch_id::text = ${id}`);
      return row === null ? null : watchOf(row);
    },

    async insertWatch(row) {
      // A concurrent post of the same watch keeps the first (contract: idempotent per workspace and card).
      await sql`insert into workspace.watches (watch_id, user_id, workspace_id, card_id, is_subtree, created_at)
        values (${row.id}, ${row.userId}, ${row.workspaceId}, ${row.cardId}, ${row.subtree}, ${row.createdAt}::timestamptz)
        on conflict on constraint uq_watches_user_id_workspace_id_card_id do update set is_subtree = excluded.is_subtree`.execute(trx);
    },

    async setWatchSubtree(id, subtree) {
      await sql`update workspace.watches set is_subtree = ${subtree} where watch_id = ${id}`.execute(trx);
    },

    async deleteWatch(id) {
      return (await affected(trx, sql`delete from workspace.watches where watch_id::text = ${id}`)) > 0;
    },

    async listWatches(userId, query) {
      const result = await rows(
        trx,
        sql<WatchSelect>`select ${watchColumns} from workspace.watches
          where user_id = ${userId}
            and (${query.workspaceId ?? null}::uuid is null or workspace_id = ${query.workspaceId ?? null}::uuid)
            and (${query.before ?? null}::uuid is null or watch_id < ${query.before ?? null}::uuid)
          order by watch_id desc
          limit ${query.limit + 1}`,
      );
      return result.map(watchOf);
    },

    async watchesIn(workspaceId) {
      const result = await rows(trx, sql<WatchSelect>`select ${watchColumns} from workspace.watches where workspace_id = ${workspaceId}`);
      return result.map(watchOf);
    },

    async insertChannel(row) {
      await sql`insert into workspace.connectors
          (connector_id, connector_kind, title, target, owner_user_id, workspace_id, config, secret_config_encrypted, is_enabled, status,
           created_at)
        values (${row.id}, ${row.kind}, ${row.title}, ${row.target}, ${row.ownerUserId}, ${row.workspaceId}, ${jsonb(row.config)},
          ${bytes(row.secretsEncrypted)}, ${row.enabled}, ${row.status}, ${row.createdAt}::timestamptz)`.execute(trx);
    },

    async getChannel(id) {
      const row = await first(trx, sql<ChannelSelect>`select ${channelColumns} from workspace.connectors where connector_id::text = ${id}`);
      return row === null ? null : channelOf(row);
    },

    async listChannels(scope) {
      const result =
        "userId" in scope
          ? await rows(
              trx,
              sql<ChannelSelect>`select ${channelColumns} from workspace.connectors
                where target = 'user' and owner_user_id = ${scope.userId} order by connector_id`,
            )
          : await rows(
              trx,
              sql<ChannelSelect>`select ${channelColumns} from workspace.connectors
                where target = 'workspace' and workspace_id = ${scope.workspaceId} order by connector_id`,
            );
      return result.map(channelOf);
    },

    async updateChannel(row) {
      await sql`update workspace.connectors
        set title = ${row.title}, config = ${jsonb(row.config)}, secret_config_encrypted = ${bytes(row.secretsEncrypted)},
            is_enabled = ${row.enabled}, status = ${row.status}
        where connector_id = ${row.id}`.execute(trx);
    },

    async deleteChannel(id) {
      return (await affected(trx, sql`delete from workspace.connectors where connector_id::text = ${id}`)) > 0;
    },

    async getPreferences(userId) {
      const row = await first(
        trx,
        sql<{
          preference_matrix: Preferences["matrix"];
          digest: Preferences["digest"];
          quiet_hours_start: string | null;
          quiet_hours_end: string | null;
          quiet_hours_time_zone: string | null;
        }>`select preference_matrix, digest, quiet_hours_start, quiet_hours_end, quiet_hours_time_zone
          from workspace.notification_preferences where user_id = ${userId}`,
      );
      if (row === null) return null;
      const preferences: Preferences = { matrix: row.preference_matrix, digest: row.digest };
      if (row.quiet_hours_start !== null && row.quiet_hours_end !== null && row.quiet_hours_time_zone !== null) {
        preferences.quietHours = { start: row.quiet_hours_start, end: row.quiet_hours_end, tz: row.quiet_hours_time_zone };
      }
      return preferences;
    },

    async putPreferences(userId, preferences) {
      const q = preferences.quietHours;
      await sql`insert into workspace.notification_preferences
          (user_id, preference_matrix, digest, quiet_hours_start, quiet_hours_end, quiet_hours_time_zone, updated_at)
        values (${userId}, ${jsonb(preferences.matrix)}, ${preferences.digest}, ${q?.start ?? null}, ${q?.end ?? null}, ${q?.tz ?? null}, now())
        on conflict on constraint pk_notification_preferences do update
          set preference_matrix = excluded.preference_matrix, digest = excluded.digest, quiet_hours_start = excluded.quiet_hours_start,
              quiet_hours_end = excluded.quiet_hours_end, quiet_hours_time_zone = excluded.quiet_hours_time_zone, updated_at = now()`.execute(trx);
    },

    async listPushSubscriptions(userId) {
      const result = await rows(
        trx,
        sql<PushSelect>`select ${pushColumns} from workspace.push_subscriptions where user_id = ${userId} order by push_subscription_id`,
      );
      return result.map(pushOf);
    },

    async getPushSubscription(id) {
      const row = await first(trx, sql<PushSelect>`select ${pushColumns} from workspace.push_subscriptions where push_subscription_id::text = ${id}`);
      return row === null ? null : pushOf(row);
    },

    async deletePushSubscriptionById(id) {
      await sql`delete from workspace.push_subscriptions where push_subscription_id::text = ${id}`.execute(trx);
    },

    async upsertPushSubscription(row) {
      const result = await first(
        trx,
        sql<{ push_subscription_id: string }>`insert into workspace.push_subscriptions
            (push_subscription_id, user_id, endpoint, p256dh_key, auth_key_encrypted, expires_at)
          values (${row.id}, ${row.userId}, ${row.endpoint}, ${row.p256dhKey}, ${bytes(row.authEncrypted)}, ${row.expiresAt}::timestamptz)
          on conflict on constraint uq_push_subscriptions_user_id_endpoint do update
            set p256dh_key = excluded.p256dh_key, auth_key_encrypted = excluded.auth_key_encrypted, expires_at = excluded.expires_at
          returning push_subscription_id`,
      );
      return result?.push_subscription_id ?? row.id;
    },

    async deletePushSubscription(userId, endpoint) {
      await sql`delete from workspace.push_subscriptions where user_id = ${userId} and endpoint = ${endpoint}`.execute(trx);
    },

    async insertDelivery(row) {
      await sql`insert into workspace.delivery_log
          (delivery_id, connector_id, push_subscription_id, notification_id, workspace_id, notification_kind, level, notification_text, card_id,
           is_test, status, attempt_count, last_attempt_at, error_kind, digest, digest_at, created_at)
        values (${row.id}, ${row.channelId}, ${row.pushSubscriptionId}, ${row.notificationId}, ${row.workspaceId}, ${row.kind}, ${row.level},
          ${row.text}, ${row.cardId}, ${row.isTest}, ${row.status}, ${row.attemptCount}, ${row.lastAttemptAt}::timestamptz, ${row.errorKind},
          ${row.digest}, ${row.digestAt}::timestamptz, ${row.createdAt}::timestamptz)`.execute(trx);
    },

    async getDelivery(id) {
      const row = await first(trx, sql<DeliverySelect>`select ${deliveryColumns} from workspace.delivery_log where delivery_id::text = ${id}`);
      return row === null ? null : deliveryOf(row);
    },

    async updateDelivery(row) {
      await sql`update workspace.delivery_log
        set status = ${row.status}, attempt_count = ${row.attemptCount}, last_attempt_at = ${row.lastAttemptAt}::timestamptz,
            error_kind = ${row.errorKind}
        where delivery_id = ${row.id}`.execute(trx);
    },

    async digestRows(channelId, upTo) {
      const result = await rows(
        trx,
        sql<DeliverySelect>`select ${deliveryColumns} from workspace.delivery_log
          where connector_id = ${channelId} and digest_at is not null and digest_at <= ${upTo}::timestamptz
            and status in ('pending', 'retrying')
          order by created_at, delivery_id`,
      );
      return result.map(deliveryOf);
    },

    lockUserFeeds: (userIds) => lockUserFeeds(trx, userIds),

    async appendUserEvent(userId, type, data) {
      await lockUserFeeds(trx, [userId]);
      await sql`insert into workspace.user_events (user_id, event_type, event_data) values (${userId}, ${type}, ${jsonb(data)})`.execute(trx);
    },

    async userEventsAfter(userId, after, limit) {
      const result = await rows(
        trx,
        sql<{ id: string; user_id: string; event_type: string; event_data: Record<string, unknown>; at: string }>`
          select user_event_id::text as id, user_id, event_type, event_data, ${iso("occurred_at")} as at
            from workspace.user_events
           where user_id = ${userId} and user_event_id > ${after}::bigint
           order by user_event_id
           limit ${limit}`,
      );
      return result.map((row): UserEventRow => ({ id: row.id, userId: row.user_id, type: row.event_type as UserEventType, data: row.event_data, at: row.at }));
    },

    async userEventKept(userId, position) {
      if (position === "0") return true;
      const row = await first(trx, sql<{ kept: boolean }>`select exists (
          select 1 from workspace.user_events where user_id = ${userId} and user_event_id = ${position}::bigint) as kept`);
      return row?.kept === true;
    },

    async userEventHead(userId) {
      const row = await first(trx, sql<{ head: string }>`select coalesce(max(user_event_id), 0)::text as head from workspace.user_events where user_id = ${userId}`);
      return row?.head ?? "0";
    },

    async removeUserData(userId) {
      await sql`delete from workspace.user_events where user_id = ${userId}`.execute(trx);
      // Each statement is under the owner policies of 0050; the delivery-log rows of a subscription or a channel go
      // with it (on delete cascade).
      await sql`delete from workspace.push_subscriptions where user_id = ${userId}`.execute(trx);
      await sql`delete from workspace.connectors where target = 'user' and owner_user_id = ${userId}`.execute(trx);
      await sql`delete from workspace.watches where user_id = ${userId}`.execute(trx);
      await sql`delete from workspace.notifications where recipient_user_id = ${userId}`.execute(trx);
      await sql`update workspace.notification_preferences
        set preference_matrix = '{}'::jsonb, digest = 'instant', quiet_hours_start = null, quiet_hours_end = null, quiet_hours_time_zone = null,
            updated_at = now()
        where user_id = ${userId}`.execute(trx);
    },
  };
}

export function createEngagementRepository(db: Database, actor: Actor = SYSTEM): EngagementRepository {
  return {
    as: (next) => createEngagementRepository(db, next),
    run: (trx, fn) => (trx !== null ? fn(withUserEvents(engagementTx(trx))) : db.withTransaction(actor, (own) => fn(withUserEvents(engagementTx(own))))),
  };
}

/** How long the user stream keeps an event (migration 0055). (confirm, OQ-87) */
export const USER_EVENT_RETENTION_DAYS = 7;
const USER_EVENT_PURGE_BATCH = 1000;

/** AP-20: deletes the user stream events older than USER_EVENT_RETENTION_DAYS, as `system`, in batches. */
export function userEventsPurger(db: Database): Purger {
  return {
    name: "workspace.user-events",
    schedule: "23 * * * *",
    async run(_now, onBatch) {
      let purged = 0;
      for (;;) {
        const deleted = await db.withTransaction(SYSTEM, (trx) =>
          affected(
            trx,
            sql`delete from workspace.user_events where user_event_id in (
                select user_event_id from workspace.user_events
                 where occurred_at < now() - make_interval(days => ${USER_EVENT_RETENTION_DAYS})
                 order by user_event_id limit ${USER_EVENT_PURGE_BATCH})`,
          ),
        );
        purged += deleted;
        if (deleted > 0) onBatch?.(deleted);
        if (deleted < USER_EVENT_PURGE_BATCH) return { purged };
      }
    },
  };
}
