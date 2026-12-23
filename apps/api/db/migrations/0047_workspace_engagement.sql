-- 0047_workspace_engagement.sql
-- Workspace engagement, WS-05 (specs/19 "## WS-05", doc 13 §2 and §6): the activity feed, notifications
-- (pending and scheduled with deliverAt and key, and each user's inbox), card watches, the channels created
-- from notification connectors with their secrets encrypted, notification preferences, Web Push
-- subscriptions and the delivery log of every channel delivery.
--
-- Defaults taken:
--  * Every notification first becomes a row of workspace.scheduled_notifications and an AP-08 job
--    (behaviour 1); the job (system actor) fans it out into the inboxes and channel deliveries. One to
--    deliver at once has is_scheduled false and no key. schedule_key is unique per workspace: posting a key
--    again deletes the pending row and inserts a new one, so the earlier job finds nothing. (confirm: table
--    name; specs/19 lists workspace.notifications for both.)
--  * workspace.connectors holds the channels created from a connector (contract Channel): the connector
--    declarations themselves are code (WS-05 connectors.ts). Secret config fields are kept only in
--    secret_config_encrypted (AP-06 envelope, doc 05 section 0); config keeps the rest.
--  * workspace.delivery_log has one row per delivery through one channel, holding what is sent and the
--    outcome of the last attempt; every attempt rewrites it (attempt_count, last_attempt_at, status,
--    error_kind). The AP-08 job carries its id only, so no text sits in the pgboss tables. (confirm: one row
--    per delivery, not per attempt) A Web Push delivery is a row too, with push_subscription_id in place of
--    connector_id. A row of an hourly or daily digest carries digest and digest_at: the job of the first row
--    of a window sends every row of the channel due by then as one delivery.
--  * The Web Push auth secret of a subscription is a secret the server must read to encrypt a push, so it
--    is stored as auth_key_encrypted; the p256dh public key is plain.
--  * Card ids are text (root or a lower-case UUID), as in workspace.cards; user ids reference iam.users by
--    id only, never by foreign key (specs/19: workspace rows refer to other rows by id only). Rows of one
--    workspace go with the workspace (on delete cascade).
--  * recipients, action, config and preference_matrix are jsonb: contract documents stored as received
--    (the jsonb rule of doc 05 section 0 is for domain tables; these are client documents). (confirm)
--  * RLS: the inbox, preferences and push subscriptions are the actor's own (system for the worker that fans
--    out); activity, pending notifications and workspace channels follow the visibility of their workspace;
--    watches are written by their owner and read by anyone who sees the workspace (a writer's transaction
--    matches the watches of its writes); delivery log rows follow their channel. calc_readonly gets nothing.

-- ---------------------------------------------------------------- activity
create table workspace.activity (
  activity_id     uuid        not null,
  workspace_id    uuid        not null,
  occurred_at     timestamptz not null default now(),
  actor_user_id   uuid,
  actor_kind      text        not null,
  operation       text        not null,
  tool_name       text,
  audit_entry_id  text,
  card_ids        text[]      not null,
  summary         text        not null,
  constraint pk_activity primary key (activity_id),
  constraint fk_activity_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint ck_activity_actor_kind check (actor_kind in ('user', 'assistant', 'external', 'app', 'system')),
  constraint ck_activity_actor check ((actor_kind = 'system') = (actor_user_id is null)),
  constraint ck_activity_operation check (operation in ('create', 'update', 'move', 'delete', 'replace')),
  constraint ck_activity_card_ids check (cardinality(card_ids) <= 100),
  constraint ck_activity_summary check (btrim(summary) <> '')
);
create index ix_activity_workspace_id_activity_id on workspace.activity (workspace_id, activity_id desc);

