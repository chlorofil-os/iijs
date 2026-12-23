-- POL-02: the policy module is part of this release. Installed and ready; an administrator switches it on.
select set_config('app.actor_kind', 'system', true);
update platform.module_access set
  installed = array_append(installed, 'policies'), included = array_append(included, 'policies'),
  ready = array_append(ready, 'policies'), revision = revision + 1
  where not 'policies' = any (installed);
