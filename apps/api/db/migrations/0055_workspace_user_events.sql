-- 0055_workspace_user_events.sql
-- WS-05 engagement, the per-user stream (specs/19 "## WS-05"; contract operations userStream and
-- createUserStreamTicket, framing in the framework's asyncapi.yaml channel userStream, OQ-87): each change to a
-- user's inbox and card watches is one event of that user's feed, which `GET /me/stream` replays after the
-- position a client last received and then follows. The events are written in the transaction of the change,
-- so the feed holds exactly what committed, and every web node reads the same feed (doc 20 §2 "SSE at
-- scale": no sticky sessions).
--
-- Defaults taken (confirm, OQ-87):
--  * The position of an event is its user_event_id (one identity across users). The writer takes a
--    transaction-scoped advisory lock on the user first, so the events of one user commit in the order of
--    their ids and a stream reading "after N" never misses one that commits later with a smaller id. A
--    transaction that writes several users' events takes all their locks up front in ascending user id
--    order, and a later one out of that order is refused, so two writers never wait on each other.
--  * A position is replayable when it is 0 (an empty feed) or an event of that user still kept; anything else
--    gets one user.reset (unknown-position) and the stream continues from the head.
--  * Events are kept 7 days (housekeeping purger workspace.user-events); a client away longer reads the inbox
--    again after its user.reset.
--  * Any signed-in actor may write an event for any user (a card delete removes another user's watch and
--    tells them); only the user, and the system actor, read a user's events; the system actor (the purge)
--    and the user (account deletion) delete them.
--  * The WS-03 ticket table also issues the user stream tickets: a ticket without a workspace opens
--    `GET /me/stream` only.

create table workspace.user_events (
  user_event_id bigint      generated always as identity (sequence name workspace.user_event_sequence),
  user_id       uuid        not null,
  event_type    text        not null,
  event_data    jsonb       not null,
  occurred_at   timestamptz not null default now(),
  constraint pk_user_events primary key (user_event_id),
  constraint ck_user_events_event_type check (event_type in ('notification.created', 'notification.read', 'notification.deleted', 'watch.changed', 'watch.deleted')),
  constraint ck_user_events_event_data check (jsonb_typeof(event_data) = 'object')
);
create index ix_user_events_user_id on workspace.user_events (user_id, user_event_id);
create index ix_user_events_occurred_at on workspace.user_events (occurred_at);

revoke all on workspace.user_events from public, calc_app, calc_readonly;
grant select, insert, delete on workspace.user_events to calc_app;
grant usage on sequence workspace.user_event_sequence to calc_app;

alter table workspace.user_events enable row level security;
alter table workspace.user_events force row level security;
create policy policy_user_events_read on workspace.user_events for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()));
create policy policy_user_events_insert on workspace.user_events for insert to calc_app, calc_migrator
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));
create policy policy_user_events_purge on workspace.user_events for delete to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system' or user_id = (select platform.actor_user_id()));

comment on table workspace.user_events is 'The per-user event feed of the WS-05 user stream (GET /me/stream): one row per change to a user''s inbox or card watches, written in the transaction of the change and kept 7 days.';
comment on column workspace.user_events.user_event_id is 'Primary key and stream position: drawn from workspace.user_event_sequence after the writer locked the user, so the events of one user commit in id order.';
comment on column workspace.user_events.user_id is 'User whose feed the event is in (iam.users.user_id, by id only).';
comment on column workspace.user_events.event_type is 'CloudEvents type of the event: notification.created, notification.read, notification.deleted, watch.changed or watch.deleted.';
comment on column workspace.user_events.event_data is 'The CloudEvent data as sent (contract Notification, Watch, or the ids of the change); never a credential or another person''s contact data.';
comment on column workspace.user_events.occurred_at is 'UTC instant the event was written (the CloudEvent time); set by the database default.';
comment on sequence workspace.user_event_sequence is 'Identity sequence of workspace.user_events.user_event_id; gives the order of the user stream.';
comment on constraint pk_user_events on workspace.user_events is 'One row per event.';
comment on constraint ck_user_events_event_type on workspace.user_events is 'Only the event types of the contract user stream.';
comment on constraint ck_user_events_event_data on workspace.user_events is 'The event data is a JSON object.';
comment on index workspace.pk_user_events is 'Index that enforces constraint pk_user_events.';
comment on index workspace.ix_user_events_user_id is 'A user''s events in stream order: the replay and the poll of GET /me/stream.';
comment on index workspace.ix_user_events_occurred_at is 'Events by age, for the purge after the retention.';
comment on policy policy_user_events_read on workspace.user_events is 'Row level security for calc_app and calc_migrator: a user reads only their own events; the system actor reads all.';
comment on policy policy_user_events_insert on workspace.user_events is 'Row level security for calc_app and calc_migrator: any signed-in actor or the system writes an event (a change may concern another user, as a removed watch does); an unset actor writes none.';
comment on policy policy_user_events_purge on workspace.user_events is 'Row level security for calc_app and calc_migrator: the system actor (the retention purge) deletes events, and a user their own (account deletion, IAM-10).';

-- ---------------------------------------------------------------- user stream tickets
alter table workspace.stream_tickets alter column workspace_id drop not null;
comment on column workspace.stream_tickets.workspace_id is 'Workspace the ticket opens a stream of (workspace.workspaces); the rows go with the workspace. NULL for a ticket of the user stream (GET /me/stream), which opens no workspace stream.';

select platform.comment_unlabelled_objects();