-- ---------------------------------------------------------------- pending notifications
create table workspace.scheduled_notifications (
  scheduled_notification_id uuid        not null,
  workspace_id              uuid        not null,
  schedule_key              text,
  deliver_at                timestamptz not null,
  is_scheduled              boolean     not null,
  notification_kind         text        not null,
  level                     text        not null,
  notification_text         text        not null,
  card_id                   text,
  action                    jsonb,
  recipients                jsonb       not null,
  created_by_user_id        uuid,
  created_at                timestamptz not null default now(),
  constraint pk_scheduled_notifications primary key (scheduled_notification_id),
  constraint fk_scheduled_notifications_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint uq_scheduled_notifications_workspace_id_schedule_key unique (workspace_id, schedule_key),
  constraint ck_scheduled_notifications_schedule_key check (schedule_key is null or (is_scheduled and schedule_key ~ '^[A-Za-z0-9._:-]{1,128}$')),
  constraint ck_scheduled_notifications_level check (level in ('info', 'success', 'warning', 'error')),
  constraint ck_scheduled_notifications_notification_kind check (notification_kind ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$' and char_length(notification_kind) <= 64),
  constraint ck_scheduled_notifications_notification_text check (char_length(notification_text) between 1 and 500),
  constraint ck_scheduled_notifications_card_id check (card_id is null or card_id ~ '^(root|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'),
  constraint ck_scheduled_notifications_action check (action is null or jsonb_typeof(action) = 'object'),
  constraint ck_scheduled_notifications_recipients check (jsonb_typeof(recipients) = 'object')
);
create index ix_scheduled_notifications_workspace_id_deliver_at on workspace.scheduled_notifications (workspace_id, deliver_at, scheduled_notification_id)
  where is_scheduled;

-- ---------------------------------------------------------------- inbox
create table workspace.notifications (
  notification_id   uuid        not null,
  recipient_user_id uuid        not null,
  workspace_id      uuid        not null,
  notification_kind text        not null,
  level             text        not null,
  notification_text text        not null,
  card_id           text,
  action            jsonb,
  actor_user_id     uuid,
  created_at        timestamptz not null default now(),
  read_at           timestamptz,
  constraint pk_notifications primary key (notification_id),
  constraint fk_notifications_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint ck_notifications_level check (level in ('info', 'success', 'warning', 'error')),
  constraint ck_notifications_notification_text check (char_length(notification_text) between 1 and 500),
  constraint ck_notifications_card_id check (card_id is null or card_id ~ '^(root|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'),
  constraint ck_notifications_action check (action is null or jsonb_typeof(action) = 'object'),
  constraint ck_notifications_read_at check (read_at is null or read_at >= created_at)
);
create index ix_notifications_recipient_user_id_notification_id on workspace.notifications (recipient_user_id, notification_id desc);
create index ix_notifications_recipient_user_id_unread on workspace.notifications (recipient_user_id) where read_at is null;
create index ix_notifications_workspace_id on workspace.notifications (workspace_id);

-- ---------------------------------------------------------------- watches
create table workspace.watches (
  watch_id     uuid        not null,
  user_id      uuid        not null,
  workspace_id uuid        not null,
  card_id      text        not null,
  is_subtree   boolean     not null,
  created_at   timestamptz not null default now(),
  constraint pk_watches primary key (watch_id),
  constraint fk_watches_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint uq_watches_user_id_workspace_id_card_id unique (user_id, workspace_id, card_id),
  constraint ck_watches_card_id check (card_id ~ '^(root|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')
);
create index ix_watches_workspace_id on workspace.watches (workspace_id);
create index ix_watches_user_id_watch_id on workspace.watches (user_id, watch_id desc);

-- ---------------------------------------------------------------- channels from connectors
create table workspace.connectors (
  connector_id            uuid        not null,
  connector_kind          text        not null,
  title                   text        not null,
  target                  text        not null,
  owner_user_id           uuid        not null,
  workspace_id            uuid,
  config                  jsonb       not null,
  secret_config_encrypted bytea,
  is_enabled              boolean     not null default true,
  status                  text        not null default 'active',
  created_at              timestamptz not null default now(),
  constraint pk_connectors primary key (connector_id),
  constraint fk_connectors_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint ck_connectors_target check (target in ('user', 'workspace')),
  constraint ck_connectors_workspace_id check ((target = 'workspace') = (workspace_id is not null)),
  constraint ck_connectors_connector_kind check (connector_kind ~ '^[A-Za-z][A-Za-z0-9-]{0,39}$'),
  constraint ck_connectors_title check (btrim(title) <> '' and char_length(title) <= 100),
  constraint ck_connectors_config check (jsonb_typeof(config) = 'object'),
  constraint ck_connectors_status check (status in ('active', 'pending', 'error'))
);
create index ix_connectors_owner_user_id on workspace.connectors (owner_user_id) where target = 'user';
create index ix_connectors_workspace_id on workspace.connectors (workspace_id);

-- ---------------------------------------------------------------- preferences
create table workspace.notification_preferences (
  user_id               uuid        not null,
  preference_matrix     jsonb       not null,
  digest                text        not null,
  quiet_hours_start     text,
  quiet_hours_end       text,
  quiet_hours_time_zone text,
  updated_at            timestamptz not null default now(),
  constraint pk_notification_preferences primary key (user_id),
  constraint ck_notification_preferences_preference_matrix check (jsonb_typeof(preference_matrix) = 'object'),
  constraint ck_notification_preferences_digest check (digest in ('instant', 'hourly', 'daily')),
  constraint ck_notification_preferences_quiet_hours check (
    (quiet_hours_start is null and quiet_hours_end is null and quiet_hours_time_zone is null)
    or (quiet_hours_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and quiet_hours_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and char_length(quiet_hours_time_zone) between 1 and 64))
);

-- ---------------------------------------------------------------- Web Push subscriptions
create table workspace.push_subscriptions (
  push_subscription_id uuid        not null,
  user_id              uuid        not null,
  endpoint             text        not null,
  p256dh_key           text        not null,
  auth_key_encrypted   bytea       not null,
  expires_at           timestamptz,
  created_at           timestamptz not null default now(),
  constraint pk_push_subscriptions primary key (push_subscription_id),
  constraint uq_push_subscriptions_user_id_endpoint unique (user_id, endpoint),
  constraint ck_push_subscriptions_endpoint check (char_length(endpoint) between 1 and 2048),
  constraint ck_push_subscriptions_p256dh_key check (char_length(p256dh_key) between 1 and 256)
);

-- ---------------------------------------------------------------- delivery log
create table workspace.delivery_log (
  delivery_id          uuid        not null,
  connector_id         uuid,
  push_subscription_id uuid,
  notification_id   uuid,
  workspace_id      uuid,
  notification_kind text        not null,
  level             text        not null,
  notification_text text        not null,
  card_id           text,
  is_test           boolean     not null,
  status            text        not null,
  attempt_count     integer     not null default 0,
  last_attempt_at   timestamptz,
  error_kind        text,
  digest            text,
  digest_at         timestamptz,
  created_at        timestamptz not null default now(),
  constraint pk_delivery_log primary key (delivery_id),
  constraint fk_delivery_log_connector_id foreign key (connector_id) references workspace.connectors (connector_id) on delete cascade,
  constraint fk_delivery_log_push_subscription_id foreign key (push_subscription_id)
    references workspace.push_subscriptions (push_subscription_id) on delete cascade,
  constraint ck_delivery_log_target check (num_nonnulls(connector_id, push_subscription_id) = 1),
  constraint ck_delivery_log_digest check (digest in ('hourly', 'daily')),
  constraint ck_delivery_log_digest_at check ((digest is null) = (digest_at is null) and (digest is null or connector_id is not null)),
  constraint fk_delivery_log_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint ck_delivery_log_level check (level in ('info', 'success', 'warning', 'error')),
  constraint ck_delivery_log_status check (status in ('pending', 'retrying', 'sent', 'failed', 'skipped')),
  constraint ck_delivery_log_attempt_count check (attempt_count >= 0),
  constraint ck_delivery_log_attempted check ((attempt_count = 0) = (last_attempt_at is null))
);
create index ix_delivery_log_connector_id on workspace.delivery_log (connector_id, digest_at);
create index ix_delivery_log_push_subscription_id on workspace.delivery_log (push_subscription_id) where push_subscription_id is not null;
create index ix_delivery_log_workspace_id on workspace.delivery_log (workspace_id) where workspace_id is not null;

-- ---------------------------------------------------------------- privileges
revoke all on workspace.activity, workspace.scheduled_notifications, workspace.notifications, workspace.watches,
  workspace.connectors, workspace.notification_preferences, workspace.push_subscriptions, workspace.delivery_log
  from public, calc_app, calc_readonly;
grant select, insert on workspace.activity to calc_app;
grant select, insert, delete on workspace.scheduled_notifications to calc_app;
grant select, insert, delete, update (read_at) on workspace.notifications to calc_app;
grant select, insert, delete, update (is_subtree) on workspace.watches to calc_app;
grant select, insert, delete, update (title, config, secret_config_encrypted, is_enabled, status) on workspace.connectors to calc_app;
grant select, insert, update on workspace.notification_preferences to calc_app;
grant select, insert, delete, update (p256dh_key, auth_key_encrypted, expires_at) on workspace.push_subscriptions to calc_app;
grant select, insert, update (status, attempt_count, last_attempt_at, error_kind) on workspace.delivery_log to calc_app;

-- ---------------------------------------------------------------- RLS
alter table workspace.activity enable row level security;
alter table workspace.activity force row level security;
alter table workspace.scheduled_notifications enable row level security;
alter table workspace.scheduled_notifications force row level security;
alter table workspace.notifications enable row level security;
alter table workspace.notifications force row level security;
alter table workspace.watches enable row level security;
alter table workspace.watches force row level security;
alter table workspace.connectors enable row level security;
alter table workspace.connectors force row level security;
alter table workspace.notification_preferences enable row level security;
alter table workspace.notification_preferences force row level security;
alter table workspace.push_subscriptions enable row level security;
alter table workspace.push_subscriptions force row level security;
alter table workspace.delivery_log enable row level security;
alter table workspace.delivery_log force row level security;

-- Rows of a workspace the actor sees (workspace.workspaces carries the membership policies of 0025).
create policy policy_activity_members on workspace.activity for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent') and workspace_id in (select workspace_id from workspace.workspaces))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent') and workspace_id in (select workspace_id from workspace.workspaces));
create policy policy_scheduled_notifications_members on workspace.scheduled_notifications for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent') and workspace_id in (select workspace_id from workspace.workspaces))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent') and workspace_id in (select workspace_id from workspace.workspaces));

