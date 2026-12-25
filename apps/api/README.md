# @calc-v2/api

Database layer for calc-v2 (PostgreSQL 18, one schema per bounded context: `iam`, `catalog`, `tariff`, `quotes`, `partners`, `policies`, `commission`, `platform`). The model is specified in `specs/05-data-model.md`; every SQL reference is schema-qualified (`iam.users`) and no role relies on `search_path`.

- Migrations: `db/migrations/NNNN_*.sql`, plain SQL, forward-only, one transaction per file.
  `npm run db:migrate -w apps/api` (or `npm run migrate` / `./ssmd db:migrate`) applies pending files in order and
  records name + SHA-256 + applied_at in `platform.schema_migrations`. A modified, missing or out-of-order applied file is refused.
- Connection: `MIGRATE_DATABASE_URL` or `DATABASE_URL`. The first run needs a privileged user (extension, roles, schemas,
  ownership); files after `0001` run as `calc_migrator` via `SET LOCAL ROLE`, with `app.actor_kind = 'system'`.
- Role passwords come only from the environment: `CALC_MIGRATOR_PASSWORD`, `CALC_APP_PASSWORD`, `CALC_READONLY_PASSWORD`
  (runner issues `ALTER ROLE ... LOGIN PASSWORD`). Unset means the role stays NOLOGIN. `calc_definer` is always NOLOGIN.
- Comments: every schema, table, column, function, sequence, trigger, constraint, index and policy carries a COMMENT written in its migration; `npm run db:check-comments -w apps/api` fails when one is missing.
- Migration and catalog tests (AP-03): `db/tests/migrations.test.ts`, part of `npm test -w apps/api`. They create a
  throwaway database next to the one `MIGRATE_DATABASE_URL` / `DATABASE_URL` names (that login needs the rights of the
  first migration: CREATE DATABASE, extensions, roles), migrate it from empty, check rerun and refusal, the comments and
  the doc 05 §11.5 catalog rules, then drop it.
- Types: `npm run db:types -w apps/api` regenerates `src/db/types.ts` from the live database (kysely-codegen, the eight context schemas and `workspace`; `DB` keys are schema-qualified, e.g. `"iam.users"`, so queries stay qualified). Do not edit it.
- Type parsers: call `configurePgTypes()` (`src/db/pg-types.ts`) once at start. numeric, int8, timestamptz, timestamp, date
  and interval come back as strings, never JS floats or Dates, and the generated types say `string` to match.
  Money and rates must be handled with a decimal library (decimal.js), not `number`.
- Every request transaction must `set_config('app.actor_kind', ..., true)` (plus `app.user_id`, `app.partner_id`);
  unset means no rows (RLS fails closed).

## Session settings and roles (trust boundary)

- `calc_app` is the trust boundary for `app.actor_kind`, `app.user_id`, `app.partner_id`. The server authenticates first,
  then sets them with `set_config(name, value, true)` (transaction-local) at the start of every transaction, derived from
  the session, never from input. Never use `set_config(..., false)` or `SET` on a pooled connection. Transaction-local
  settings revert at COMMIT/ROLLBACK, so the next transaction on the same connection sees them unset and RLS returns no
  rows. Anyone with the `calc_app` password can claim any actor kind; guard that credential accordingly.
- `calc_readonly` is not subject to the session settings: no policy keyed on them applies to it (migration 0011). It reads
  only explicit fixed-predicate policies on tables without PII or secrets (rate cards published only, catalog, partners,
  policies, commission, payouts), with column grants that omit secret and PII columns. Other tables are access denied.

## Deployment additions

Apply 0021 with an extension-capable provisioning role. Migration 0022 refuses existing commission GST rows unless a reviewed mapping migration is prepared first. Inspect existing rows before deployment. Leave prior tax snapshots unchanged. Drain any legacy partner-owned invoice or statement jobs before activating batch ownership. Regenerate Kysely types after migration and remove the temporary batch declaration once the generated projection includes it.

LLM_DRIVER defaults to off. Set fast and capable model IDs for any enabled driver. The claude driver uses ANTHROPIC_API_KEY. The local and compatible drivers use LLM_PROVIDER_KEY and LLM_BASE_URL, a canonical origin without a path or trailing slash. Local accepts loopback IPs only. Compatible requires HTTPS. Both require the Messages API protocol including streaming support. Extraction stays disabled until a server-side approval and masking callback is registered. Aadhaar uploads require a registered local verifier and remain optional.

The current server still uses PostgreSQL and pg-boss. The SQLite queue and entitlement resolver are separate components for the upcoming storage and routing work. Do not share a database across businesses until tenant enforcement is integrated and verified.

## Dedicated PostgreSQL placement

Migration 0023 creates one business identity. Read it as the provisioning operator with
`select tenant_id, epoch from iam.business_placement`. Set `TENANT_ID` and `PLACEMENT_EPOCH`
for both web and worker. Staging and production require the ID. Development can discover
it from the primary. The initial epoch is 1. Both pools must match the active placement.
Preserve the original Host at the proxy and set PUBLIC_ORIGIN to that exact origin.
This process supports only DATABASE_DRIVER=postgres and TENANCY_MODE=dedicated.
