-- 0018_workspace_cards.sql
-- Workspace store, rest of WS-01 (specs/19 "## WS-01", doc 13 §6): the card tree of the ChloroFilOS
-- contract (L1) and the per-workspace change sequence the L2 sync of WS-02 reads.
--
-- Defaults taken:
--  * The card rows are the truth. The L0 document is built from them on read and written into them on
--    PUT (contract putDocument: "At L1+ the server derives card records from tree, tombstones cards
--    missing from the new tree"), so workspace.workspaces.document goes; only the opaque UI state stays,
--    in the new column ui. Existing documents are flattened into card rows below, and a workspace that
--    had no document gets the empty root card POST /workspaces now creates. (confirm: document and
--    cards reconciled by making the cards the only copy of the tree.)
--  * workspaces.change_sequence is the per-workspace monotonic change counter. Every card write and every
--    tombstone takes the next value as its revision, which is at once the card's contract rev and its
--    position in the change feed (pull checkpoint). Writers lock the workspace row first, so the values
--    commit in order and a pull never sees a gap that later fills (WS-02 behaviour 2).
--  * The change log ("outbox" in specs/19 WS-02) is the revision column of cards and tombstones: the
--    contract's pull returns each changed card once, at its latest position, which is exactly the rows
--    ordered by revision. (confirm: no separate append-only outbox table.)
--  * Card ids are text: the contract CardId is root or a UUID; UUIDs are lower case. parent_card_id
--    references the parent in the same workspace, checked at commit (a subtree delete and a document
--    replace write parents and children in any order inside one transaction).
--  * order_key is text COLLATE "C" so siblings sort bytewise by (order_key, card_id) (behaviour 1).
--  * data, capabilities, tile and binned are jsonb: opaque card content of the client, stored as received
--    (behaviour 3; the jsonb rule of doc 05 section 0 is for domain tables, this is client content).
--  * No created_by / updated_by yet: the contract server has no identities while auth is none.
--  * RLS as on workspace.workspaces (0012): any set actor kind except authentication. (confirm: per-grant
--    scoping with WS-04.) calc_readonly gets nothing.

-- ---------------------------------------------------------------- workspaces: ui and change_sequence
alter table workspace.workspaces add column ui jsonb;
alter table workspace.workspaces add column change_sequence bigint not null default 0;
alter table workspace.workspaces add constraint ck_workspaces_ui check (ui is null or jsonb_typeof(ui) = 'object');
alter table workspace.workspaces add constraint ck_workspaces_change_sequence check (change_sequence >= 0);

-- ---------------------------------------------------------------- cards
create table workspace.cards (
  workspace_id    uuid        not null,
  card_id         text        not null,
  parent_card_id  text,
  order_key       text        collate "C" not null,
  card_type       text        not null,
  title           text        not null,
  is_auto_title   boolean     not null,
  data            jsonb       not null,
  capabilities    jsonb       not null default '{}'::jsonb,
  tile            jsonb,
  binned          jsonb,
  revision        bigint      not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint pk_cards primary key (workspace_id, card_id),
  constraint fk_cards_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint fk_cards_workspace_id_parent_card_id foreign key (workspace_id, parent_card_id)
    references workspace.cards (workspace_id, card_id) deferrable initially deferred,
  constraint ck_cards_card_id check (card_id = 'root' or card_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  constraint ck_cards_parent_card_id check ((parent_card_id is null) = (card_id = 'root')),
  constraint ck_cards_not_own_parent check (parent_card_id is distinct from card_id),
  constraint ck_cards_order_key check (order_key ~ '^[0-9A-Za-z]*[1-9A-Za-z]$' and length(order_key) <= 256),
  constraint ck_cards_card_type check (length(card_type) between 1 and 64),
  constraint ck_cards_title check (length(title) <= 200),
  constraint ck_cards_data check (jsonb_typeof(data) <> 'null'),
  constraint ck_cards_capabilities check (jsonb_typeof(capabilities) = 'object'),
  constraint ck_cards_tile check (tile is null or jsonb_typeof(tile) = 'object'),
  constraint ck_cards_binned check (binned is null or jsonb_typeof(binned) = 'object'),
  constraint ck_cards_revision check (revision > 0)
);
create index ix_cards_workspace_id_parent_card_id_order_key on workspace.cards (workspace_id, parent_card_id, order_key, card_id);
create index ix_cards_workspace_id_revision on workspace.cards (workspace_id, revision);

create trigger trigger_cards_updated_at before update on workspace.cards
  for each row execute function platform.set_updated_at();

-- ---------------------------------------------------------------- tombstones
create table workspace.tombstones (
  workspace_id uuid        not null,
  card_id      text        not null,
  revision     bigint      not null,
  deleted_at   timestamptz not null default now(),
  constraint pk_tombstones primary key (workspace_id, card_id),
  constraint fk_tombstones_workspace_id foreign key (workspace_id) references workspace.workspaces (workspace_id) on delete cascade,
  constraint ck_tombstones_card_id check (card_id = 'root' or card_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  constraint ck_tombstones_revision check (revision > 0)
);
create index ix_tombstones_workspace_id_revision on workspace.tombstones (workspace_id, revision);
create index ix_tombstones_deleted_at on workspace.tombstones (deleted_at);

-- ---------------------------------------------------------------- existing documents into card rows
-- Flatten each stored document tree (depth first; sibling i gets the fixed-width order key of its index,
-- digits 0-9 then V). A node without a valid id is skipped with its subtree; a repeated id keeps the first.
with recursive nodes as (
  select w.workspace_id, w.document -> 'tree' as node, null::text as parent_card_id, 'V'::text as order_key,
         array[0]::bigint[] as path
    from workspace.workspaces w
   where w.document is not null and w.document -> 'tree' ->> 'id' = 'root'
  union all
  select n.workspace_id, child.value, n.node ->> 'id', lpad((child.ordinality - 1)::text, 6, '0') || 'V',
         n.path || child.ordinality
    from nodes n
   cross join lateral jsonb_array_elements(case when jsonb_typeof(n.node -> 'children') = 'array' then n.node -> 'children' else '[]'::jsonb end)
         with ordinality as child(value, ordinality)
   where jsonb_typeof(child.value) = 'object'
     and child.value ->> 'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
), numbered as (
  select n.*, row_number() over (partition by n.workspace_id order by n.path) as revision
    from nodes n
)
insert into workspace.cards (workspace_id, card_id, parent_card_id, order_key, card_type, title, is_auto_title, data,
                             capabilities, tile, binned, revision)
select workspace_id, node ->> 'id', parent_card_id, order_key,
       coalesce(nullif(left(node ->> 'type', 64), ''), 'container'),
       left(coalesce(node ->> 'title', ''), 200),
       coalesce((node ->> 'autoTitle')::boolean, false),
       coalesce(nullif(node -> 'data', 'null'::jsonb), '{}'::jsonb),
       case when jsonb_typeof(node -> 'capabilities') = 'object' then node -> 'capabilities' else '{}'::jsonb end,
       case when jsonb_typeof(node -> 'tile') = 'object' then node -> 'tile' end,
       case when jsonb_typeof(node -> 'binned') = 'object' then node -> 'binned' end,
       revision
  from numbered
 order by workspace_id, revision
on conflict (workspace_id, card_id) do nothing;

-- A workspace without a document gets the root card POST /workspaces creates.
insert into workspace.cards (workspace_id, card_id, parent_card_id, order_key, card_type, title, is_auto_title, data,
                             capabilities, revision)
select w.workspace_id, 'root', null, 'V', 'container', left(w.title, 200), false, '{}'::jsonb,
       '{"canDelete": false, "canResize": false, "canMove": false}'::jsonb, 1
  from workspace.workspaces w
 where not exists (select 1 from workspace.cards c where c.workspace_id = w.workspace_id);

-- ---------------------------------------------------------------- document_revision guard without document
create or replace function workspace.workspaces_document_revision_guard() returns trigger language plpgsql as $$
begin
  if new.document_revision <> old.document_revision and new.document_revision <> old.document_revision + 1 then
    raise exception 'workspaces: document_revision may only advance by exactly 1 (from % to %)', old.document_revision, new.document_revision
      using errcode = 'check_violation';
  end if;
  if new.change_sequence < old.change_sequence then
    raise exception 'workspaces: change_sequence may not go back (from % to %)', old.change_sequence, new.change_sequence
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

update workspace.workspaces w
   set ui = case when jsonb_typeof(w.document -> 'ui') = 'object' then w.document -> 'ui' end,
       change_sequence = (select coalesce(max(c.revision), 0) from workspace.cards c where c.workspace_id = w.workspace_id),
       document_revision = case when w.document_revision = 0 then 1 else w.document_revision end;

-- The data copy above queued the deferred parent foreign-key checks; run them now, because
-- ALTER TABLE refuses a table with pending trigger events.
set constraints all immediate;

alter table workspace.workspaces drop constraint ck_workspaces_document_present;
alter table workspace.workspaces drop constraint ck_workspaces_document;
alter table workspace.workspaces drop column document;

-- ---------------------------------------------------------------- privileges
revoke all on workspace.cards, workspace.tombstones from public, calc_app, calc_readonly;
grant select, insert, delete,
      update (parent_card_id, order_key, card_type, title, is_auto_title, data, capabilities, tile, binned, revision, updated_at)
   on workspace.cards to calc_app;
grant select, insert, delete, update (revision, deleted_at) on workspace.tombstones to calc_app;
grant update (ui, change_sequence) on workspace.workspaces to calc_app;

-- ---------------------------------------------------------------- RLS
alter table workspace.cards enable row level security;
alter table workspace.cards force row level security;
create policy policy_cards_actor on workspace.cards for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));
alter table workspace.tombstones enable row level security;
alter table workspace.tombstones force row level security;
create policy policy_tombstones_actor on workspace.tombstones for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));