-- The inbox: its recipient reads, marks and deletes; only the worker (system) fans out into it.
create policy policy_notifications_recipient_read on workspace.notifications for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or recipient_user_id = (select platform.actor_user_id()));
create policy policy_notifications_recipient_update on workspace.notifications for update to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or recipient_user_id = (select platform.actor_user_id()))
  with check ((select platform.actor_kind()) = 'system' or recipient_user_id = (select platform.actor_user_id()));
create policy policy_notifications_recipient_delete on workspace.notifications for delete to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or recipient_user_id = (select platform.actor_user_id()));
create policy policy_notifications_system_insert on workspace.notifications for insert to calc_app, calc_migrator
  with check ((select platform.actor_kind()) = 'system');

-- Watches: written by their owner; read and removed by anyone who sees the workspace.
create policy policy_watches_read on workspace.watches for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()) or workspace_id in (select workspace_id from workspace.workspaces));
create policy policy_watches_delete on workspace.watches for delete to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()) or workspace_id in (select workspace_id from workspace.workspaces));
create policy policy_watches_owner_insert on workspace.watches for insert to calc_app, calc_migrator
  with check ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()));
create policy policy_watches_owner_update on workspace.watches for update to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()))
  with check ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()));

-- Channels: a user channel is its owner's; a workspace channel follows the workspace.
create policy policy_connectors_owner on workspace.connectors for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system'
    or (target = 'user' and owner_user_id = (select platform.actor_user_id()))
    or (target = 'workspace' and (select platform.actor_kind()) in ('staff', 'partner', 'agent') and workspace_id in (select workspace_id from workspace.workspaces)))
  with check ((select platform.actor_kind()) = 'system'
    or (target = 'user' and owner_user_id = (select platform.actor_user_id()))
    or (target = 'workspace' and (select platform.actor_kind()) in ('staff', 'partner', 'agent') and workspace_id in (select workspace_id from workspace.workspaces)));

