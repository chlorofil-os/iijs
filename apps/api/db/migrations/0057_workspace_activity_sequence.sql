-- 0057_workspace_activity_sequence.sql
-- WS-03 / WS-05: the workspace stream sends `activity.appended` (contract asyncapi workspaceStream, feature activity;
-- OQ-87). An activity entry is recorded in the transaction of its writes, and that transaction holds the workspace row
-- locked while it draws change sequence values, so the highest value it drew commits with the entry, in order. The
-- entry keeps that value: the stream sends each entry once the change feed it reads has reached it, with the same
-- checkpoint as its id, and a stream resumed from a checkpoint replays the entries after it as it replays the changes.
-- Defaults taken (confirm, OQ-87):
--  * An entry recorded before this migration, or by a caller of recordWrites that gives no sequence, has none and
--    is listed by GET …/activity only, never streamed.

alter table workspace.activity add column change_sequence bigint;
alter table workspace.activity add constraint ck_activity_change_sequence check (change_sequence is null or change_sequence > 0);
create index ix_activity_workspace_id_change_sequence on workspace.activity (workspace_id, change_sequence)
  where change_sequence is not null;

comment on column workspace.activity.change_sequence is 'Workspace change sequence (workspace.workspaces.change_sequence) the entry''s writes reached: the highest revision its transaction drew. The stream sends the entry once its checkpoint reaches it; NULL for an entry recorded before 0057.';
comment on constraint ck_activity_change_sequence on workspace.activity is 'A change sequence value starts at 1.';
comment on index workspace.ix_activity_workspace_id_change_sequence is 'The workspace stream reads the entries whose change sequence falls between two checkpoints.';
