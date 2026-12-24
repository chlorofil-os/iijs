# 05 — Unified Data Model

Spec of record for the PostgreSQL (16 or later) **domain store** of doc 13 §3: one PostgreSQL schema per bounded context (8 schemas, 45 tables, schema map in section 1; a ninth schema `reporting` with views only is planned, doc 11 §3 M-15; there is no section 10, the number is unused). The ChloroFilOS framework tables (cards, outbox, grants) and `pgboss` live in separate schemas and are referenced by id only, never by FK; the workspace store is schema `workspace` (unit WS-01, doc 19; migration 0012 creates `workspace.workspaces`, owned by `calc_migrator`, `USAGE` for `calc_app` only, FORCE RLS like the domain tables). Table and column names here are normative; the SQL migrations in `apps/api` implement this document. Items marked *(confirm)* are open (see §13 and doc 11).

## 0. Conventions

- **Ids**: `uuid` everywhere. Server-minted ids are UUID v7, generated in the app (PG16 has no `uuidv7()`; the migrations add a `platform.uuid_v7()` SQL fallback). Security-sensitive values (session ids, magic-link tokens, OTP references) are CSPRNG, never `uuid_v7()`. Client-minted ids (UUID v4, from the ChloroFilOS contract) appear only as plain columns, e.g. `source_workspace_card_id`, `client_request_id`. Exception: `audit_log.audit_log_id` is `bigint identity` (sequence `platform.audit_log_sequence`; append order, never referenced). Ids in URLs are these uuids.
- **Types**: `text` + `CHECK` instead of native enums; `timestamptz` for instants, `date` for business dates (policy dates, FY); money `*_amount` `numeric(12,2)`, percentages `*_percent` `numeric(7,3)`; no floats; NOT NULL unless stated; `jsonb` only for engine input/breakdown documents, invoice snapshots, audit field changes and `settings`.
- **FKs**: same type both sides (uuid). Default `ON DELETE RESTRICT`; `CASCADE` only for rows that cannot exist alone (draft rate-card content, `policies.motor`, auth rows). Every FK has a covering index (a CI catalog query asserts it).
- **One schema per context**: each bounded context owns a schema (`iam`, `catalog`, `tariff`, `quotes`, `partners`, `policies`, `commission`, `platform`), a table name never repeats its schema name as a prefix, and every reference in SQL is schema-qualified (`iam.users`). No role relies on `search_path`; `calc_migrator` owns every schema and is the only role with `CREATE` on any of them (or on `public`). Shared helper functions (ids, FY, triggers, session settings) live in `platform`.
- **Naming**: snake_case plural tables, `<singular>_id` FKs, every constraint and index is explicitly named with a type prefix, `pk_`, `fk_`, `uq_`, `ck_`, `ix_`, `ex_`, then table and column or rule (e.g. `ck_policies_period`, `uq_policies_partner_id_insurer_id_insurer_policy_number`, `ex_cards_published_no_overlap`); triggers are `trigger_<table>_<rule>`, constraint triggers `constraint_trigger_<table>_<rule>`, RLS policies `policy_<table>_<who>`; the DDL sketches below show the rules, not the final names (the migrations in `apps/api/db/migrations` are the truth).
- **Columns**: ids `<thing>_id` (primary keys too), timestamps `<event>_at` timestamptz, calendar dates `<event>_on` date, booleans `is_*`/`has_*`, money `*_amount` numeric(12,2) INR, percentages `*_percent` numeric(7,3) 0 to 100, counts `*_count`, status columns `status`, no abbreviations except statutory/standard terms (GST, TDS, PAN, GSTIN, KYC, IFSC, UTR, OTP, TOTP, PIN, IP, CSRF, SHA-256).
- **Comments**: every schema, table, column, function, sequence, trigger, constraint, index and policy carries a COMMENT written in its migration, enforced by `npm run db:check-comments -w apps/api`.
- **Immutability** is enforced twice: `REVOKE UPDATE, DELETE` (or a column-level `GRANT`) for `calc_app`, plus a `platform.forbid_mutation()` trigger. A shared `platform.allow_close_only()` trigger permits one mutation on versioned rows: closing the upper bound of an open `valid_during` (or setting approval columns).
- **Secrets & encryption at rest**: a secret column is named `*_hash` or `*_encrypted`, and nothing else may be. `*_hash` is SHA-256 for tokens with at least 128 bits of entropy and HMAC-SHA-256 with a server pepper for low-entropy values (6-digit OTP, recovery codes, contact targets, PAN). `*_encrypted` stores a key-versioned envelope: the value is encrypted with `AES-256-GCM` under a data key, and the data key is wrapped by a key-encryption key chosen at installation: (a) a symmetric key in a secret manager, KMS or protected host file for minimal installations, or (b) a **public key whose private key lives only in an external KMS/HSM**, so no decrypting key is ever stored on the application or database server (the app asks the KMS to unwrap). Every `*_encrypted` column is one the server must read (PAN for the TDS register, bank account for payout files, masked KYC for operations), so a key held only on a user's device (passkey PRF, hardware key) cannot protect these columns and is not offered for them (`OQ-46`). PostgreSQL has no built-in transparent data encryption: encryption of the database files and backups is a disk or volume control of the host, separate from the field encryption above. Constant-time comparison in the app; a CI catalog test asserts the naming and the grants.
- **Extensions**: `btree_gist` and `pg_trgm` (OQ-53). No `citext` (unique index on `lower(email)`), no `pgcrypto`.
- **Time and dates**: instants (`*_at`) are UTC `timestamptz`; business dates (`*_on`) are IST calendar dates (`date`), written by the application as canonical `YYYY-MM-DD` and never derived from a UTC instant in SQL. **PostgreSQL is required for the full profile. SQLite uses a separate minimal adapter (doc 20 §2)**: the model depends on schemas, row-level security, `daterange` exclusion constraints, partial unique indexes, arrays, `inet`, `RETURNING` and UNLOGGED tables, none of which MySQL or SQLite provide together. The portability rule of `OQ-22` is therefore a rule for **application date logic only**: IST business date, financial year, `reporting_on` and half-open `[start, end)` comparisons are computed in application code or plain SQL comparisons on ISO dates and never depend on the database session time zone (`OQ-45`).
- **Vocabulary** (no crosswalk tables): vehicle classes are the nine calc slugs verbatim, in one reference table. `cover_type` ∈ `comprehensive | liability_only | own_damage_only` for quotes, policies and commission rules (the booking term SATP = `liability_only`, SAOD = `own_damage_only`; the UI may label them SATP and SAOD). Rate tables use `powertrain` (`electric | non_electric | bio_fuel`, or `'-'` where the tariff has no fuel split); policies and rules use `fuel_type` (`petrol | diesel | cng_lpg | electric`); calc-core maps fuel to powertrain.

## 1. ER overview

```mermaid
erDiagram
  users ||--o{ user_roles : has
  users ||--o{ passkeys : registers
  users ||--o{ external_identities : links
  users ||--o| totp : enrols
  users ||--o{ recovery_codes : holds
  users ||--o{ sessions : "signed in as"
  sessions ||--o{ refresh_tokens : rotates
  users ||--o{ consents : grants
  users ||--o{ quotes : owns
  users ||--o| partners : "profile of"
  vehicle_classes ||--o{ quotes : "of"
  cards ||--o{ quotes : "priced with"
  quotes ||--o| subjects : "PII side table"
  cards ||--o{ bands : has
  cards ||--o{ own_damage_rates : has
  cards ||--o{ third_party_amounts : has
  cards ||--o{ parameters : has
  cards ||--o{ tax_rules : has
  guideline_cards ||--o{ guideline_override_rules : defines
  guideline_cards ||--o{ guideline_disclosure_rules : maps
  guideline_cards ||--o{ insurer_override_cards : constrains
  insurers ||--o{ insurer_override_cards : publishes
  insurer_override_cards ||--o{ insurer_own_damage_overrides : overrides
  insurer_override_cards ||--o{ insurer_parameter_overrides : overrides
  guideline_cards ||--o{ quotes : "governed by"
  insurer_override_cards ||--o{ quotes : "priced with"
  partners ||--o| kyc : "KYC data"
  partners ||--o{ tax_profiles : "taxed as"
  partners ||--o{ documents : files
  partners ||--o{ policyholders : serves
  partners ||--o{ policies : books
  policyholders ||--o{ policies : insured
  insurers ||--o{ policies : issues
  policies ||--o| motor : details
  policies ||--o{ documents : files
  quotes ||--o{ documents : "PDF"
  quotes }o--o| policies : "converted to"
  rules ||--o{ entries : applied
  policies ||--o{ entries : earns
  partners ||--o{ entries : owed
  entries ||--o| entries : reverses
  batches ||--o{ items : contains
  entries ||--o| items : "paid in"
  partners ||--o{ batches : receives
```

**Schema map** (the ER diagram above uses bare table names; each is unique across schemas):

| Schema | Context | Tables | Count |
| --- | --- | --- | --- |
| `iam` | Identity and access | `users`, `user_roles`, `consents`, `sessions`, `passkeys`, `external_identities`, `oauth_states` (UNLOGGED), `challenges`, `totp`, `totp_enrolments`, `recovery_codes`, `refresh_tokens`, `method_policies`, `throttles` (UNLOGGED) | 14 |
| `catalog` | Reference lists | `vehicle_classes`, `insurers` | 2 |
| `tariff` | Rate card, regulatory guidelines, insurer overrides | `cards`, `bands`, `own_damage_rates`, `third_party_amounts`, `parameters`, `tax_rules`, `guideline_cards`, `guideline_override_rules`, `guideline_disclosure_rules`, `insurer_override_cards`, `insurer_own_damage_overrides`, `insurer_parameter_overrides` | 12 |
| `quotes` | Quotes | `quotes`, `subjects` | 2 |
| `partners` | Partners and KYC | `partners`, `kyc`, `tax_profiles` | 3 |
| `policies` | Policies | `policies`, `motor`, `policyholders` | 3 |
| `commission` | Commission and payouts | `rules`, `entries`, `batches`, `items`, `tax_rates` | 5 |
| `platform` | Platform | `audit_log`, `documents`, `settings`, `number_sequences` (plus the migration ledger `schema_migrations`, outside the 45) | 4 |