create policy policy_notification_preferences_owner on workspace.notification_preferences for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()))
  with check ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()));
create policy policy_push_subscriptions_owner on workspace.push_subscriptions for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()))
  with check ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()));

-- The delivery log follows its channel (a channel test is queued by the channel's owner); Web Push rows are
-- the worker's only.
create policy policy_delivery_log_channel on workspace.delivery_log for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or connector_id in (select connector_id from workspace.connectors))
  with check ((select platform.actor_kind()) = 'system' or connector_id in (select connector_id from workspace.connectors));

-- ---------------------------------------------------------------- comments
comment on table workspace.activity is 'Activity feed of a workspace (WS-05, contract listActivity): one entry per applied write batch (one client tool call), newest first by id. Append-only for calc_app.';
comment on column workspace.activity.activity_id is 'Primary key: server-minted UUID v7 of the entry (contract ActivityEntry.id, also the page cursor).';
comment on column workspace.activity.workspace_id is 'Workspace written to (workspace.workspaces); the entries go with the workspace.';
comment on column workspace.activity.occurred_at is 'UTC instant the writes were applied (contract ActivityEntry.at).';
comment on column workspace.activity.actor_user_id is 'User who wrote (iam.users.user_id, by id only); NULL for the server''s own writes (actor kind system).';
comment on column workspace.activity.actor_kind is 'Contract ActivityActor.kind from the write''s meta.caller: user, assistant, external, app (iframe or card caller) or system.';
comment on column workspace.activity.operation is 'Contract ActivityEntry.operation: create, update, move, delete, or replace for a whole-document PUT or an import; update when the writes mix kinds.';
comment on column workspace.activity.tool_name is 'meta.tool of the write: the client registry tool that made it; NULL without meta.';
comment on column workspace.activity.audit_entry_id is 'meta.auditId of the write: the writing device''s audit entry id, opaque client text; the entry is undoable when set.';
comment on column workspace.activity.card_ids is 'Card ids the writes touched (root or a UUID), at most 100, in write order; cut to the readable ones when listed.';
comment on column workspace.activity.summary is 'Server wording of the entry: a verb and up to three card titles; names no person.';

