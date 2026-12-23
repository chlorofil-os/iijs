-- 0047_workspace_stream_tickets.sql
-- Workspace stream, WS-03 (specs/19 "## WS-03" behaviour 1; contract operation createStreamTicket): the
-- single-use tickets a bearer client exchanges its token for, because EventSource cannot send an
-- Authorization header. POST …/sync/stream-ticket and GET …/sync/stream?ticket= are two requests that may
-- reach two different web processes, so the tickets live in the database every node shares, not in the
-- memory of the issuing node (doc 20 §1 principle 4: no in-memory session, no sticky sessions; §2 "SSE at
-- scale": reconnecting to any node is correct).
--
-- Defaults taken:
--  * The ticket itself is never stored, only its SHA-256 (ticket_hash): a ticket is 32 random bytes, so a
--    plain hash suffices (doc 05 §0, as iam.sessions.token_hash).
--  * A ticket names the IAM-04 session it was issued under (session_id) and its user, not the bearer
--    token: the stream re-validates that session by id (behaviour 3), so no credential is kept here.
--    session_id and user_id refer to iam.sessions and iam.users by id only, never by foreign key
--    (specs/19: workspace rows refer to other rows by id only).
--  * Single use: redeeming deletes the row (DELETE … RETURNING), so of two concurrent redeems on two nodes
--    exactly one gets it. An expired row is refused and removed by the same delete; the issue of a ticket
--    also deletes every expired row (ix_stream_tickets_expires_at), so no purge job is needed. (confirm)
--  * Only the system actor reads or writes the table: the redeem runs before the principal is known, and
--    no request handler but the WS-03 ticket store touches it. calc_readonly gets nothing.

create table workspace.stream_tickets (
  ticket_hash  text        not null,
  workspace_id uuid        not null,
  session_id   uuid        not null,
  user_id      uuid        not null,
  issued_at    timestamptz not null default now(),
  expires_at   timestamptz not null,
  constraint pk_stream_tickets primary key (ticket_hash),
  constraint fk_stream_tickets_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint ck_stream_tickets_ticket_hash check (ticket_hash ~ '^[0-9a-f]{64}$'),
  constraint ck_stream_tickets_expires_at check (expires_at > issued_at)
);
create index ix_stream_tickets_expires_at on workspace.stream_tickets (expires_at);
create index ix_stream_tickets_workspace_id on workspace.stream_tickets (workspace_id);

revoke all on workspace.stream_tickets from public, calc_app, calc_readonly;
grant select, insert, delete on workspace.stream_tickets to calc_app;

alter table workspace.stream_tickets enable row level security;
alter table workspace.stream_tickets force row level security;
create policy policy_stream_tickets_system on workspace.stream_tickets for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'system')
  with check ((select platform.actor_kind()) = 'system');

comment on table workspace.stream_tickets is 'Single-use stream tickets of the L3 stream (WS-03): a bearer client exchanges its token for one (POST …/sync/stream-ticket) and opens the SSE stream with ?ticket= on any web node. The row is deleted when the ticket is redeemed; expired rows are deleted when a ticket is issued.';
comment on column workspace.stream_tickets.ticket_hash is 'Primary key: SHA-256 (lower-case hex) of the ticket; the ticket itself (32 random bytes) is only ever sent to the client.';
comment on column workspace.stream_tickets.workspace_id is 'Workspace the ticket opens a stream of (workspace.workspaces); the rows go with the workspace.';
comment on column workspace.stream_tickets.session_id is 'IAM-04 session (iam.sessions.session_id, by id only) the ticket was issued under; the stream re-validates this session.';
comment on column workspace.stream_tickets.user_id is 'User (iam.users.user_id, by id only) of that session; the redeem refuses a ticket whose session now names another user.';
comment on column workspace.stream_tickets.issued_at is 'UTC instant the ticket was issued; set by the database default.';
comment on column workspace.stream_tickets.expires_at is 'UTC instant after which the ticket opens nothing (issued_at plus STREAM_TICKET_SECONDS).';
comment on constraint pk_stream_tickets on workspace.stream_tickets is 'One row per ticket.';
comment on constraint fk_stream_tickets_workspace_id on workspace.stream_tickets is 'The ticket belongs to an existing workspace; deleting the workspace deletes its tickets.';
comment on constraint ck_stream_tickets_ticket_hash on workspace.stream_tickets is 'The ticket hash is a SHA-256 in lower-case hex (64 characters).';
comment on constraint ck_stream_tickets_expires_at on workspace.stream_tickets is 'A ticket expires after it was issued.';
comment on index workspace.pk_stream_tickets is 'Index that enforces constraint pk_stream_tickets; the lookup of the redeem.';
comment on index workspace.ix_stream_tickets_expires_at is 'Tickets by expiry, for the delete of expired tickets at issue.';
comment on index workspace.ix_stream_tickets_workspace_id is 'Tickets by workspace, for the cascade of a workspace delete.';
comment on policy policy_stream_tickets_system on workspace.stream_tickets is 'Row level security for calc_app and calc_migrator: only the system actor (the WS-03 ticket store) reads, inserts and deletes tickets; every other actor kind and an unset actor see nothing.';

select platform.comment_unlabelled_objects();
