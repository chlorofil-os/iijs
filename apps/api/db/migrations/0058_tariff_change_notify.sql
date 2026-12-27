-- 0058_tariff_change_notify.sql
-- TAR-04 behaviour 6 (specs/17): every `web` and `worker` process keeps its own bundle cache, and a change of what is
-- in force must reach each of them, not only the one consumer that runs the publish event's job. A committed write to
-- the headers the bundle is resolved from sends NOTIFY `tariff_change`; each process LISTENs on its own connection and
-- drops its bundle cache and its memo of the published tags. The max-age re-check stays as the backstop.
-- The headers are enough: the rows of a published card cannot change (TAR-01 to TAR-03 answer 409), so a change in
-- force is always a write to one of these four tables (publish, a closed date range, a rounding policy, an insurer
-- switched on or off). A draft edit notifies too; it only costs a re-read.
-- PostgreSQL sends a NOTIFY at commit, once per channel and payload in a transaction, and never for a rollback.

create function tariff.notify_tariff_change() returns trigger language plpgsql as $$
begin
  perform pg_notify('tariff_change', '');
  return null;
end $$;
revoke all on function tariff.notify_tariff_change() from public;
comment on function tariff.notify_tariff_change() is 'Trigger function: sends NOTIFY tariff_change (empty payload), delivered at commit, so every process drops its TAR-04 bundle cache and published-tag memo.';

create trigger trigger_cards_tariff_change after insert or update or delete on tariff.cards
  for each statement execute function tariff.notify_tariff_change();
comment on trigger trigger_cards_tariff_change on tariff.cards is 'TAR-04 behaviour 6: a committed change of rate-card headers notifies every process (NOTIFY tariff_change).';

create trigger trigger_guideline_cards_tariff_change after insert or update or delete on tariff.guideline_cards
  for each statement execute function tariff.notify_tariff_change();
comment on trigger trigger_guideline_cards_tariff_change on tariff.guideline_cards is 'TAR-04 behaviour 6: a committed change of guideline headers notifies every process (NOTIFY tariff_change).';

create trigger trigger_insurer_override_cards_tariff_change after insert or update or delete on tariff.insurer_override_cards
  for each statement execute function tariff.notify_tariff_change();
comment on trigger trigger_insurer_override_cards_tariff_change on tariff.insurer_override_cards is 'TAR-04 behaviour 6: a committed change of insurer override headers notifies every process (NOTIFY tariff_change).';

create trigger trigger_insurers_tariff_change after insert or update or delete on catalog.insurers
  for each statement execute function tariff.notify_tariff_change();
comment on trigger trigger_insurers_tariff_change on catalog.insurers is 'TAR-04 behaviour 6: an insurer switched on or off changes which overrides are in force, so it notifies every process (NOTIFY tariff_change).';