Total **45** tables. `commission.tax_rates` (TDS and commission GST, effective-dated) sits with commission because it prices payouts, not premiums. `platform.documents` is shared by partners, policies, quotes and payout batches, so it lives with the shared services rather than with any one owner. The payout tables stay in `commission`: batches and items exist only to settle commission entries, and a ninth schema would split one ledger.

## 2. Identity and access (14 tables)

Authentication is **passwordless only**: OTP (SMS/WhatsApp), magic link, passkeys (WebAuthn), OAuth/OIDC, TOTP and recovery codes as second factors. No password column, hash or reset flow exists anywhere (S4; S5 holds by construction). Per-role methods, session lifetimes and step-up windows are rows in `iam.method_policies`.

| Table | Key columns | Notes |
| --- | --- | --- |
| `iam.users` | user_id, full_name, mobile_number null, email_address null, `mobile_verified_at` null, `email_verified_at` null, `webauthn_handle` bytea null unique, organisation_name null, state_code null, pin_code null, status (`invited/active/disabled/anonymised`), created_at | `CHECK (mobile_number IS NOT NULL OR email_address IS NOT NULL)`; unique mobile_number, unique `lower(email_address)`. `user_id::text` is the framework principal id. Anonymise in place, keep the row. `webauthn_handle` is 32 random bytes set at the first passkey, never the id or PII. A contact receives OTP or magic links only if verified, except purposes `register` and `invite`, which verify it on consumption. |
| `iam.user_roles` | (user_id, role_name) | role_name CHECK ∈ customer, agent, partner, operations, finance, tariff_admin, super_admin. The permission matrix is code, versioned and tested (doc 04 §8). |
| `iam.passkeys` | see DDL below | Revoked, never deleted. |
| `iam.external_identities` | see DDL below | OAuth/OIDC links. |
| `iam.oauth_states` | **UNLOGGED**. state_hash pk, provider, intent (`login/link`), user_id null, nonce_hash, `code_verifier_encrypted`, binding_hash, expires_at | CHECK TTL ≤ 10 min. Consumed by `DELETE … RETURNING`. |
| `iam.challenges` | challenge_id, delivery_method (`otp_sms/otp_whatsapp/otp_email/magic_link`), purpose (`login/register/link_email/step_up/invite`), user_id null, session_id null, target_hash, secret_hash, binding_hash null, device_id, ip_address inet, attempt_count, max_attempt_count, created_at, expires_at, consumed_at | One table for all four delivery methods (`otp_email` is the optional e-mail code of `OQ-38`). `magic_link AND purpose <> 'invite' ⇒ binding_hash NOT NULL` (an admin-issued invite is opened by the invitee, so there is no requesting browser to bind; see the invite flow); `step_up`/`link_email ⇒ session_id NOT NULL`; `invite ⇒ user_id NOT NULL`. TTL CHECK: OTP 5 min, magic link 10 min, invite 7 days. `CHECK (consumed_at IS NULL OR consumed_at <= expires_at)`. No target in clear: `target_hash` is the keyed hash of the normalised E.164 or lower-case email, so the row holds no PII. Purged 24 h after expiry. |
| `iam.totp` | user_id pk, `secret_encrypted`, confirmed_at null, last_used_counter bigint, created_at | One per user. Counter must strictly increase (replay). Holds confirmed authenticators. |
| `iam.totp_enrolments` | user_id pk, `secret_encrypted`, created_at | An authenticator waiting for its first code; moved to `iam.totp` when confirmed, purged after an hour (migration 0030). |
| `iam.recovery_codes` | recovery_code_id, user_id, `code_hash`, used_at null, created_at | `UNIQUE(user_id, code_hash)`. Ten per batch; regenerate deletes unused rows. `used_at` is the only updatable column, set with `UPDATE … WHERE used_at IS NULL RETURNING`. |
| `iam.sessions` | session_id, user_id, session_kind (`cookie/bearer`), `token_hash` unique, `csrf_token_hash` null, device_id, device_label, user_agent, ip_address inet, created_at, last_seen_at, `idle_expires_at`, `absolute_expires_at`, authentication_methods text[], authentication_level smallint, step_up_at null, revoked_at null, revoked_reason null | Device list (FR-A4). See "Session lifetime" below. |
| `iam.refresh_tokens` | see DDL below | Rotation families with reuse detection. |
| `iam.method_policies` | (policy_scope `role/action`, subject_name) pk, primary_authentication_methods text[], recommended_authentication_methods text[], is_multi_factor_required, second_factor_methods text[], session_max_age interval (absolute), session_idle_max_age interval, step_up_window interval null | Seeded by migration, edited only by super_admin, audited. `is_multi_factor_required ⇒ cardinality(second_factor_methods) > 0`; `session_idle_max_age <= session_max_age`. Rows with policy_scope `action` carry only `step_up_window` and the second-factor columns; session intervals apply to policy_scope `role` rows. |
| `iam.throttles` | **UNLOGGED**. key_hash pk, window_started_at, hit_count | Fixed-window counters, upserted in one statement. Purged hourly. |
| `iam.consents` | consent_id, user_id, purpose, notice_version, granted_at, withdrawn_at | Append-only except withdrawal (DPDP). |

**Session lifetime.** Every session has two expiries. `idle_expires_at` is sliding: each accepted request (the write is throttled to once a minute) sets `last_seen_at = now()` and `idle_expires_at = least(now() + session_idle_max_age, absolute_expires_at)`. `absolute_expires_at` is fixed at creation (`created_at + session_max_age`) and is never extended, not by refresh and not by step-up. A session is valid only if `revoked_at IS NULL AND now() < idle_expires_at`. Cookie sessions keep a fixed `token_hash`. Bearer sessions: `token_hash` is the current 15-minute access token, replaced on each refresh, and a refresh is the activity that slides `idle_expires_at`. Checks on `iam.sessions`: `absolute_expires_at > created_at`; `idle_expires_at <= absolute_expires_at`; `authentication_methods <@ {otp,magic_link,passkey,oauth,totp,recovery}` and `cardinality(authentication_methods) >= 1`; `authentication_level = 2 ⇒ 'passkey' ∈ authentication_methods OR cardinality(authentication_methods) >= 2`; `(revoked_at IS NULL) = (revoked_reason IS NULL)`; `session_kind = 'cookie' ⇒ csrf_token_hash NOT NULL`. `device_id` is a client-held random uuid (cookie), a plain column, not a table.

**Refresh tokens.** Opaque, rotating, 30 days at most and never beyond the session's `absolute_expires_at` (trigger). Each use inserts a child token (`parent_refresh_token_id`) and marks the parent used; reuse of a spent or revoked token revokes the whole family and the session (reason `reuse_detected`), writes `refresh_reuse_detected` and returns 401. There is no grace window; clients serialise refresh.

**Policy resolution.** All roles (`customer`, `agent`, `partner`, `operations`, `finance`, `tariff_admin`, `super_admin`) allow **any** passwordless primary authentication method (`otp_sms`, `otp_whatsapp`, `magic_link`, `passkey`, `oauth`) — role preferences are **UI recommendations only, never hard restrictions** (`OQ-39`). `iam.method_policies` stores per-role `recommended_authentication_methods` (UI ordering/hints), `primary_authentication_methods` (all five enabled by default; still admin-configurable via `super_admin` + audited), `is_multi_factor_required` / `second_factor_methods`, session ages, and `step_up_window`. A user's effective policy is the strictest over their roles (minimum ages, idle and step-up windows, MFA if any role requires it). Defaults *(confirm)*: staff absolute max 12 h, idle max 30 min, `is_multi_factor_required` (passkey with user verification, or TOTP); customer and agent idle 30 d / absolute 90 d; partner idle 8 h / absolute 7 d. Actions `payout_approve`, `rule_approve`, `rate_card_publish`, `user_admin`: `step_up_window` 5 min, second factor required. A step-up sets `iam.sessions.step_up_at`; the route checks `step_up_at > now() - window` (doc 06 §2, doc 08 S14).

**Flows.**