-- ---------------------------------------------------------------- comments
comment on schema workspace is 'ChloroFilOS workspace store (units WS-01, WS-02): workspaces, their cards, tombstones and processed sync mutations. Content is opaque client data; domain rows are referenced by id only, never by foreign key. Written by the contract routes through calc_app.';

comment on table workspace.workspaces is 'One row per workspace of the ChloroFilOS contract (the L1 workspace list) with its document revision, UI state and change sequence; the tree itself is in workspace.cards. Written by the contract routes; any signed-in actor kind may read and write (per-owner scoping to be confirmed with the grants of WS-04).';
comment on column workspace.workspaces.title is 'Display title of the workspace shown in the workspace list: the title of its root card, kept in step on every write; not blank (a blank root title leaves it unchanged).';
comment on column workspace.workspaces.document_revision is 'Revision of the workspace document (the contract rev and ETag of GET /document): 0 before the root card exists, then advanced by exactly 1 on every write to the workspace (trigger), so it serves as the stale-write check of a document PUT. Never negative.';
comment on column workspace.workspaces.ui is 'Opaque UiState of the contract WorkspaceDocument (a JSON object), stored as received by a document PUT and returned by GET; NULL when none was sent.';
comment on column workspace.workspaces.change_sequence is 'Last value of the per-workspace change sequence: every card write and tombstone takes the next value as its revision. It is the checkpoint of a pull that has seen every change. Never goes back (trigger).';
comment on column workspace.workspaces.updated_at is 'UTC instant of the last change to the row (title, revision, UI state or change sequence); set by trigger on every UPDATE.';
comment on constraint ck_workspaces_ui on workspace.workspaces is 'The UI state, when present, is a JSON object.';
comment on constraint ck_workspaces_change_sequence on workspace.workspaces is 'The change sequence is zero or more.';
comment on trigger trigger_workspaces_document_revision on workspace.workspaces is 'Rejects an UPDATE that moves document_revision by anything but 0 or 1, or moves change_sequence back.';
comment on function workspace.workspaces_document_revision_guard() is 'Trigger function for workspace.workspaces: document_revision moves by 0 or exactly 1 and change_sequence never decreases; raises check_violation otherwise.';

