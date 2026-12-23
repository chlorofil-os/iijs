-- PRT-01: the partner module is part of this release. It is installed and ready, and stays off until an
-- administrator switches it on. The revision moves so open sessions re-read their capabilities.
select set_config('app.actor_kind', 'system', true);
update platform.module_access set
  installed = array_append(installed, 'partners'), included = array_append(included, 'partners'),
  ready = array_append(ready, 'partners'), revision = revision + 1
  where not 'partners' = any (installed);