- *Lost factor.* Recovery is a recovery code, another passkey, or an admin-issued `invite` magic link that forces re-enrolment (audited). For finance and staff, OTP or magic link alone never restores access.
- *Magic link.* The emailed URL carries the token in the fragment (`/auth/magic#t=…`), which is not sent to servers and not fetched by mail scanners. The page shows a Continue button and only `POST /auth/magic-link/confirm` consumes the token. Completion requires the `__Host-` cookie nonce set on the requesting browser, matched to `binding_hash`. If it is missing (e.g. an in-app mail browser), the page shows an explicit message to open in the original browser or use the **OTP fallback** (SMS/WhatsApp OTP, or optional 6-digit email OTP code on the same `iam.challenges` flow; no cross-device approval, `OQ-38`). *Invite.* An invite is a `magic_link` challenge with purpose `invite` (7 days, single use, at least 128-bit token, issued by an admin and audited). It has no browser binding, so accepting it does not log in by itself: the invitee must first prove the mobile recorded by the admin (an invite requires one) with an OTP, then enrol a first factor (passkey, or TOTP for staff without a passkey); roles are usable only after that. A forwarded invite email alone therefore cannot take over the account *(confirm)*.
- *OAuth/OIDC.* Authorization code with PKCE (`S256`), `openid email` scopes only, via provider adapters (`Google`, `Microsoft`, etc.). Provider tokens are **not stored**. **Any user** (customer, agent, partner, or staff) may sign in or link via OAuth/OIDC (`OQ-39`; no role-based method block). Linking happens (a) while logged in (`link_method = 'session'`, with fresh step-up for privileged roles) or (b) when the provider adapter can vouch for the address (Google: `email_verified = true`; Microsoft Entra has no `email_verified` claim and its `email` claim is mutable, so email matching is allowed for Entra only for tenants on the allow-list and with the optional `xms_edov` claim true *(confirm)*) and the address equals the verified email of one existing user, or of an `invited` user, which it then activates (`link_method = 'email_match'`); an unlinked identity with no matching user returns the uniform failure (OAuth never auto-creates an uninvited account). Optional company domain/tenant allow-lists (`hd`/`tid`) may be configured in `platform.settings` for staff workspace providers.
- *Rate limits (no Redis).* Per-target and per-IP request limits count `iam.challenges` rows (`(target_hash, created_at)` and `(ip_address, created_at)` indexes). Verify-failure and other counters use `iam.throttles` (key = hash of `kind:ip` or `kind:target_hash`). A new code does not reset the failure count. Both are shared by every node. `iam.challenges` is a logged table and survives a crash; `iam.throttles` and `iam.oauth_states` are UNLOGGED, so they survive a clean restart but are emptied by a crash or a failover and are not replicated: after such an event verify-failure counters restart from zero (the per-challenge `attempt_count` still caps guesses) and in-flight OAuth logins must be restarted.
- *Disable.* A trigger on `users.status → disabled|anonymised` revokes sessions and refresh tokens and sets `revoked_at` on passkeys; anonymise also deletes TOTP, recovery codes, external identities (they hold an email) and open challenges. Every request also joins `users.status = 'active'`, so access ends even if the trigger fails.

**Auth tables DDL.**

```sql
create table iam.passkeys (
  passkey_id uuid primary key,
  user_id uuid not null references iam.users(user_id) on delete cascade,
  credential_id bytea not null unique, public_key bytea not null,        -- COSE key; public, still not granted to readonly
  signature_count bigint not null default 0 check (signature_count >= 0),
  authenticator_transports text[] not null default '{}'
    check (authenticator_transports <@ array['usb','nfc','ble','internal','hybrid','smart-card']),
  authenticator_model_id uuid, is_backup_eligible boolean not null, is_backed_up boolean not null,
  device_name text not null,
  created_at timestamptz not null default now(), last_used_at timestamptz, revoked_at timestamptz,
  constraint ck_passkeys_backed_up_requires_eligible check (is_backup_eligible or not is_backed_up));
create index ix_passkeys_user_id on iam.passkeys (user_id);

-- iam.external_identities (OIDC identity is (iss, sub); provider is our config label)
create table iam.external_identities (
  external_identity_id uuid primary key,
  user_id uuid not null references iam.users(user_id) on delete cascade,
  provider text not null check (provider ~ '^[a-z0-9_-]{2,32}$'),
  issuer text not null, provider_subject text not null,
  linked_email_address text not null check (linked_email_address = lower(linked_email_address)), is_email_verified boolean not null,
  link_method text not null check (link_method in ('session','email_match')),
  linked_at timestamptz not null default now(), last_login_at timestamptz,
  unique (provider, issuer, provider_subject), unique (user_id, provider),
  constraint ck_external_identities_email_match_verified check (link_method <> 'email_match' or is_email_verified));

-- iam.refresh_tokens (token_family_id = refresh_token_id of the first token; session revoke revokes the family in the same tx)
create table iam.refresh_tokens (
  refresh_token_id uuid primary key, token_family_id uuid not null,
  session_id uuid not null references iam.sessions(session_id) on delete cascade,
  parent_refresh_token_id uuid unique references iam.refresh_tokens(refresh_token_id) on delete cascade,   -- one child per parent: no forks
  token_hash text not null unique,
  created_at timestamptz not null default now(), expires_at timestamptz not null,
  used_at timestamptz, revoked_at timestamptz,
  revoked_reason text check (revoked_reason in ('reuse_detected','logout','user_disabled','admin')),
  constraint ck_refresh_tokens_revoked_pair check ((revoked_at is null) = (revoked_reason is null)),
  constraint ck_refresh_tokens_lifetime check (expires_at <= created_at + interval '30 days'));
create unique index uq_refresh_tokens_one_live_per_family on iam.refresh_tokens (token_family_id)
  where used_at is null and revoked_at is null;                                          -- exactly one live token per family
create index ix_refresh_tokens_session_id on iam.refresh_tokens (session_id);  create index ix_refresh_tokens_token_family_id on iam.refresh_tokens (token_family_id);
-- a trigger also requires expires_at <= the session's absolute_expires_at; rotation sets the session's last_seen_at and idle_expires_at (never absolute_expires_at)
-- rotate (one tx): SELECT … WHERE token_hash = $1 FOR UPDATE. If used_at or revoked_at is set => revoke the family
--   (reason reuse_detected), revoke the session, audit refresh_reuse_detected, return 401. Else set used_at and insert the child
--   with parent_refresh_token_id; a concurrent second use of the same parent fails on the unique indexes and is treated as reuse.
--   No grace window: only hashes are stored, so a retried refresh cannot be replayed to the same child. Clients serialise refresh.
```

## 3. Catalog (2 tables)

| Table | Key columns | Notes |
| --- | --- | --- |
| `catalog.vehicle_classes` | vehicle_class_code pk (nine slugs), vehicle_class_label, sort_order | The only seeded lookup. Capability metadata (feature matrix, field schema, steps; doc 03 §3) lives in calc-core as typed code and is served from there by `GET /vehicle-classes/{slug}/schema`; there is no `class_capabilities` table. |
| `catalog.insurers` | insurer_id, slug unique, insurer_name, lines_of_business text[] (CHECK subset of `motor`, `health`, `non_motor`), logo_object_key, aliases text[] (planned), merged_into_insurer_id null (planned), is_active | One admin-configurable master list for motor, health, and non-motor insurers (`OQ-26`). Admins can add, rename, upload logos, configure aliases/merged targets, set `lines_of_business`, and toggle `is_active`; legacy merged insurers stay `is_active = false` for historical policies. |

Vehicle classes (codes): `two-wheeler`, `two-wheeler-pcv`, `private-car`, `pcv-taxi`, `pcv-three-wheeler`, `pcv-bus`, `gcv-three-wheeler`, `gcv-four-wheeler`, `misc-d`. Calculator, booking, and commission are unified on these nine slugs (`OQ-37`, with import alias mapping); distinctions beyond the class live in `vehicle_subtype` (validated per class in the app: `school`/`public`, `scooter`/`bike`, `excavator`/`loader`/`others`, `tractor_with_trailer`/`tractor_without_trailer`) and commission-rule ranges (§8).

## 4. Tariff, regulatory guidelines and insurer overrides (12 tables)