comment on table workspace.cards is 'Live cards of the workspace trees (contract L1 CardRecord), one row per card; the document of a workspace is built from them. A deleted card leaves this table for workspace.tombstones. Only unit WS-01 writes it.';
comment on column workspace.cards.workspace_id is 'Workspace the card belongs to (workspace.workspaces); the rows go with the workspace.';
comment on column workspace.cards.card_id is 'Card id of the contract: root for the root card, else a UUID v4 minted by the client, lower case, stored as received.';
comment on column workspace.cards.parent_card_id is 'card_id of the parent card in the same workspace; NULL only for the root card.';
comment on column workspace.cards.order_key is 'Fractional index of the card among its siblings (contract OrderKey: digits 0-9A-Za-z, never ending in 0), binary collation so siblings sort bytewise by (order_key, card_id).';
comment on column workspace.cards.card_type is 'Card type name chosen by the client (1 to 64 characters); the server attaches no meaning to it beyond the trash rules of the contract.';
comment on column workspace.cards.title is 'Card title, at most 200 characters, may be empty. The root card title is the workspace title.';
comment on column workspace.cards.is_auto_title is 'Contract autoTitle: true when the client derives the title from the card content.';
comment on column workspace.cards.data is 'Opaque card content owned by the card type (any JSON value but null), stored exactly as received; no domain rule reads it.';
comment on column workspace.cards.capabilities is 'Contract CardCapabilities, a JSON object of booleans (missing keys mean true); read for the placement rules (move, delete, add children).';
comment on column workspace.cards.tile is 'Contract TileSpan {cols, rows} of the card in its parent grid; NULL for the default size.';
comment on column workspace.cards.binned is 'Contract Binned {bin, from, index, at} of a card in the trash or an archive; NULL otherwise.';
comment on column workspace.cards.revision is 'Value of the workspace change sequence taken by the last write of the card: the contract rev (ETag) and the position of the card in the change feed. Strictly increases on every write.';
comment on column workspace.cards.created_at is 'UTC instant the card was first written; set by the database default.';
comment on column workspace.cards.updated_at is 'UTC instant of the last write of the card; set by trigger on every UPDATE.';
comment on constraint ck_cards_card_id on workspace.cards is 'The card id is root or a lower-case UUID.';
comment on constraint ck_cards_parent_card_id on workspace.cards is 'Exactly the root card has no parent.';
comment on constraint ck_cards_not_own_parent on workspace.cards is 'A card is not its own parent.';
comment on constraint ck_cards_order_key on workspace.cards is 'The order key uses the digits 0-9A-Za-z, does not end in 0 and has at most 256 characters.';
comment on constraint ck_cards_card_type on workspace.cards is 'The card type has 1 to 64 characters.';
comment on constraint ck_cards_title on workspace.cards is 'The title has at most 200 characters.';
comment on constraint ck_cards_data on workspace.cards is 'The card data is a JSON value other than null (a card always has data).';
comment on constraint ck_cards_capabilities on workspace.cards is 'The capabilities are a JSON object.';
comment on constraint ck_cards_tile on workspace.cards is 'The tile span, when present, is a JSON object.';
comment on constraint ck_cards_binned on workspace.cards is 'The bin entry, when present, is a JSON object.';
comment on constraint ck_cards_revision on workspace.cards is 'The revision is a positive change sequence value.';
comment on constraint fk_cards_workspace_id on workspace.cards is 'The card belongs to an existing workspace; deleting the workspace deletes its cards.';
comment on constraint fk_cards_workspace_id_parent_card_id on workspace.cards is 'The parent is a live card of the same workspace, checked at commit so a transaction may write a subtree in any order.';
comment on index workspace.ix_cards_workspace_id_parent_card_id_order_key is 'Children of a card in sibling order (order_key, card_id); also covers the parent foreign key.';
comment on index workspace.ix_cards_workspace_id_revision is 'Change feed of a workspace: live cards by revision (sync pull).';
comment on trigger trigger_cards_updated_at on workspace.cards is 'Sets updated_at to the current time on every UPDATE of the row.';
comment on policy policy_cards_actor on workspace.cards is 'Row level security for calc_app and calc_migrator: any set actor kind except authentication (staff, system, partner, agent) reads and writes every card; an unset actor sees nothing. Interim for the dev slice with auth none (confirm: per-grant scoping with WS-04).';

