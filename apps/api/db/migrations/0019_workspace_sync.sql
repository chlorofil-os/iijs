-- 0019_workspace_sync.sql
-- Workspace sync, WS-02 (specs/19 "## WS-02", doc 13 §6 L2): the processed push mutations, so that a
-- retried mutationId returns its original outcome and is not applied twice.
--
-- Defaults taken:
--  * The change log and the checkpoint sequence are the revision columns of workspace.cards and
--    workspace.tombstones and workspace.workspaces.change_sequence (0018); this file adds only the
--    mutation ids.
--  * mutation_id is the client-minted UUID of the contract Mutation, unique per workspace.
--  * outcome_entry is the entry the push answered in its applied, conflicts or rejected array, kept as
--    jsonb so a replay answers it byte for byte (a response snapshot, not domain data).
--  * Rows are kept limits.mutationIdRetentionSeconds (one day) and then purged; the purge job is not built
--    yet (confirm: AP-20 Purger port for WS-02), so rows are kept longer than declared meanwhile.
--  * RLS as on the other workspace tables. calc_readonly gets nothing.

create table workspace.mutations (
  workspace_id  uuid        not null,
  mutation_id   uuid        not null,
  outcome       text        not null,
  outcome_entry jsonb       not null,
  recorded_at   timestamptz not null default now(),
  constraint pk_mutations primary key (workspace_id, mutation_id),
  constraint fk_mutations_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint ck_mutations_outcome check (outcome in ('applied', 'conflicts', 'rejected')),
  constraint ck_mutations_outcome_entry check (jsonb_typeof(outcome_entry) = 'object')
);
create index ix_mutations_recorded_at on workspace.mutations (recorded_at);

revoke all on workspace.mutations from public, calc_app, calc_readonly;
grant select, insert, delete on workspace.mutations to calc_app;

alter table workspace.mutations enable row level security;
alter table workspace.mutations force row level security;
create policy policy_mutations_actor on workspace.mutations for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));

comment on table workspace.mutations is 'Push mutations already processed per workspace (WS-02): a push that repeats a mutation_id gets the stored outcome again and nothing is re-applied. Append-only; purged after limits.mutationIdRetentionSeconds.';
comment on column workspace.mutations.workspace_id is 'Workspace the mutation was pushed to (workspace.workspaces); the rows go with the workspace.';
comment on column workspace.mutations.mutation_id is 'Client-generated UUID of the contract Mutation, reused by the client on retry.';
comment on column workspace.mutations.outcome is 'Array of the push response the mutation landed in: applied, conflicts or rejected.';
comment on column workspace.mutations.outcome_entry is 'The entry of that array exactly as first answered (mutationId with id and rev, current record, or problem), returned again on replay.';
comment on column workspace.mutations.recorded_at is 'UTC instant the mutation was processed; the retention purge reads it.';
comment on constraint ck_mutations_outcome on workspace.mutations is 'The outcome is applied, conflicts or rejected.';
comment on constraint ck_mutations_outcome_entry on workspace.mutations is 'The stored entry is a JSON object.';
comment on constraint fk_mutations_workspace_id on workspace.mutations is 'The mutation belongs to an existing workspace; deleting the workspace deletes its mutations.';
comment on index workspace.ix_mutations_recorded_at is 'Mutations by age, for the retention purge.';
comment on policy policy_mutations_actor on workspace.mutations is 'Row level security for calc_app and calc_migrator: any set actor kind except authentication (staff, system, partner, agent) reads and writes every mutation; an unset actor sees nothing. Interim for the dev slice with auth none (confirm: per-grant scoping with WS-04).';

select platform.comment_unlabelled_objects();
