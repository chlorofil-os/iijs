-- RPT-01 and POL-05: reports and renewal reminders join the installed modules, switched off until an administrator enables them.
select set_config('app.actor_kind', 'system', true);
update platform.module_access set
  installed = array_append(installed, 'reporting'), included = array_append(included, 'reporting'), ready = array_append(ready, 'reporting'), revision = revision + 1
  where not 'reporting' = any (installed);
update platform.module_access set
  installed = array_append(installed, 'renewals'), included = array_append(included, 'renewals'), ready = array_append(ready, 'renewals'), revision = revision + 1
  where not 'renewals' = any (installed);