comment on table workspace.tombstones is 'What a permanent card delete leaves (WS-01 behaviour 4): one row per deleted card id, so that a sync pull can tell other devices. A card written again under the same id leaves this table.';
comment on column workspace.tombstones.workspace_id is 'Workspace the deleted card belonged to (workspace.workspaces); the rows go with the workspace.';
comment on column workspace.tombstones.card_id is 'Id of the deleted card: root or a lower-case UUID.';
comment on column workspace.tombstones.revision is 'Value of the workspace change sequence taken by the delete: the tombstone rev and its position in the change feed.';
comment on column workspace.tombstones.deleted_at is 'UTC instant of the delete (the tombstone updatedAt); purged after limits.tombstoneRetentionSeconds.';
comment on constraint ck_tombstones_card_id on workspace.tombstones is 'The card id is root or a lower-case UUID.';
comment on constraint ck_tombstones_revision on workspace.tombstones is 'The revision is a positive change sequence value.';
comment on constraint fk_tombstones_workspace_id on workspace.tombstones is 'The tombstone belongs to an existing workspace; deleting the workspace deletes its tombstones.';
comment on index workspace.ix_tombstones_workspace_id_revision is 'Change feed of a workspace: tombstones by revision (sync pull).';
comment on index workspace.ix_tombstones_deleted_at is 'Tombstones by age, for the retention purge.';
comment on policy policy_tombstones_actor on workspace.tombstones is 'Row level security for calc_app and calc_migrator: any set actor kind except authentication (staff, system, partner, agent) reads and writes every tombstone; an unset actor sees nothing. Interim for the dev slice with auth none (confirm: per-grant scoping with WS-04).';

select platform.comment_unlabelled_objects();
