-- QUO-03: links that let a recipient open the PDF of a quote without signing in.
create table quotes.share_links (
  share_link_id      uuid        not null default platform.uuid_v7(),
  quote_id           uuid        not null,
  token_hash         text        not null,
  channel            text        not null,
  created_by_user_id uuid        not null,
  created_at         timestamptz not null default now(),
  expires_at         timestamptz not null,
  revoked_at         timestamptz,
  opened_count       integer     not null default 0,
  last_opened_at     timestamptz,
  constraint pk_share_links primary key (share_link_id),
  constraint uq_share_links_token_hash unique (token_hash),
  constraint fk_share_links_quote_id foreign key (quote_id) references quotes.quotes (quote_id) on delete cascade,
  constraint fk_share_links_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint ck_share_links_channel check (channel in ('whatsapp', 'email', 'link')),
  constraint ck_share_links_token_hash check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint ck_share_links_lifetime check (expires_at > created_at and expires_at <= created_at + interval '366 days'),
  constraint ck_share_links_opened_count check (opened_count >= 0)
);
create index ix_share_links_quote_id on quotes.share_links (quote_id);
create index ix_share_links_created_by_user_id on quotes.share_links (created_by_user_id);
create index ix_share_links_expires_at on quotes.share_links (expires_at);
create trigger trigger_share_links_restrict before update on quotes.share_links
  for each row execute function platform.restrict_update('revoked_at', 'opened_count', 'last_opened_at');
alter table quotes.share_links enable row level security;
alter table quotes.share_links force row level security;
grant select, insert, delete, update (revoked_at, opened_count, last_opened_at) on quotes.share_links to calc_app;
grant select on quotes.share_links to calc_readonly;
create policy policy_share_links_staff on quotes.share_links for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system')) with check ((select platform.actor_kind()) in ('staff', 'system'));
create policy policy_share_links_owner on quotes.share_links for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('partner', 'agent') and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())))
  with check ((select platform.actor_kind()) in ('partner', 'agent') and created_by_user_id = (select platform.actor_user_id())
    and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())));
comment on table quotes.share_links is 'Links that open the PDF of a quote without a sign-in until they expire or are withdrawn. The recipient is not recorded.';
comment on column quotes.share_links.share_link_id is 'Primary key, UUID v7.';
comment on column quotes.share_links.quote_id is 'The shared quote.';
comment on column quotes.share_links.token_hash is 'SHA-256 (hex) of the secret in the link. The secret itself is never stored.';
comment on column quotes.share_links.channel is 'How the link was handed over. Allowed values: whatsapp, email, link (copied or passed to the share sheet of the device).';
comment on column quotes.share_links.created_by_user_id is 'The user who shared the quote.';
comment on column quotes.share_links.created_at is 'UTC instant the link was made; set by the database.';
comment on column quotes.share_links.expires_at is 'UTC instant from which the link opens nothing. A lower maximum set later ends it earlier.';
comment on column quotes.share_links.revoked_at is 'UTC instant the link was withdrawn. NULL while it was not. Updatable.';
comment on column quotes.share_links.opened_count is 'How often the document was opened through the link. Updatable.';
comment on column quotes.share_links.last_opened_at is 'UTC instant of the last opening. NULL when never opened. Updatable.';
comment on policy policy_share_links_staff on quotes.share_links is 'Staff and the system reach every link.';
comment on policy policy_share_links_owner on quotes.share_links is 'Agents and partners reach the links of the quotes they own.';
select platform.comment_unlabelled_objects();