comment on table workspace.scheduled_notifications is 'Notifications posted and not yet fanned out (WS-05 behaviour 1): each has an AP-08 job due at deliver_at that delivers it as system. Scheduled ones (is_scheduled) are listed and cancellable; a schedule_key names one, unique per workspace.';
comment on column workspace.scheduled_notifications.scheduled_notification_id is 'Primary key: server-minted UUID v7; the AP-08 job carries only this id (contract ScheduledNotification.id).';
comment on column workspace.scheduled_notifications.workspace_id is 'Workspace the notification belongs to (workspace.workspaces); pending ones go with the workspace.';
comment on column workspace.scheduled_notifications.schedule_key is 'Contract ScheduleKey: application-chosen name of a pending scheduled notification; posting it again replaces the row; NULL for an unkeyed or immediate one.';
comment on column workspace.scheduled_notifications.deliver_at is 'UTC instant of delivery (contract deliverAt); the time of posting for an immediate one.';
comment on column workspace.scheduled_notifications.is_scheduled is 'True when it was posted for a later deliverAt (listed by listScheduledNotifications, cancellable); false for one delivered at once.';
comment on column workspace.scheduled_notifications.notification_kind is 'Contract NotificationKind: dotted lower-case name such as card.changed or an application kind.';
comment on column workspace.scheduled_notifications.level is 'Contract NotificationLevel: info, success, warning or error.';
comment on column workspace.scheduled_notifications.notification_text is 'Text shown to each recipient, 1 to 500 characters; never a credential, an OTP or another person''s data (behaviour 5).';
comment on column workspace.scheduled_notifications.card_id is 'Card the notification is about (root or a UUID), or NULL.';
comment on column workspace.scheduled_notifications.action is 'Contract NotificationAction (label, tool, args) the recipient''s client offers, stored as received; NULL without one.';
comment on column workspace.scheduled_notifications.recipients is 'Contract NotificationRecipients as posted: principals (user ids) and or workspace true.';
comment on column workspace.scheduled_notifications.created_by_user_id is 'User who posted it (iam.users.user_id, by id only); NULL for the server''s own kinds (domain notify, watches).';
comment on column workspace.scheduled_notifications.created_at is 'UTC instant it was posted.';

