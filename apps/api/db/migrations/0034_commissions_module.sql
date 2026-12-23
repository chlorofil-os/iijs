-- COM-01 to COM-04: commission is part of this release. Installed and ready; an administrator switches it on
-- once finance has entered the tax rates and rules.
select set_config('app.actor_kind', 'system', true);
update platform.module_access set
  installed = array_append(installed, 'commissions'), included = array_append(included, 'commissions'),
  ready = array_append(ready, 'commissions'), revision = revision + 1
  where not 'commissions' = any (installed);