The tariff is an **immutable, effective-dated rate card** (header plus five typed content tables) holding rates, bands, constants and tax rules. Alongside it sit **common regulatory guideline cards** (declaring which components are statutory/locked vs. insurer-overridable within bounds, plus effective-dated disclosure section layouts per vehicle class, such as IRDAI's four-layer structure for private cars and two-wheelers from 2026-12-15) and **per-insurer override cards** (effective-dated per insurer, validated against the active guideline). All three card families share the same `draft | validated | published` lifecycle and freeze triggers; "active" and "retired" are derived from `valid_during`. Publishing a successor with a start date closes the open upper bound of the card it replaces in the same transaction (the one mutation `platform.allow_close_only()` permits).

| Table | Key columns | Notes |
| --- | --- | --- |
| `tariff.cards` | see DDL | Header. One global timeline. |
| `tariff.bands` | (rate_card_id, vehicle_class_code, band_kind age/engine_capacity/power_output/gross_vehicle_weight/seating_capacity, band_code), lower_bound, upper_bound | Maps age and bands to slab codes. Band edges are data; `lower_bound` is inclusive, `upper_bound` exclusive (NULL = open ended), and the unit follows `band_kind`. |
| `tariff.own_damage_rates` | PK (rate_card_id, vehicle_class_code, registration_zone, powertrain, tariff_subclass, vehicle_age_slab, band_code) with `'-'` = not applicable; `rate_percent numeric(7,3)` CHECK 0..100; is_review_required | One row per OD cell. `powertrain` is `'-'` when the tariff does not split by fuel (all OD rates); lookup takes the exact powertrain, then `'-'`. |
| `tariff.third_party_amounts` | PK (rate_card_id, vehicle_class_code, premium_component, powertrain, tariff_subclass, band_code, tenure_years); `component_amount numeric(12,2)` ≥ 0; is_review_required | `premium_component` ∈ basic, per_passenger, …; `powertrain` `'-'` where there is no fuel split (misc-d), same lookup rule. |
| `tariff.parameters` | PK (rate_card_id, vehicle_class_code or `'*'`, parameter_key); `parameter_value numeric(12,3)`; value_unit | The `p.*` constants of doc 03. |
| `tariff.tax_rules` | PK (rate_card_id, vehicle_class_code or `'*'`, premium_line_code or `'*'`); tax_group_code; `rate_percent numeric(7,3)` | Versioned with the card. Engine resolves exact `(class, line)`, then `(class, '*')`, then `('*', line)`, then `('*', '*')`; a complete miss is an error (`MissingTariffError`, `OQ-36`), never a silent default. Makes GCV 12%/5% and PCV-3W 18% (`OQ-03`) data, not code. |
| `tariff.guideline_cards` | guideline_id, guideline_code unique, status (`draft/validated/published`), valid_during daterange, checksum, source_reference, created_by_user_id, approved_by_user_id | Header for the common regulatory guideline config (FR-C7). Exclusion constraint `ex_guideline_cards_published_no_overlap` prevents overlapping published guidelines. |
| `tariff.guideline_override_rules` | PK (guideline_id, vehicle_class_code or `'*'`, target_kind, target_key); mutability (`locked/bounded/overridable`), min_value numeric(12,3) null, max_value numeric(12,3) null, rule_note | Declares what insurers may override per IRDAI rules. `target_kind` ∈ `own_damage_rate`, `od_discount_percent`, `third_party_amount`, `parameter`, `tax_rule`, `capability`. `bounded ⇒ min_value IS NOT NULL OR max_value IS NOT NULL`. |
| `tariff.guideline_disclosure_rules` | PK (guideline_id, vehicle_class_code or `'*'`, premium_line_code or `'*'`); disclosure_section_code, disclosure_section_label, sort_order, is_mandatory, is_option_form_required | Maps breakdown lines to effective-dated disclosure sections (e.g. `OD`/`TP`, or for `two-wheeler` and `private-car` from 2026-12-15 the `IRDAI/CIR/MOT/10/2026` sections `section_1_tp`..`section_4_od`) and marks mandatory vs. optional covers. |
| `tariff.insurer_override_cards` | insurer_override_id, insurer_id FK `catalog.insurers`, override_code unique, guideline_id FK `tariff.guideline_cards`, rounding_policy null, status (`draft/validated/published`), valid_during daterange, checksum, source_reference, created_by_user_id, approved_by_user_id | Per-insurer override card (FR-C5). `EXCLUDE USING gist (insurer_id WITH =, valid_during WITH &&) WHERE (status = 'published')`. Trigger/validation verifies all override rows comply with the referenced published guideline before leaving `draft`. An override is used for a date only while its referenced guideline is the one in force on that date; when a new guideline supersedes it the insurer falls back to the base tariff until an override validated against the new guideline is published. |
| `tariff.insurer_own_damage_overrides` | PK (insurer_override_id, vehicle_class_code, registration_zone, powertrain, tariff_subclass, vehicle_age_slab, band_code) (`'-'` wildcard allowed); override_mode (`rate_percent/discount_percent`), override_value numeric(7,3) | Replaces OD rate or applies an insurer OD discount % over the base rate card, subject to guideline bounds. |
| `tariff.insurer_parameter_overrides` | PK (insurer_override_id, vehicle_class_code or `'*'`, parameter_key); parameter_value numeric(12,3), value_unit | Overrides allowed add-on / rider parameters (e.g. zero-dep % of IDV, optional rider charges) subject to guideline bounds. |

Content tables cascade from `tariff.cards` and are frozen by an `tariff.assert_rate_card_draft()` trigger (`trigger_<table>_draft_only`) once the card leaves `draft`. The checksum is SHA-256 over a canonical serialisation, set at `validated`. Import validation (doc 03 §10) is recomputed on demand, not stored. Rates, bands, constants and tax rules are data, never code constants. Dimensions use `'-'` sentinels (NOT NULL) rather than `NULLS NOT DISTINCT`.

```sql
create table tariff.cards (
  rate_card_id uuid primary key, rate_card_code text not null unique,
  is_ncb_transfer_enabled boolean not null default false, rounding_policy text,
  status text not null default 'draft' check (status in ('draft','validated','published')),
  valid_during daterange, checksum text, source_reference text,
  created_by_user_id uuid not null references iam.users(user_id) on delete restrict,
  approved_by_user_id uuid references iam.users(user_id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint ck_cards_published check (status <> 'published' or
    (valid_during is not null and checksum is not null and approved_by_user_id is not null and approved_by_user_id <> created_by_user_id)),
  constraint ex_cards_published_no_overlap exclude using gist (valid_during with &&) where (status = 'published'));
```

## 5. Quotes (2 tables)

| Table | Key columns | Notes |
| --- | --- | --- |
| `quotes.quotes` | see DDL | Immutable. Created only by `POST /quotes`. |
| `quotes.subjects` | quote_id pk, insured_name, vehicle_registration_number | The only PII for a quote. A retention job deletes rows after 2 years. |

A quote is the server-verified, fully immutable record of doc 13 §4: inputs and line breakdown as `jsonb`, promoted decimal totals, engine version, rate-card id/checksum, regulatory guideline id/checksum, and optional insurer + insurer-override id/checksum. Cards hold `{quoteId, verifiedAt, rateCardChecksum, guidelineChecksum, insurerOverrideChecksum?}` plus cached totals; the domain row is the record. Re-pressing "Get Quotation" on an edited card creates a new quote row with the same `source_workspace_card_id`; the card points at the latest. Copies drop `quoteId`. Comparison needs no table: it is a card of N quote cards. "Soft delete" of history is `quotes.hidden_at`, the one column-granted mutable field. PDFs are `documents` rows with `quote_id`, private and served by signed URL.

```sql
create table quotes.quotes (
  quote_id uuid primary key,
  owner_user_id uuid not null references iam.users(user_id) on delete restrict,
  client_request_id uuid not null, source_workspace_id uuid not null, source_workspace_card_id uuid not null,
  vehicle_class_code text not null references catalog.vehicle_classes(vehicle_class_code) on delete restrict,
  cover_type text not null check (cover_type in ('comprehensive','liability_only','own_damage_only')),
  rate_card_id uuid not null references tariff.cards(rate_card_id) on delete restrict,
  rate_card_checksum text not null,
  guideline_id uuid not null references tariff.guideline_cards(guideline_id) on delete restrict,
  guideline_checksum text not null,
  insurer_id uuid references catalog.insurers(insurer_id) on delete restrict,
  insurer_override_id uuid references tariff.insurer_override_cards(insurer_override_id) on delete restrict,
  insurer_override_checksum text,
  engine_version text not null,
  rounding_policy text not null check (rounding_policy in ('LINE_HALF_UP','END_HALF_UP','WHOLE_RUPEE_HALF_UP')),
  pricing_on date not null,
  calculation_inputs jsonb not null, premium_lines jsonb not null, disclosure_sections jsonb, gst_groups jsonb,
  total_own_damage_amount numeric(12,2) not null, total_third_party_amount numeric(12,2) not null, net_premium_amount numeric(12,2) not null,
  gst_total_amount numeric(12,2) not null, final_premium_amount numeric(12,2) not null,
  hidden_at timestamptz, created_at timestamptz not null default now(),
  unique (owner_user_id, client_request_id),
  constraint ck_quotes_insurer_override_pair check ((insurer_override_id is null) = (insurer_override_checksum is null) and (insurer_override_id is null or insurer_id is not null)),
  constraint ck_quotes_final_premium check (
    quotes.premium_lines_match(premium_lines, rounding_policy, net_premium_amount, gst_total_amount, final_premium_amount)));
create index ix_quotes_owner_user_id_created_at on quotes.quotes (owner_user_id, created_at desc);  create index ix_quotes_source_workspace_id_source_workspace_card_id on quotes.quotes (source_workspace_id, source_workspace_card_id);
```

## 6. Partners and KYC (3 tables)

| Table | Key columns | Notes |
| --- | --- | --- |
| `partners.partners` | partner_id, user_id **unique** not null, partner_code unique (default `lpad(nextval('partners.partner_code_sequence'),6,'0')`), `parent_partner_id` null (self-FK, acyclic), is_solicitation_authorised boolean (default false, OQ-44), partner_type (`sales_person/dealer/advisor`), `is_self_booking_enabled` boolean (default per `platform.settings`), status (`draft/pending_kyc/rejected/active/inactive/suspended/terminated`) | The business identity: a 1:1 profile of a user (ADR-06). Never deleted; code and user are never reused. `parent_partner_id` models an optional virtual reporting hierarchy for internal MIS roll-ups & visualization only (no override commissions, `OQ-23`). `is_self_booking_enabled` + global `platform.settings` toggle control partner MIS booking and quote→policy conversion (`OQ-27`). Status transitions are written to `audit_log` (doc 04 §1.1). One user can be agent and partner (`OQ-27`). |
| `partners.kyc` | partner_id pk, pan_encrypted, pan_hash (not unique), aadhaar_last_four_digits null, bank_account_encrypted, ifsc_code, bank_name, account_holder_name, address fields (address_line_1, address_line_2, city, state_code, pin_code), licence_number, licence_expires_on | Encrypted `bytea` with a key-version prefix. `pan_hash` (HMAC, indexed, deliberately not unique) gives duplicate-PAN detection without decrypting, through `partners.pan_hash_taken_elsewhere()` (§11.4). One bank account per partner. Staff-written only. The full Aadhaar number is never stored (UIDAI permits it only in an Aadhaar Data Vault; the `aadhaar_encrypted` column of migration 0006 is to be dropped, doc 11 §3). |
| `partners.tax_profiles` | tax_profile_id, partner_id, valid_during, tax_category (`individual/company/huf/other`), pan_status (`valid/invalid/missing`; `invalid` includes an inoperative PAN), tds_section, lower_deduction_certificate_number null, lower_deduction_rate_percent null, lower_deduction_valid_during null, lower_deduction_limit_amount null, is_gst_registered, gstin null, state_code | `EXCLUDE (partner_id WITH =, valid_during WITH &&)`. Finance-only writes. `tds_section` is validated against `commission.tax_rates` in the app. |

## 7. Policies (3 tables)

| Table | Key columns | Notes |
| --- | --- | --- |
| `policies.policyholders` | policyholder_id, partner_id, full_name, mobile_number, email_address, postal_address, anonymised_at | `UNIQUE(partner_id, mobile_number)`; `UNIQUE(partner_id, policyholder_id)` (target of the composite FK from `policies`). Anonymise: replace values, mobile_number → `anonymised:<policyholder_id>`. |
| `policies.policies` | policy_id, insurer_id, insurer_policy_number, partner_id, policyholder_id, line_of_business, product null, net_premium_amount, payment_type (`online/cut_and_pay`), policy_start_on, policy_end_on, issued_on null, `reporting_on` generated `coalesce(issued_on, policy_start_on)`, status (`booked/cancelled`), cancelled_on, source_quote_id null, sum_insured_amount null, created_by_user_id | See constraints below. |
| `policies.motor` | policy_id pk (cascade), cover_type, vehicle_class_code, vehicle_subtype null, fuel_type, vehicle_registration_number, vehicle_make, vehicle_model, seat_count, engine_capacity_cc null, own_damage_premium_amount, third_party_premium_amount | Package CHECKs: `liability_only ⇒ own_damage_premium_amount = 0`; `own_damage_only ⇒ third_party_premium_amount = 0`. A deferred constraint trigger asserts `own_damage_premium_amount + third_party_premium_amount = policies.net_premium_amount`. |

`policies` constraints: `UNIQUE(partner_id, insurer_id, insurer_policy_number)` and `UNIQUE(partner_id, policy_id)`; the number is stored `upper(btrim())` by CHECK; `CHECK (policy_end_on > policy_start_on)`; `product` ∈ individual/floater/personal_accident (health) and sfp/cpm/car/ear/wcec (non-motor) by (line_of_business, product) CHECK; composite FK `(partner_id, policyholder_id)` → `policyholders(partner_id, policyholder_id)`. Health and non-motor need no detail table yet (`product` and `sum_insured_amount` suffice). The business rule "one insurer policy number is booked once across all partners" is **not** a global constraint (it would leak other partners' numbers through the duplicate-key error): it is enforced by the app through `policies.policy_number_taken_elsewhere()` (§11), which returns only a boolean; the partner sees a generic rejection and operations get an audit entry and an on-demand duplicate report.

Edits mutate the `policies` row; `audit_log` keeps before/after (non-PII fields). Money never depends on policy history because commission entries snapshot their bases. Endorsement is an edit plus recompute (reversal plus new accrual), logged in `audit_log` with the effective date in `metadata`; there is no endorsement table *(confirm)*. Vehicle registration is kept un-anonymised on `policies.motor` (not identifying once the policyholder is anonymised).

## 8. Commission and payouts (5 tables)

Money is a signed, append-only **`commission.entries` ledger** (`accrual`, `no_rule`, `reversal`, `adjustment`). Each row is a full snapshot with TDS and GST components; registers, statements and clawbacks are sums. `payable_amount = commission_amount + GST − TDS` is a CHECK. Entry settlement status is **derived** (item membership and batch status), never stored, so entries stay truly immutable.

| Table | Key columns | Notes |
| --- | --- | --- |
| `commission.rules` | see DDL | Series of immutable versions; an exclusion constraint forbids overlap within a series. |
| `commission.entries` | see DDL | Signed append-only ledger. |
| `commission.batches` | batch_id, partner_id, period_start_on, period_end_on, status (`draft/approved/paid/reconciled/failed/reversed/cancelled`), created_by_user_id, approved_by_user_id, total_payable_amount, paid_amount, payment_mode, `utr` null, paid_on, invoice_number null (both unique per partner, `(partner_id, utr)` and `(partner_id, invoice_number)`), invoice_financial_year, invoice_snapshot jsonb | `CHECK (approved_by_user_id <> created_by_user_id)`; `CHECK (status NOT IN ('paid','reconciled') OR paid_amount = total_payable_amount)`; paid and reconciled also need `utr` and `paid_on`. `total_payable_amount` is frozen at approval (a trigger checks it equals the sum of the items and enforces the transition map). Transitions go to `audit_log`. The invoice snapshot carries the legal-name snapshot (statutory, exempt from anonymisation), supplier (partner) and recipient (company) blocks and the reverse-charge flag. `invoice_number` is at most 16 characters (CGST Rule 46) from a per-partner series (doc 04 §5). |
| `commission.items` | batch_id, entry_id **unique** | Inserted or deleted only while the batch is `draft` (trigger). Only `settlement_method = 'payout'` entries whose `partner_id` equals the batch's may be added. |
| `commission.tax_rates` | tax_rate_id, tax_kind (`tds/commission_gst`), tax_section, tax_category, `gst_component` (cgst, sgst, igst or - for TDS), is_catch_up_on_threshold, pan_status (`'-'` = n/a), valid_during, rate_percent, annual_threshold_amount null | `EXCLUDE (tax_kind, tax_section, tax_category, gst_component, pan_status WITH =, valid_during WITH &&)`. |

**Versioned tax rules (no hard-coded rates).** TDS and commission-GST rates, section codes and thresholds are rows in `commission.tax_rates`; GST on premium is `tariff.tax_rules` inside the rate card. Nothing is hard-coded in code, docs or seeds beyond placeholder rows marked *(confirm)*. A change of section code is a data change: new rows, new `tax_section` text. The TDS section, rate and threshold, and the GST treatment of agent commission (including reverse charge and who invoices whom, OQ-19), are *(confirm with tax adviser)*; no seed value is authoritative until confirmed.

**Resolution.** Rule dimensions are nullable columns (NULL = any) with ranges for engine size and seats. Matching is one ordered query over generated `scope_rank` (partner 3, partner type 2, default 1) and `specificity_count` (count of non-null dimensions). Ties on the first three keys are a configuration error raised to the admin; no match produces a `no_rule` entry and an alert.

**Corrections.** A post-PAID bounce posts an `adjustment` entry (+) that the next batch pays and the old batch becomes `reversed`; items of a paid batch are never released. A recompute of an unpaid entry is a `reversal` plus a new `accrual`. `cut_and_pay` entries are accrued with full components but `settlement_method = 'cut_and_pay'`, so they are never batched (OQ-21). Per-entry `ON_HOLD` is not stored: a hold is derived from partner status at batch time.

**Numbering.** Invoice numbers are gapless, via `number_sequences` (`UPDATE … RETURNING` in the approval transaction).

```sql
-- commission.rules (NULL dimension = any)
create table commission.rules (
  rule_id uuid primary key, rule_series_id uuid not null, valid_during daterange not null,
  partner_id uuid references partners.partners(partner_id) on delete restrict, partner_type text,
  insurer_id uuid references catalog.insurers(insurer_id) on delete restrict,
  line_of_business text not null check (line_of_business in ('motor','health','non_motor')),
  vehicle_class_code text references catalog.vehicle_classes(vehicle_class_code) on delete restrict,
  vehicle_subtype text, fuel_type text, cover_type text, engine_capacity_cc_range int4range, seat_count_range int4range, vehicle_make text,
  commission_basis text not null check (commission_basis in ('own_damage_third_party','net_premium')),
  own_damage_commission_percent numeric(7,3) not null default 0 check (own_damage_commission_percent between 0 and 100),
  third_party_commission_percent numeric(7,3) not null default 0 check (third_party_commission_percent between 0 and 100),
  net_premium_commission_percent numeric(7,3) not null default 0 check (net_premium_commission_percent between 0 and 100),
  flat_commission_amount numeric(12,2) not null default 0 check (flat_commission_amount >= 0),
  priority smallint not null default 0,
  created_by_user_id uuid not null references iam.users(user_id) on delete restrict,
  approved_by_user_id uuid references iam.users(user_id) on delete restrict, approved_at timestamptz,
  scope_rank smallint generated always as (case when partner_id is not null then 3
     when partner_type is not null then 2 else 1 end) stored,
  specificity_count smallint generated always as ((insurer_id is not null)::int + (vehicle_class_code is not null)::int
     + (vehicle_subtype is not null)::int + (fuel_type is not null)::int + (cover_type is not null)::int
     + (engine_capacity_cc_range is not null)::int + (seat_count_range is not null)::int + (vehicle_make is not null)::int) stored,
  constraint ck_rules_commission_basis check ((commission_basis = 'own_damage_third_party' and line_of_business = 'motor' and net_premium_commission_percent = 0)
     or (commission_basis = 'net_premium' and own_damage_commission_percent = 0 and third_party_commission_percent = 0)),
  constraint ck_rules_scope check (partner_id is null or partner_type is null),
  constraint ck_rules_maker_not_checker check (approved_by_user_id is null or approved_by_user_id <> created_by_user_id),
  constraint ex_rules_series_no_overlap exclude using gist (rule_series_id with =, valid_during with &&));
-- resolve: WHERE approved_at IS NOT NULL AND valid_during @> :date AND line_of_business = :line_of_business
--   AND (partner_id = :p OR (partner_id IS NULL AND (partner_type IS NULL OR partner_type = :ptype)))
--   AND (insurer_id IS NULL OR insurer_id = :i) AND ... (engine_capacity_cc_range @> :cc) ...
--   ORDER BY scope_rank DESC, specificity_count DESC, priority DESC, rule_id DESC LIMIT 2
--   (two rows equal on the first three keys => configuration error raised to admin; none => no_rule entry)

-- commission.entries
create table commission.entries (
  entry_id uuid primary key,
  partner_id uuid not null references partners.partners(partner_id) on delete restrict,
  policy_id uuid,   -- composite FK below keeps the entry on the policy's own partner
  entry_kind text not null check (entry_kind in ('accrual','no_rule','reversal','adjustment')),
  reversed_entry_id uuid unique references commission.entries(entry_id) on delete restrict,
  rule_id uuid references commission.rules(rule_id) on delete restrict,
  settlement_method text not null default 'payout' check (settlement_method in ('payout','cut_and_pay')),
  commission_period_on date not null, financial_year text not null generated always as (platform.financial_year(commission_period_on)) stored,
  posted_on date not null, tax_year text not null generated always as (platform.financial_year(posted_on)) stored,   -- TDS date and bucket (doc 04 §4)
  own_damage_base_amount numeric(12,2) not null, third_party_base_amount numeric(12,2) not null, net_premium_base_amount numeric(12,2) not null,
  commission_amount numeric(12,2) not null,
  cgst_amount numeric(12,2) not null default 0, sgst_amount numeric(12,2) not null default 0,
  igst_amount numeric(12,2) not null default 0,
  tds_section text, tds_rate_percent numeric(7,3) not null default 0, tds_base_amount numeric(12,2) not null default 0,
  tds_amount numeric(12,2) not null default 0, tds_cumulative_before_amount numeric(12,2) not null default 0,
  payable_amount numeric(12,2) not null,
  entry_reason text, created_by_user_id uuid references iam.users(user_id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint ck_entries_payable_amount
    check (payable_amount = commission_amount + cgst_amount + sgst_amount + igst_amount - tds_amount),
  constraint ck_entries_shape check (
    (entry_kind in ('accrual','no_rule') and policy_id is not null and reversed_entry_id is null and commission_amount >= 0)
    or (entry_kind = 'reversal' and reversed_entry_id is not null and commission_amount <= 0)
    or (entry_kind = 'adjustment' and entry_reason is not null and created_by_user_id is not null)),
  constraint ck_entries_no_rule_shape check (entry_kind <> 'no_rule' or (rule_id is null and commission_amount = 0)),
  constraint ck_entries_accrual_rule check (entry_kind <> 'accrual' or rule_id is not null),
  constraint fk_entries_partner_id_policy_id foreign key (partner_id, policy_id)
    references policies.policies (partner_id, policy_id) on delete restrict);   -- MATCH SIMPLE: adjustments with no policy skip it
create index ix_entries_partner_id_commission_period_on on commission.entries (partner_id, commission_period_on);  create index ix_entries_policy_id on commission.entries (policy_id);
```

## 9. Platform (4 tables)

| Table | Notes |
| --- | --- |
| `platform.audit_log` | audit_log_id bigint, occurred_at, actor_user_id, actor_role_name, ip_address inet null, request_id, action_name, entity_type, entity_id, field_changes jsonb (field names for PII fields, never values; non-PII before/after), metadata jsonb. **INSERT-only** (enforced by grants and the `platform.forbid_mutation()` trigger). Indexes `(entity_type, entity_id, audit_log_id)` and `(occurred_at)`. Mandatory across **every state-changing, config/settings, tariff/guideline/override, quote save/hide, policy book/edit/cancel/endorse, partner/KYC, commission/payout/adjustment, role/permission, and auth/security action**. Auth events (entity_type `user` or `session`; `actor_user_id` is NULL for failures, with `metadata.method`, `metadata.reason`, `metadata.target_hash`, never the target or any code): `login_success`, `login_failure`, `otp_requested`, `magic_link_requested`, `magic_link_consumed`, `magic_link_expired` (written by the purge sweep), `factor_added`, `factor_removed`, `passkey_registered`, `passkey_revoked`, `passkey_clone_suspected` (the stored or the received signature count is non-zero and the received one is not greater than the stored one), `oauth_linked`, `oauth_unlinked`, `recovery_code_used`, `session_revoked`, `refresh_reuse_detected`, `step_up`, `user_auth_revoked`, `method_policy_changed`. |
| `platform.settings` | setting_key pk, setting_value jsonb: site config, staff OAuth domain list and the company's legal details (GSTIN, state, SAC). |
| `platform.number_sequences` | (sequence_scope, financial_year) pk, last_issued_number. Gapless invoice numbering. |
| `platform.documents` | document_id, exactly one of partner_id / policy_id / quote_id / batch_id, document_type, version_number, storage_object_key, media_type, size_bytes, content_sha256, virus_scan_status, status, verified_by_user_id, verified_at, rejection_reason, expires_on, uploaded_by_user_id, created_at | Shared by partners, policies, quotes and payout batches; detail below the table. |

`documents(document_id, partner_id | policy_id | quote_id | batch_id, document_type, version_number, storage_object_key, media_type, size_bytes, content_sha256, virus_scan_status, status, verified_by_user_id, verified_at, rejection_reason, expires_on, uploaded_by_user_id, created_at)`. Exactly one owner (`num_nonnulls(...) = 1`); one unique key per owner `(owner, document_type, version_number)` (four plain per-owner UNIQUE constraints; NULL owners never collide, and each doubles as the FK covering index); the current version is the highest. Types: partner `aadhaar`, `pan`, `licence`, `bank_passbook`; policy `current_policy`, `prior_policy`, `rc`, `vehicle_photo`; quote `pdf`; batch `invoice` or `statement`. `status` ∈ pending, verified, rejected. Rows are immutable except column-granted verification fields. Bytes live in private object storage (random keys, signed URLs); the framework's workspace blobs are not used for KYC.

No tables for notifications, imports, jobs, comparisons, devices or personal API tokens: pg-boss and the cards cover the first four; session rows are the device registry (FR-A4) and push subscriptions are the framework's.

## 11. Integrity, RLS and roles

### 11.1 Indexing and integrity

- Hot paths: `policies(partner_id, reporting_on)`, `policies(partner_id, insurer_id, insurer_policy_number)`, `commission.entries(partner_id, commission_period_on)`, `quotes(owner_user_id, created_at desc)`, `users(mobile_number)`, `users(lower(email_address))`; every FK covered; policy columns of RLS predicates are leading index columns.
- Checks: `net_premium_amount >= 0`; `policy_end_on > policy_start_on`; `own_damage_commission_percent, third_party_commission_percent, net_premium_commission_percent BETWEEN 0 AND 100`; maker ≠ checker on rate cards, rules and batches; draft-only edits on rate-card content; the payable identity on entries.
- Encryption: application-level envelope encryption (§0) for PAN and bank account; `pan_hash` for PAN duplicate detection. Aadhaar: last four digits only.
- Retention *(confirm with counsel)*: OTP/challenges 24 h after expiry; quote subjects 2 y; quotes 7 y (a `system` retention job run as `calc_migrator` deletes expired quote rows that no policy references; `calc_app` can never delete them); policy, finance and audit records 10 y (IRDAI record-keeping rules for intermediaries: seven years under the Insurance Brokers Regulations 2018, ten reported for the Maintenance of Information Regulations 2025; the longer is taken until counsel confirms). Security logs (auth events in `audit_log`, application logs) are kept at least one year (DPDP Rules 2025) and are held in India (CERT-In Directions 2022: 180 days). Sessions and refresh rows are purged 90 d after absolute expiry or revocation; throttles after 1 h (defaults, tunable).

### 11.2 Roles

- **`calc_app`**: login; `USAGE` on each schema (never `CREATE`), DML per table, no DDL, no `BYPASSRLS`; UPDATE/DELETE revoked on immutable tables. It is the **trust boundary for the session settings**: after authenticating, the server sets `app.actor_kind`, `app.user_id`, `app.partner_id` with `set_config(…, true)` (transaction-local) at the start of every transaction, never with `set_config(…, false)` or `SET` on a pooled connection. Transaction-local settings revert at commit or rollback, so the next transaction on the same connection finds them unset and every policy returns no rows (tested). Whoever holds the `calc_app` credential can claim any actor kind.
- **`calc_readonly`**: login; `SELECT` only, `USAGE` on the seven schemas that hold readable tables and none on `platform`. No policy keyed on a session setting applies to it (every such policy is `TO calc_app, calc_migrator`), so it cannot widen its view by setting `app.*` itself. It reads through explicit `FOR SELECT TO calc_readonly` policies with fixed predicates (policies named `policy_<table>_readonly`) (`tariff.cards` published only, content tables through a published card, `USING (true)` elsewhere) on tables that hold no PII or secrets: `catalog.vehicle_classes`, `catalog.insurers`, rate tables, `iam.method_policies`, `quotes.quotes`, `partners.partners`, `policies.policies`, `policies.motor`, `commission.rules`, `commission.entries`, `commission.batches`, `commission.items`, `commission.tax_rates`. Column grants omit `*_hash`, `*_encrypted` and the free-text or PII columns of those tables (`policies.motor.vehicle_registration_number`, `quotes.calculation_inputs`, `commission.entries.entry_reason`, `commission.batches.invoice_snapshot`). Every other table (users, user_roles, consents, policyholders, quotes.subjects, partners.kyc, partners.tax_profiles, documents, audit_log, settings, number_sequences, and every `iam` table except `iam.method_policies` and `iam.business_placement`) has neither privilege nor policy, so access is denied. `iam.business_placement` (migration 0023) is one row with no user data; `calc_app` and `calc_readonly` read it before any actor is set to bind the transaction to the business, so like the migration ledger it stays outside RLS. Column grants and policies rather than views: one mechanism, and a new column stays ungranted. CI asserts every `*_hash`/`*_encrypted` column has no readonly grant and no other column carries those suffixes.
- **`calc_migrator`**: owns all eight schemas and `workspace`, DDL only, never used by the server; the only role with `CREATE` on any schema (or on `public`). FORCE applies to it; data migrations set the `system` actor, and the setting-keyed policies are `TO calc_app, calc_migrator` for that reason.
- **`calc_definer`**: NOLOGIN, no `BYPASSRLS`; owns only the SECURITY DEFINER functions below, holds column-level `SELECT` on exactly the columns they read, and one `FOR SELECT TO calc_definer USING (true)` policy per table they read, so FORCE RLS still applies to it everywhere else.

### 11.3 RLS mechanism

Each request transaction starts with `set_config('app.actor_kind', …, true)` and `app.user_id`, `app.partner_id` (derived server-side from the session, never from input). `platform.actor_kind()` returns NULL when unset, so every policy fails closed. Kinds: `staff`, `system` (jobs, migrations: full access), `partner`, `agent` (owner scoped), `authentication` (pre-authentication requests, set only by the auth module, limited to the auth tables below, not `system`).

| Table | partner | agent / customer | staff / system |
| --- | --- | --- | --- |
| `partners.partners`, `partners.kyc`, `partners.tax_profiles`, `policies.policyholders`, `policies.policies`, `policies.motor`, `commission.entries`, `commission.batches`, `commission.items`, `platform.documents` (partner or policy owner) | own `partner_id` (read; write only `policies.policies`/`policies.policyholders`/`policies.motor`/`platform.documents` where the booking permission applies, `WITH CHECK partner_id = own`; never `partners.kyc`) | none | all |
| `platform.documents` with `quote_id` | none | via own quote (`owner_user_id`) | all |
| `quotes.quotes`, `quotes.subjects` | own `owner_user_id` | own `owner_user_id` | all |
| `iam.users`, `iam.consents` | self | self | all |
| `iam.user_roles` | read own | read own | all (write: super_admin via app) |
| `iam.passkeys`, `iam.external_identities`, `iam.totp`, `iam.recovery_codes`, `iam.sessions`, `iam.refresh_tokens` | own `user_id` | own `user_id` | all (revoke, audit) |
| `iam.challenges`, `iam.oauth_states`, `iam.throttles` | none | none | none (`authentication` and `system` only) |
| `iam.method_policies` | read | read | write super_admin via app |
| `commission.rules`, `commission.tax_rates`, `platform.audit_log` | none | none | staff (`platform.audit_log` read: super_admin via app; INSERT open to all) |
| `platform.settings`, `platform.number_sequences` | none (public keys served by the app as `system`) | none | `platform.settings` staff; `platform.number_sequences` system |
| rate and catalog tables | read | read | write |

`FORCE ROW LEVEL SECURITY` is on every table except the migration ledger and `iam.business_placement` (§11.2), and every setting-keyed policy is `TO calc_app, calc_migrator` (migration 0011); `calc_readonly` and `calc_definer` have only fixed policies. `platform.settings` and `platform.number_sequences` follow the table above. Child tables (`policies.motor`, `commission.items`) scope through `EXISTS` on the parent, whose own RLS applies. **RBAC (operations vs finance vs tariff admin) is app-layer** (route × role matrix, doc 04 §8, doc 08 §3) plus DB CHECKs (maker ≠ checker, draft-only edits); RLS covers data scoping only. The `authentication` kind may: read and write `iam.challenges`, `iam.oauth_states`, `iam.throttles`; select, insert and update `iam.sessions` and `iam.refresh_tokens` (look-up by hash, rotation, revocation); select and update `iam.passkeys`, `iam.totp`, `iam.recovery_codes`, `iam.external_identities` (signature count, counters, `used_at`, last login; row policies cannot restrict to a key, the app does); read `iam.users` and `iam.user_roles`; insert `iam.users` with status `invited`/`active` and `iam.user_roles` with role `customer` only (register flow), and update `iam.users` rows in status `invited`/`active` (contact verification, activation); read `iam.method_policies`; insert `platform.audit_log`. Column grants and triggers bound these writes. Once a session exists the request runs as its own kind and sees only own-user rows. Column grants for `calc_app` on mutable auth tables are explicit: sessions (`last_seen_at, idle_expires_at, token_hash, step_up_at, revoked_*`; `absolute_expires_at` is never updatable), passkeys (`signature_count, is_backed_up, last_used_at, device_name, revoked_at`), refresh tokens (`used_at, revoked_*`), challenges (`attempt_count, consumed_at`), recovery codes (`used_at`).

### 11.4 Uniqueness and FK audit under RLS

Unique indexes and FK checks run outside RLS: a duplicate-key or FK error tells a caller that a row they cannot see exists. Rule: a business key that an RLS-scoped writer supplies is unique **per owner**; a cross-owner duplicate check is a SECURITY DEFINER function returning only a boolean. Every UNIQUE/EXCLUDE and every FK that crosses an ownership boundary was checked:

| Constraint | Verdict |
| --- | --- |
| `policies.policies (partner_id, insurer_id, insurer_policy_number)` | Owner-scoped (never global). Cross-partner duplicates are caught by `policy_number_taken_elsewhere()` and answered with a generic rejection, plus an audit entry for operations. A race between two partners can still create a cross-partner duplicate, hence the on-demand duplicate report. |
| `policies.policyholders (partner_id, mobile_number)`, `platform.documents (owner, document_type, version_number)`, `partners.tax_profiles` exclusion, `quotes.quotes (owner_user_id, client_request_id)`, `iam.recovery_codes (user_id, code_hash)`, `iam.external_identities (user_id, provider)` | Owner-scoped. |
| `policies.policies (partner_id, renewal_of_policy_id)` where booked | Owner-scoped; the composite FK `(partner_id, renewal_of_policy_id)` already keeps a renewal within the partner. |
| FK `policies → policyholders`, `commission.entries → policies` | Composite FKs `(partner_id, …)`: a row cannot reference another partner's row, and a hidden target gives the same error as a missing one. `commission.items` gets the same rule by trigger. |
| FK `documents.policy_id / quote_id`, `policies.source_quote_id` | Plain FK, justified: the partner write policy runs first and checks visibility of the parent under the parent's own RLS, so a hidden or missing parent gives the same RLS violation; ids are UUIDs. |
| `partners.kyc.pan_hash` | **Not unique.** PAN is a partner-scoped business key, so uniqueness is not enforced globally (a unique index would leak other partners' PANs through the duplicate-key error if partner self-service KYC is ever added). Duplicates across partners are detected by `partners.pan_hash_taken_elsewhere(in_pan_hash, in_partner_id)`, a SECURITY DEFINER boolean owned by `calc_definer`, EXECUTE for `calc_app` only. |
| `commission.batches (partner_id, utr)` and `(partner_id, invoice_number)` are owner-scoped, not global. `partners.user_id`, `partners.partner_code`, `commission.items.entry_id`, `commission.entries.reversed_entry_id`, `commission.rules` series exclusion, `tariff.cards` exclusion and `rate_card_code`, `insurers.slug` | Global by design; written only by staff/system; `partner_code` comes from a sequence, never from input. |
| `users.mobile_number`, `users.lower(email_address)`, `users.webauthn_handle`, `iam.passkeys.credential_id`, `iam.external_identities (provider, issuer, provider_subject)`, `iam.sessions.token_hash`, `iam.refresh_tokens.token_hash`, `parent_refresh_token_id` and `token_family_id` (one live token per family), `quotes.share_links.token_hash` | Global by necessity (login keys, random credentials). Existence is not disclosed: registration and login return uniform responses, a contact is only claimed after proof of control (purposes `register`/`invite` verify on consumption); credential ids, handles and token hashes are random; a link attempt for an identity bound elsewhere returns the uniform failure. |
| `catalog.vehicle_classes`, `catalog.insurers`, rate tables | Reference data readable by all roles; no hidden rows. |

```sql
-- the only cross-owner existence check; boolean only
create function policies.policy_number_taken_elsewhere(in_insurer_id uuid, in_insurer_policy_number text, in_partner_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp   -- the body is fully schema-qualified
as $$ select exists (select 1 from policies.policies
       where insurer_id = in_insurer_id and insurer_policy_number = upper(btrim(in_insurer_policy_number))
         and partner_id <> in_partner_id) $$;
-- owner: calc_definer (column SELECT on policies(insurer_id, insurer_policy_number, partner_id) only, plus its USING (true) SELECT policy)
revoke all on function policies.policy_number_taken_elsewhere(uuid, text, uuid) from public;
grant execute on function policies.policy_number_taken_elsewhere(uuid, text, uuid) to calc_app;   -- not calc_readonly, not calc_migrator
-- same pattern, same ownership and grants (calc_definer: SELECT (pan_hash, partner_id) on partners.kyc plus a USING (true) policy):
--   partners.pan_hash_taken_elsewhere(in_pan_hash text, in_partner_id uuid) returns boolean
-- the app passes its own partner id from the session; the boolean only refuses the booking generically and writes an audit entry
```

### 11.5 CI

RLS tests per actor kind on every scoped table; a "FK has index" test; `calc_app` cannot UPDATE immutable tables; every SECURITY DEFINER function has a fixed `search_path`, is owned by `calc_definer` and has EXECUTE only for `calc_app`; `calc_readonly` cannot widen its view by setting `app.*` and sees no rows or columns of PII or secret tables; transaction-local settings do not leak across transactions on a pooled connection; no unique index on a table with a partner/owner write policy omits the owner column unless listed in §11.4; the secret-column naming and grants test.

## 12. Decisions

| Decision | Why | Rejected |
| --- | --- | --- |
| `uuid` ids; v7 server-minted, v4 client refs kept as plain columns | Ids appear in cards and URLs, so they must be unguessable and mintable offline; v7 keeps btree locality | `bigserial` (leaks counts, no offline use); ULID text; card-id format (random v4, unique only per workspace) |
| Tariff as typed relational tables, one global immutable card | Money types and CHECKs enforced by the DB; the whole card loads as one checksummed document; reproducible quotes; no jsonb floats | One jsonb blob per card; a wide generic cell table |
| Card status only `draft/validated/published`; active and retired derived from `valid_during` | No transition cron; one exclusion constraint prevents overlap; as-of lookup is a range query | Stored active/retired status (drifts from dates) |
| GST rates and line-to-group rules live inside the card | The engine takes one immutable input; one stamp reproduces a quote | Separate effective-dated tax table (two timelines to join and stamp). Cost: a GST change means cloning a card. |
| Capability metadata and pipeline steps in calc-core code | Steps are code (ADR-02); a DB copy would drift from the engine version | `class_capabilities` table |
| Single `policies` + 1:1 `policies.motor` | Motor attributes drive commission matching and OD/TP checks | Wide nullable table; table-per-type for all three; jsonb detail |
| Commission rule dimensions as nullable columns with ranges for cc and seats | Matching is plain predicates; ranges replace `upto_100cc`-style band codes and `make_group` | A key/value dimension table |
| Specificity as generated columns; tie broken by `priority` then `rule_id`; tie of the first three keys surfaced | Deterministic, indexable, auditable | Scoring in app code; summing ties |
| Commission as a signed append-only entry table, TDS and GST as columns on the entry | Registers, statements and clawbacks are sums; one row is one auditable snapshot | Mutable status per commission row; full double-entry GL (no accounting requirement; a GL export can be derived per entry later) |
| Entry settlement status derived, never stored | Keeps entries truly immutable | `status` column updated in place |
| Payout batch is a state machine; transitions go to `audit_log` | Few states, one actor per transition, maker ≠ checker as a CHECK, `utr` unique | `payout_events`; a payments ledger table |
| Post-PAID bounce posts an `adjustment` entry that the next batch pays; old batch becomes `reversed` | Keeps `commission.items.entry_id` unique and never rewrites items | Releasing items from a paid batch |
| Rule snapshot is the immutable rule row (FK) | Rules never change except closing the series | `rule_snapshot json` |
| One shared `documents` table with an exactly-one-owner CHECK | Same shape (type, versions, scan, verify), real FKs and RLS per owner | Polymorphic `owner_type + owner_id`; two tables |
| PII confined to `users`, `partners.kyc`, `policyholders`, `quotes.subjects` | Anonymise in place; finance rows untouched | PII copies in snapshots (invoices carry a statutory legal-name snapshot, exempt from anonymisation) |
| Virtual reporting hierarchy (`parent_partner_id`, FR-P7/OQ-23) | Nullable acyclic `partners.partners.parent_partner_id` for internal MIS roll-up & visualization only; official policy tagging, commission, TDS & GST stay strictly on the direct partner (no override commission) | Override commission ledgers |
| `audit_log` stores field names, not values, for PII fields | Audit stays outside anonymisation scope | Full before/after jsonb |
| Passwordless only | Doc 12 and S4; S5 disappears; recovery uses another factor, never a knowable secret | Optional password for partners; password as fallback |
| One `iam.challenges` table for `otp_sms`, `otp_whatsapp`, `otp_email`, `magic_link` | Same lifecycle and one throttle query; only `binding_hash` differs | Two near-identical tables; a separate table for the e-mail code |
| Magic link: token in URL fragment, GET never consumes, POST confirm, same-browser cookie nonce; no cross-device approval (`OQ-38`) | Mail scanners prefetch GETs and do not send fragments; same-browser binding stops a forwarded or phished link. In-app mail browsers show an explicit message plus an OTP fallback (SMS/WhatsApp OTP, or optional email OTP on `iam.challenges`) | Consume on GET; cross-device approve flow; link-only with no binding |
| External identity keyed `(provider, issuer, subject)`; link only from a session or a verified-email match; OAuth never creates accounts | Takeover by unverified or recycled email is the classic OAuth attack | Auto-create on first login; link on any email match |
| Provider access and refresh tokens are not stored | Sign-in needs only the verified identity | Store them encrypted (documented future path, `*_encrypted` under the key-version scheme) |
| OAuth state, nonce and PKCE verifier in an UNLOGGED table | Single use by `DELETE … RETURNING`, verifier stays server-side; a crash drops only in-flight logins | Signed cookie; a logged table |
| Rate counters in UNLOGGED `iam.throttles` plus counts over `iam.challenges` | Shared across nodes with no Redis; one upsert per hit | Per-node memory; Redis |
| Cookie and bearer sessions share `iam.sessions`; idle and absolute expiry; refresh tokens in families with `parent_refresh_token_id` unique and one live token per family | One revocation point and device list; the DB itself rejects forks, so reuse is detectable | JWT access tokens (no revocation); a separate family table |
| `iam.method_policies` as a tiny table, strictest role wins | Methods, MFA, session lifetimes and step-up windows reviewable and audited as data | Per-route constants only; per-user MFA flags; a rules engine |
| No `devices` table, no trusted-device MFA skip, no personal API tokens | Session rows are the device registry; docs 02 and 06 name no integration client *(confirm)* | `devices`; `api_tokens` |
| Owner-scoped uniques, composite FKs, one SECURITY DEFINER boolean check | See §11.4 | Global uniques on RLS-hidden rows |

## 13. Open questions taken as defaults *(confirm)*

- OQ-01: **Decided (2026-12-06)** — common regulatory guideline (`tariff.guideline_cards`, `guideline_override_rules`, `guideline_disclosure_rules`) locks statutory items (TP amounts, tax rules, the mandatory owner-driver PA cover) and bounds overridable items, while `tariff.insurer_override_cards` (+ OD/parameter overrides) lets insurers vary OD rates/discounts and add-ons per `insurer_id` with fallback to the base rate card.
- OQ-03: GST group per line is data (`tariff.tax_rules`); tariff seed data lives in specs/reference/tariff-2022-23-seed.json, which keeps the extraction-format keys (`od_rates`, `tp_amounts`, `parameters`, `rate_pct`, `needs_review`, `kind`, ...); the seed runner maps them to the database names *(confirm)*.
- OQ-05: **Decided (2026-12-07)** — user-configurable rounding policy: default `LINE_HALF_UP`; `END_HALF_UP` and `WHOLE_RUPEE_HALF_UP` (the tariff convention) allowed.
- OQ-16: **Decided (2026-12-08)** — `doc 04 §3` matching semantics with the 10 rule dimensions (`NULL` = any, most-specific-wins, `numeric(7,3)` decimals allowed, tie ⇒ error, no match ⇒ `no_rule` + alert).
- OQ-17: **Decided (2026-12-08)** — `net_premium_amount` strictly excludes GST, `OD + TP = net_premium_amount` for motor, and `net_premium` basis applies to total `net_premium_amount` (plus flat amount).
- OQ-18 / OQ-35 / OQ-41: **Decided (2026-12-08), corrected 2026-12-10** — the TDS date is `posted_on` (date of credit) and the bucket is `tax_year`, not the commission period (doc 04 §4). TDS section (`393(1)` from 2026-04-01, `194D` before), rates (`2%/10%/20%`) and threshold (`₹20,000` per tax year) live as data in `commission.tax_rates` *(CA sign-off pre-launch)*, with base = `commission_amount` (excl. GST, incl. flat). `tds_cumulative_before_amount` is the net active FY commission (`SUM(commission_amount)` over prior entries including reversals/adjustments); reversals carry equal-and-opposite negative TDS and reduce FY cumulative for subsequent entries without mutating past rows, with catch-up on crossing controlled by `tax_rates` flag. Statement filing and challans stay external.
- OQ-19 / OQ-43: **Decided (2026-12-08), corrected 2026-12-10** (the partner is the supplier; per-partner invoice series, at most 16 characters) — default partner → company Forward Charge (`is_reverse_charge = false`, GST only when partner is GST-registered; state-based CGST+SGST vs IGST from `commission.tax_rates`), with `is_reverse_charge`, SAC code (default `997161`), and company legal data (`Odisha / 21`, GSTIN, PAN) configurable in `platform.settings` and snapshotted on the batch *(CA sign-off pre-launch)*.
- OQ-21: **Decided (2026-12-08)** — `online` = insurer pays company → payout batch (`settlement_method = 'payout'`); `cut_and_pay` = partner retains commission upfront (`settlement_method = 'cut_and_pay'`), excluded from payout batches while still accruing full commission/GST/TDS and FY TDS cumulative. Admin-configurable in `platform.settings` (global toggle + TDS/clawback offset mode) and per-partner eligibility.
- OQ-22: **Decided (2026-12-08)** — business dates stored as canonical IST `YYYY-MM-DD` (never derived from UTC `created_at`), instants as UTC ISO-8601 `Z`, and application date logic independent of the database session time zone (PostgreSQL full, SQLite minimal, `OQ-45`); default `reporting_on = coalesce(issued_on, policy_start_on)` (configurable basis in `platform.settings`, selectable filters on both).
- OQ-23: **Decided (2026-12-08)** — nullable acyclic `parent_partner_id` on `partners.partners` (admin-toggleable) strictly for internal MIS roll-up reporting & hierarchy visualization; official policy/commission/TDS/GST stay on direct selling partner (no override commission). OQ-27: **Decided (2026-12-08)** — unified user (`ADR-06`, roles `agent` + `partner`, 1:1 partner profile) + `POST /quotes/{id}/convert` (`FR-Q6`) for `operations` and enabled `active` partners, with admin enable/disable globally (`platform.settings`) and per-partner.
- NFR-5 retention *(confirm with counsel)*: see §11.1. DPDP commencement dates, duties and response times are *(confirm with counsel)*; none is asserted here.
- Auth scope (`OQ-39`): **Decided (2026-12-08)** — Any user (all roles) may sign in with any passwordless method (`otp_sms`, `otp_whatsapp`, `magic_link`, `passkey`, `oauth`); role differences are UI recommendations only, not restrictions. Optional provider domain/tenant rules live in `platform.settings`.
- Auth defaults *(confirm)*: OTP 5 min, ≤5 attempts; magic link 10 min, invite 7 d, same browser only; staff session absolute 12 h and idle 30 min; finance step-up window 5 min; refresh 30 d; challenges purged 24 h after expiry.
- No personal API tokens and no devices table until a named integration needs them *(confirm)*.
- Customer de-dup is per partner `(partner_id, mobile)` as in doc 04 §2.1.

## 14. Requirements not satisfied or only partly satisfied

- FR-C1 insurer effective dates and merge/alias history: only `active`.
- FR-P7 override commission: not built (`parent_partner_id` covers internal reporting & hierarchy visualization only, `OQ-23`). Partners with more than one bank account: not supported.
- FR-M3 health and non-motor attributes beyond product and sum insured: a detail table is needed once they exist.
- FR-M5 structured endorsement history: only `audit_log`.
- FR-F3 deposit (challan) and quarterly-statement (Form 140, formerly 26Q) tracking; FR-F10 credit notes for reversed invoices: not modelled. FR-F8 bank upload file: export only.
- Doc 04 §3.5 per-entry `ON_HOLD`: not stored.
- RBAC finer than app code (per-role DB write rights): not in the DB. GUC-based RLS trusts the app wrapper; `SET LOCAL ROLE` per actor kind would be stronger.