comment on table workspace.notifications is 'Inbox of each user (WS-05, contract listNotifications): one row per notification per recipient, written by the fan-out job; the recipient marks it read or deletes it.';
comment on column workspace.notifications.notification_id is 'Primary key: server-minted UUID v7 (contract Notification.id, also the page cursor).';
comment on column workspace.notifications.recipient_user_id is 'User whose inbox holds it (iam.users.user_id, by id only).';
comment on column workspace.notifications.workspace_id is 'Workspace it came from (workspace.workspaces); the notifications go with the workspace.';
comment on column workspace.notifications.notification_kind is 'Contract NotificationKind of the notification.';
comment on column workspace.notifications.level is 'Contract NotificationLevel: info, success, warning or error.';
comment on column workspace.notifications.notification_text is 'Text of the notification, 1 to 500 characters.';
comment on column workspace.notifications.card_id is 'Card it is about (root or a UUID), or NULL.';
comment on column workspace.notifications.action is 'Contract NotificationAction the client offers, or NULL.';
comment on column workspace.notifications.actor_user_id is 'User who sent it (iam.users.user_id, by id only); NULL for the server''s own kinds.';
comment on column workspace.notifications.created_at is 'UTC instant it entered the inbox.';
comment on column workspace.notifications.read_at is 'UTC instant the recipient marked it read; NULL while unread.';

comment on table workspace.watches is 'Card watches of each user (WS-05, contract /me/watches): each write touching the card (or with is_subtree any card under it) gives the watcher card.changed; the card''s permanent delete gives card.deleted and removes the watch.';
comment on column workspace.watches.watch_id is 'Primary key: server-minted UUID v7 (contract Watch.id, also the page cursor).';
comment on column workspace.watches.user_id is 'User who watches (iam.users.user_id, by id only).';
comment on column workspace.watches.workspace_id is 'Workspace of the watched card (workspace.workspaces); the watches go with the workspace.';
comment on column workspace.watches.card_id is 'Watched card (root or a UUID).';
comment on column workspace.watches.is_subtree is 'True when every card under the watched one is followed too (contract Watch.subtree).';
comment on column workspace.watches.created_at is 'UTC instant the watch was created.';

comment on table workspace.connectors is 'Channels created from a notification connector (WS-05 behaviour 3, contract Channel): a user''s own or a workspace''s. Secret config fields are kept only in secret_config_encrypted.';
comment on column workspace.connectors.connector_id is 'Primary key: server-minted UUID v7 (contract Channel.id).';
comment on column workspace.connectors.connector_kind is 'Connector kind the channel was created from: webhook, whatsapp, sms or email (contract ConnectorKindName).';
comment on column workspace.connectors.title is 'Display title of the channel, 1 to 100 characters.';
comment on column workspace.connectors.target is 'user for a user''s own channel, workspace for a channel of the workspace.';
comment on column workspace.connectors.owner_user_id is 'User who created the channel (iam.users.user_id, by id only); the owner of a user channel.';
comment on column workspace.connectors.workspace_id is 'Workspace of a workspace channel (workspace.workspaces), NULL for a user channel; goes with the workspace.';
comment on column workspace.connectors.config is 'Connector config as validated by its configSchema, without the secret fields (returned to the client).';
comment on column workspace.connectors.secret_config_encrypted is 'The connector''s secret config fields (such as a webhook signing secret) as JSON, AP-06 envelope-encrypted; never returned; NULL when there are none.';
comment on column workspace.connectors.is_enabled is 'False when the user disabled the channel: nothing is delivered through it.';
comment on column workspace.connectors.status is 'Contract Channel.status: active, pending or error.';
comment on column workspace.connectors.created_at is 'UTC instant the channel was created.';

comment on table workspace.notification_preferences is 'Notification preferences of each user (contract NotificationPreferences): the kind by channel on/off matrix, the digest and quiet hours. A user without a row has the defaults (everything on, instant).';
comment on column workspace.notification_preferences.user_id is 'Primary key: user the preferences belong to (iam.users.user_id, by id only).';
comment on column workspace.notification_preferences.preference_matrix is 'Contract matrix: kind (or * for the default) to channel (a channel id, inApp or webPush) to on or off; absent entries are on.';
comment on column workspace.notification_preferences.digest is 'Contract digest: instant, or hourly or daily batching of the user''s channel deliveries (one delivery per channel at the next full hour or midnight in the quiet-hours zone, else UTC).';
comment on column workspace.notification_preferences.quiet_hours_start is 'Start of quiet hours as HH:MM local time in quiet_hours_time_zone; NULL without quiet hours.';
comment on column workspace.notification_preferences.quiet_hours_end is 'End of quiet hours as HH:MM local time; a start after the end spans midnight, equal times are no quiet hours.';
comment on column workspace.notification_preferences.quiet_hours_time_zone is 'IANA time zone of the quiet hours; an unknown zone counts as UTC.';
comment on column workspace.notification_preferences.updated_at is 'UTC instant the preferences were last replaced.';

