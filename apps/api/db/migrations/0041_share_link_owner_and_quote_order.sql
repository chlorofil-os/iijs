-- QUO-03: the owner of a quote may end a link that staff made; only making one names its maker.
drop policy policy_share_links_owner on quotes.share_links;
create policy policy_share_links_owner_select on quotes.share_links for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('partner', 'agent') and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())));
create policy policy_share_links_owner_insert on quotes.share_links for insert to calc_app, calc_migrator
  with check ((select platform.actor_kind()) in ('partner', 'agent') and created_by_user_id = (select platform.actor_user_id())
    and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())));
create policy policy_share_links_owner_update on quotes.share_links for update to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('partner', 'agent') and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())))
  with check ((select platform.actor_kind()) in ('partner', 'agent') and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())));
comment on policy policy_share_links_owner_select on quotes.share_links is 'Agents and partners see the links of the quotes they own.';
comment on policy policy_share_links_owner_insert on quotes.share_links is 'Agents and partners make links for the quotes they own, in their own name.';
comment on policy policy_share_links_owner_update on quotes.share_links is 'Agents and partners may end any link of the quotes they own.';
-- QUO-02: the list of staff in its two orders.
create index ix_quotes_shown_created_at on quotes.quotes (created_at, quote_id) where hidden_at is null;
create index ix_quotes_shown_final_premium_amount on quotes.quotes (final_premium_amount, quote_id) where hidden_at is null;
select platform.comment_unlabelled_objects();
