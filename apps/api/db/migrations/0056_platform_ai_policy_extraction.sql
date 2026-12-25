-- 0056_platform_ai_policy_extraction.sql
-- POL-04 policy-extraction, AI-1 (specs/18 "## POL-04" behaviour 1; doc 12 §5, doc 13 §9; OQ-47, OQ-94).
--  * Registers the settings key ai.policy_extraction, so the typed registry of AP-11
--    (apps/api/src/platform/settings/keys.ts) can write it: a boolean, off unless set. POL-04 runs only with it and
--    features.flags.ai_features on, an AP-19 driver and the pdfprep sidecar configured.
--  * The extraction module joins the installed modules, switched off until an administrator enables it (as 0037 does
--    for reporting and renewals). (confirm: whether `ready` should wait for the processing approval of OQ-47; the
--    two flags above hold that approval here)
-- Data rows only: no schema object is created, so no COMMENT is added.

insert into platform.setting_definitions (setting_key, expected_json_type, description) values
  ('ai.policy_extraction', 'boolean', 'AI-1: whether a stored policy file may be read into a booking draft by the configured model (off by default; on only after processing is approved, OQ-47).');

select set_config('app.actor_kind', 'system', true);
update platform.module_access set
  installed = array_append(installed, 'extraction'), included = array_append(included, 'extraction'), ready = array_append(ready, 'extraction'), revision = revision + 1
  where not 'extraction' = any (installed);