comment on table workspace.push_subscriptions is 'Web Push subscriptions of each user''s browsers (contract createPushSubscription; doc 06 section 2: they belong to the contract), one per endpoint.';
comment on column workspace.push_subscriptions.push_subscription_id is 'Primary key: server-minted UUID v7, kept when the same endpoint registers again.';
comment on column workspace.push_subscriptions.user_id is 'User whose browser subscribed (iam.users.user_id, by id only).';
comment on column workspace.push_subscriptions.endpoint is 'Push service endpoint URL of the subscription (PushSubscription.endpoint).';
comment on column workspace.push_subscriptions.p256dh_key is 'Public P-256 key of the browser (PushSubscription keys.p256dh), base64url.';
comment on column workspace.push_subscriptions.auth_key_encrypted is 'Authentication secret of the subscription (PushSubscription keys.auth), AP-06 envelope-encrypted; read only to encrypt a push.';
comment on column workspace.push_subscriptions.expires_at is 'UTC instant the subscription expires (PushSubscription.expirationTime), or NULL.';
comment on column workspace.push_subscriptions.created_at is 'UTC instant the subscription was first registered.';

comment on table workspace.delivery_log is 'One row per delivery through one channel or to one Web Push subscription (WS-05 behaviour 2): what is sent and the outcome of its attempts, rewritten on each attempt by the delivery job. Goes with its channel or subscription.';
comment on column workspace.delivery_log.delivery_id is 'Primary key: server-minted UUID v7; the AP-08 delivery job carries only this id.';
comment on column workspace.delivery_log.connector_id is 'Channel delivered through (workspace.connectors); the log rows go with the channel. NULL for a Web Push delivery.';
comment on column workspace.delivery_log.push_subscription_id is 'Browser subscription a Web Push delivery goes to (workspace.push_subscriptions); the rows go with the subscription. NULL for a channel delivery.';
comment on column workspace.delivery_log.notification_id is 'Inbox notification it mirrors (workspace.notifications, by id only); NULL for a workspace channel, a channel test or a kind kept out of the inbox.';
comment on column workspace.delivery_log.workspace_id is 'Workspace the notification came from (workspace.workspaces); NULL for a test of a user channel.';
comment on column workspace.delivery_log.notification_kind is 'Contract NotificationKind sent; test for a channel test.';
comment on column workspace.delivery_log.level is 'Contract NotificationLevel sent.';
comment on column workspace.delivery_log.notification_text is 'Text sent through the channel.';
comment on column workspace.delivery_log.card_id is 'Card the notification is about (root or a UUID), or NULL.';
comment on column workspace.delivery_log.is_test is 'True for a channel test delivery (contract testChannel), sent even to a disabled channel.';
comment on column workspace.delivery_log.status is 'pending (queued), retrying (an attempt failed, AP-08 retries), sent, failed (the last retry failed, the job is in the dead-letter queue) or skipped (channel removed, disabled or without a transport).';
comment on column workspace.delivery_log.attempt_count is 'Number of attempts made so far.';
comment on column workspace.delivery_log.last_attempt_at is 'UTC instant of the last attempt; NULL before the first.';
comment on column workspace.delivery_log.error_kind is 'Kind of the last failure (AP-13 NotifyError kind, unexpected, or why it was skipped); NULL when sent.';
comment on column workspace.delivery_log.digest is 'hourly or daily: the row waits in its channel''s digest (contract NotificationPreferences.digest); NULL for an instant delivery.';
comment on column workspace.delivery_log.digest_at is 'UTC instant the digest holding the row is sent; every unsent row of the channel due by then goes out as one delivery. NULL for an instant delivery.';
comment on column workspace.delivery_log.created_at is 'UTC instant the delivery was queued.';

select platform.comment_unlabelled_objects();
