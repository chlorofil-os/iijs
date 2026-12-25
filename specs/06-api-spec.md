# 06 — API Specification (`/api/v1`)

Source of truth will be an OpenAPI 3.1 file (3.1 rather than 3.2 until the lint, type-generation and Schemathesis tools all read 3.2) generated from this document (`contract-domain/openapi.yaml`, doc 13 §6 Surface B). This is the domain API consumed by the ChloroFilOS React PWA; the ChloroFilOS contract (sync, share, activity, notifications) is a separate surface behind the same auth/session (doc 13).

## 1. Conventions

Additional target surfaces are defined in docs [23](23-tenancy.md), [24](24-billing.md), [25](25-entitlements.md) and [26](26-branding.md). Control routes are separate from tenant APIs. Prefix tenant routes with /api/v1.

| Topic | Rule |
| --- | --- |
| Base | `https://<host>/api/v1`, JSON, UTF-8, ISO-8601 dates (`YYYY-MM-DD`), timestamps in UTC `Z` |
| Auth | Passwordless only (doc 05 §2). PWA: httpOnly `__Host-` session cookie + CSRF token, shared with the ChloroFilOS contract. Non-browser clients: `Authorization: Bearer <access_token>` (15 min), refresh via `/auth/refresh` (opaque, rotating, 30 d, reuse revokes the session). Every session has an idle and an absolute expiry; expiry returns `401` |
| Errors | RFC 9457 (which replaced RFC 7807) `application/problem+json`: `{type,title,status,detail,code,errors{field:[msg]},request_id}`; real HTTP statuses (never 200 for failures) |
| Money | strings with 2 dp (`"8634.95"`), never floats; currency INR implicit |
| Pagination | `?page[size]=25&page[after]=<cursor>` → `{data,meta{next,total?}}` |
| Filtering | `?filter[field]=...&sort=-created_at` |
| Idempotency | Every create that must not repeat is made idempotent by a business key in the database, not by a key store: quotes by `(owner_user_id, client_request_id)`, policies by `(partner_id, insurer_id, insurer_policy_number)`, payout batch items by the unique `entry_id`, payments by `(partner_id, utr)`. The `Idempotency-Key` header is accepted and, for `POST /quotes`, is the `client_request_id`; there is no table of keys (doc 05) |
| Rate limits | per IP+target (`iam.challenges` counts, `iam.throttles` counters); `429` with `Retry-After`; challenge endpoints stricter (see §2); a resend does not reset the failure count |
| Versioning | `/v1`; additive changes only; `Deprecation`/`Sunset` headers |
| IDs | UUIDs (v7, doc 05 §0) in URLs, never autoincrement ids |
| Localisation | Full i18n/l10n support (`Accept-Language`, externalised error/disclosure keys, locale-aware formatting); English (`en`) shipped first, additional locales (`hi`, `or`, …) added via translation bundles (`OQ-31`) |

## 2. Auth & identity

Passwordless: no endpoint accepts or resets a password. Challenge endpoints give the same response for known and unknown targets (no enumeration). Secrets (codes, tokens, TOTP secret) are never returned except where stated, and are stored hashed or encrypted (doc 05 §0). Successful login endpoints return a session (cookie, or `{access_token, refresh_token, expires_in, user, is_new, auth_level}` for bearer clients), plus `second_factor_required`, true when the role policy asks for a second factor the session does not have yet. A role with `is_multi_factor_required` gets `auth_level 1` (API field; stored as `iam.sessions.authentication_level`) from its primary method and may call only the second-factor endpoints until a second factor lifts it to `2`.

**Sign-in** ("session" in the Auth column of every table below means the cookie session, or the bearer access token of a non-browser client; §1)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/auth/otp/request` | none | `{mobile | email, channel: sms|whatsapp|email, purpose: login|register}` (`email` is the optional fallback of `OQ-38`: off unless enabled in settings, primary sign-in only, never a second factor or step-up) → `202 {challenge_id, resend_after}`. **Never returns the OTP.** Limits: 3/10 min/mobile, 10/h/IP |
| POST | `/auth/otp/verify` | none | `{challenge_id, code, mobile?, full_name?}` → session; `purpose=register` needs `mobile` and `full_name`, since the challenge holds only a hash of the contact *(confirm)*; ≤5 attempts, 5 min expiry, code hashed at rest (the same limits for the SMS, WhatsApp and e-mail code). `purpose=register` verifies the mobile on consumption |
| POST | `/auth/magic-link/request` | none | `{email, purpose: login|link_email}` → `202` (uniform). Sets a `__Host-` nonce cookie on this browser; the emailed URL is `/auth/magic#t=<token>` (fragment, 10 min). `link_email` needs a session |
| POST | `/auth/magic-link/confirm` | none | `{token}` + the nonce cookie → session. The page behind the link shows a Continue button; a GET never consumes the token. Missing cookie → `409 same_browser_required` with an OTP fallback hint. Also accepts purpose `invite` tokens (see `/auth/invite/accept`) |
| POST | `/auth/passkeys/authenticate/options` | none | `{identifier?}` → WebAuthn request options (discoverable credentials allowed). The random challenge is kept server-side for 5 minutes, single use, bound to the browser by a `__Host-` cookie (stored hashed in the UNLOGGED `iam.oauth_states`-style state table *(confirm: reuse of that table or a column set of its own, M-11)*) |
| POST | `/auth/passkeys/authenticate/verify` | none | `{assertion}` → session; checks `signature_count` when the stored or the received value is non-zero (WebAuthn Level 3 §7.2): a received count not greater than the stored one is audited as `passkey_clone_suspected` and the sign-in is refused with the uniform failure until an admin reviews the passkey *(confirm)*; otherwise the received count is stored |
| GET | `/auth/oauth/{provider}/start?intent=login` | none | `302` to the provider (authorization code + PKCE S256, `state`, `nonce`, `openid email` only); state stored server-side, single use, 10 min |
| GET | `/auth/oauth/{provider}/callback` | none | `?code&state` → session, or the uniform failure. OAuth never creates an account: an unlinked identity with no matching invited user fails |
| POST | `/auth/invite/accept` | token | `{token}` (invite magic link, 7 d, single use) → `202 {challenge_id, resend_after, mobile_hint}`, then OTP to the recorded mobile, then first-factor enrolment; no password is set |
| POST | `/auth/refresh` | refresh | rotate tokens. A spent or revoked token → `401` and the whole family and session are revoked (`refresh_reuse_detected`) |
| POST | `/auth/logout` | session | revoke current (and `?all=true`) |

**Factors and recovery** (session required; privileged roles need a fresh step-up)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/auth/passkeys/register/options` | WebAuthn creation options for the signed-in user |
| POST | `/auth/passkeys/register/verify` | `{attestation, device_name}` → passkey stored (`passkey_registered`) |
| GET | `/auth/passkeys` | own passkeys (id, device_name, created_at, last_used_at; never keys) |
| DELETE | `/auth/passkeys/{id}` | revoke (never deleted); blocked if it is the last usable factor |
| POST | `/auth/oauth/{provider}/link` | `→ {authorization_url}` starts a link (`intent=link`); the callback completes it (`link_method=session`), audited and notified |
| DELETE | `/auth/oauth/{provider}` | unlink; blocked if it is the last usable factor |
| POST | `/auth/totp/enrol` | `→ {otpauth_uri}` shown once; the secret is stored encrypted and unconfirmed |
| POST | `/auth/totp/verify` | `{code}` confirms enrolment, or satisfies the second factor (raises `auth_level` to 2); the counter must increase |
| DELETE | `/auth/totp` | remove (step-up) |
| POST | `/auth/recovery-codes` | `→ {codes}` regenerate: ten codes returned **once**, unused older codes deleted (step-up) |
| POST | `/auth/recovery-codes/verify` | `{code}` as second factor or lost-factor recovery; one use per code (`recovery_code_used`). For staff, OTP or magic link alone never restores access |

**Sessions and step-up:**

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/auth/sessions` | own sessions as the device list: id, device_label, user_agent, ip (columns `session_id`, `ip_address`), created_at, last_seen_at, `idle_expires_at`, `absolute_expires_at`, `current` |
| DELETE | `/auth/sessions/{id}` | revoke one session (and its refresh family) |
| POST | `/auth/step-up/request` | `{action, method: otp_sms|otp_whatsapp|magic_link}` → `202 {challenge_id}` (the e-mail code is never a step-up method); TOTP step-up needs no request; a passkey step-up takes its WebAuthn options from `/auth/passkeys/authenticate/options` |
| POST | `/auth/step-up/verify` | `{action, method, challenge_id?, code|assertion}` → `{step_up_until}`; sets `iam.sessions.step_up_at`. At `auth_level 1` a TOTP proof also raises the session and answers the new session. Window and second factor come from `iam.method_policies` (5 min for `payout_approve` (which also covers recording the payment), `rule_approve`, `rate_card_publish`, `user_admin`). A route that needs it answers `403 step_up_required` with `{action}` |

**Profile:**

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET/PATCH | `/me` | session | profile (name, org, state, pin code; columns `full_name`, `organisation_name`, `state_code`, `pin_code`), roles, effective auth policy and enrolled factors |
| DELETE | `/me` | session | account deletion/anonymisation (DPDP): disables the user, revokes sessions, refresh tokens and passkeys, deletes TOTP, recovery codes, external identities; partners subject to statutory retention |
| GET | `/me/capabilities` | session | Effective modules and revision for the current business. |
| GET | `/settings/modules` | super_admin | Configured and effective modules with revision. |
| PATCH | `/settings/modules` | super_admin + step-up | Supply revision, reason and changes. Preview returns affected modules without applying them. Stale revisions return 409. |
| GET | `/app-config` | none | `{min_client_version, force_reload, banner_url, site_name, theme_color, background_color, logo_url, icon_urls, support, grievance_officer, irdai_license, terms_url, privacy_url, notice_version, email_otp_enabled}` from `platform.settings` (`OQ-30`); dynamic `manifest.webmanifest` reads the same settings; tax rates are server-side only |

Web-push subscriptions belong to the ChloroFilOS contract (doc 13), not to this API; there is no `/me/devices`. Auth events (`login_success`, `login_failure`, `otp_requested`, `magic_link_*`, `factor_added`, `factor_removed`, `passkey_*`, `oauth_*`, `recovery_code_used`, `session_revoked`, `refresh_reuse_detected`, `step_up`) go to `audit_log` (doc 05 §9).

**Auth problem codes** (problem `code` extension member): `invalid_credentials` (uniform failure for every sign-in method), `challenge_expired`, `too_many_attempts` (429), `same_browser_required`, `step_up_required`, `second_factor_required`, `session_expired`, `refresh_reuse_detected`, `last_factor` (cannot remove the last usable factor).

## 3. Catalog & tariff metadata

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/insurers` | active insurers (id, name, slug, logo_url, `lobs`; columns `insurer_id`, `insurer_name`, `lines_of_business`) |
| GET | `/vehicle-classes` | the nine classes: `code` (slug), `label`, `sort` (columns `vehicle_class_code`, `vehicle_class_label`, `sort_order`) |
| GET | `/vehicle-classes/{slug}/schema` | capability schema (doc 03 §3) incl. field defs, options, limits, dependencies, defaults — `ETag`, cacheable (client caches in IndexedDB) |
| GET | `/lookups/{set}` | zones, fuels, NCB options, loading options, cover types, document types, states (+TIN); served from calc-core and code constants, not from tables |
| GET | `/rate-cards` (staff) | list/status; `GET /rate-cards/{id}`; `GET /rate-cards/published?on=` (the published card whose `valid_during` contains the IST date; default today) |
| GET | `/tariff/bundle?on=` | any signed-in user: the published rate card, the published regulatory guideline (`override_rules`, `disclosure_rules`) and the published insurer override cards valid on the IST date (default today), as one document for the client preview (`ETag` = hash of the three checksums; IndexedDB-cached). This is the only tariff read the client needs |

## 4. Calculation & quotes

The bundle includes `ncb_transfer_enabled`, `rate_card_rounding` and `insurer_rounding` keyed by applicable insurer ID (OQ-48, OQ-49). Omit `inputs.ncb_transfer` unless the published card permits it on an eligible new vehicle. Each comparison column may specify `rounding`, overriding the shared request choice. The insurer and rate-card defaults then apply in order (doc 03 §6). Saved quotes preserve `rounding_policy`, the signed adjustment line when needed and the GST groups. Earlier quotes may have the GST total alone.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/quotes/calculate` | session | Stateless calculation. Body: `{vehicle_class, policy_variant, insurer_id?, as_of?, rounding?, inputs{…}}` (`policy_variant` is the engine input of doc 03 §2; it is stored as `quotes.cover_type`, same value set; `vehicle_class` is stored as `vehicle_class_code`, `as_of` as `pricing_on`) → `200 {meta, inputs, lines[], totals}` incl. `disclosure_sections[]` (doc 03 §8). Not persisted |
| POST | `/quotes` | session | Persist (recalculates server-side; client totals ignored): `{…same, client_request_id, source_workspace_id, source_card_id, insured_name, vehicle_no}` (stored as `source_workspace_card_id`, `quotes.subjects.insured_name`, `quotes.subjects.vehicle_registration_number`) → `201 {id, rate_card_id, rate_card_checksum, guideline_id, insurer_id?, insurer_override_id?, engine_version, rounding_policy, lines[], total_od, total_tp, disclosure_sections[], net_premium, gst_total, final_premium, pdf:{status}}`, money as 2-dp strings (stored as `quote_id`, `premium_lines`, `total_own_damage_amount`, `total_third_party_amount`, `net_premium_amount`, `gst_total_amount`, `final_premium_amount`). A repeat of `(owner, client_request_id)` returns the original quote (idempotent) |
| GET | `/quotes` | session | own list (staff: all; hidden quotes excluded) with filters `vehicle_class, cover_type, from, to, q` |
| GET | `/quotes/{id}` | session | full snapshot (lines, meta) |
| GET | `/quotes/{id}/pdf` | session | `200 {url (signed, 10 min), expires_at}`, `202` while generating, or `409 pdf_failed` when it could not be made; staff may open the PDF of any quote |
| GET | `/quotes/verify?t=` | none (optional, `OQ-33`) | Signed non-PII verification endpoint for Quote PDF QR when enabled in `platform.settings` → `{valid, expired, quote_date, valid_until, vehicle_class, rate_card_checksum, final_premium}` (never PII) |
| POST | `/quotes/{id}/share` | session | `{channel: whatsapp|email, to}` → deep link / send. The message carries a share link to the quote (ChloroFilOS L4 link token, viewer role, doc 13 §2), not the 10-minute signed PDF URL; the recipient opens the quote and downloads the PDF from there. The link lasts `expires_in_days`, by default and at most what the setting `quotes.share_links` says; `GET /quotes/{id}/shares` lists the live links and `DELETE /quotes/{id}/shares/{share}` ends one |
| POST | `/quotes/{id}/convert` | session (operations/partner) | prefill a policy booking from the quote (FR-Q6); the booking sets `policies.source_quote_id` |
| DELETE | `/quotes/{id}` | session | hide from history (`hidden_at`); the quote row is immutable and is never deleted |
| POST | `/comparisons/calculate` | session | `{vehicle_class, policy_variant, inputs, columns[2..4]}` (each column may specify `insurer_id` and per-column cover/add-on overrides) → results per column (`pricing_source`: `insurer_override` or `base_tariff`) — not persisted. A column that fails validation returns its own problem object in place of a result; the other columns are still returned. A comparison has no table: it is a card of N quote cards, each saved through `POST /quotes` |

**Request example** (PCV-3W):

```json
{ "vehicle_class":"pcv-three-wheeler","policy_variant":"comprehensive",
  "inputs":{"zone":"C","fuel":"non-ev","vehicle_age":2,"subclass":"upto6",
            "insured_value":"100000","ncb_pct":25,"imt23":true,
            "passenger_cover":{"count":3},"ll_employees":1} }
```

**Validation errors** use field keys from the capability schema, e.g. `inputs.zone: "Zone C is not available for two-wheeler"`.

## 5. Partners (MIS)

| Method | Path | Roles | Purpose |
| --- | --- | --- | --- |
| GET/POST | `/partners` | operations | list/create (creates an `invited` user and sends the invite, §2) |
| GET/PATCH | `/partners/{id}` | operations; partner self for allowed fields | profile |
| POST | `/partners/{id}/status` | operations | `{to, reason}` state machine (doc 04 §1.1); the transition is written to `audit_log` |
| GET/POST | `/partners/{id}/documents` | operations/partner(own) | KYC upload (multipart; type/size/MIME enforced) |
| POST | `/partners/{id}/documents/{doc}/verify` | operations | verify/reject |
| GET/PUT | `/partners/{id}/kyc` (PAN, Aadhaar, bank, address, licence; masked on read), `/tax-profile` (`partners.tax_profiles`: category, PAN status, TDS section, GST registration) | operations (kyc) / finance (tax-profile) | KYC fields are encrypted at rest; a duplicate PAN returns a generic validation error; a partner with no KYC yet reads `200` with `kyc: null` and its gates, `404` only for an unknown partner (OQ-96) |
| POST | `/partners/{id}/invite` | operations | issue a new invite magic link (revokes the old one; audited) |
| GET | `/partners/{id}/statement?from&to&format=json|xlsx|csv|pdf` | operations/finance/partner(own) | sums over `commission.entries` (commission, GST, TDS, payable as 2-dp strings) and payout batches; CSV/XLSX hold the entries of the period; the PDF (up to 2 000 entries) is printed by the worker for the request and not kept, `503` `pdf_not_ready` after 25 s (OQ-76). The invoice PDF is `/payout-batches/{id}/invoice` |

## 6. Policies (MIS)

| Method | Path | Roles | Purpose |
| --- | --- | --- | --- |
| GET | `/policies` | operations/finance; partner (scoped) | list w/ pagination; filters `partner, insurer, lob, vehicle_class, cover_type, status, report_from/to, start_from/to, q` (`reporting_on = coalesce(issued_on, policy_start_on)`) |
| POST | `/policies` | operations; partner (own if enabled) | book (doc 04 §2.2); money as 2-dp strings. `partner_id` taken from the session for partners. A policy number already booked by another partner is refused with the generic `booking_rejected` (no cause shown; operations are alerted via `audit_log`) |
| GET/PATCH | `/policies/{id}` | role-scoped | detail / correction (audited) |
| POST | `/policies/{id}/cancel`, `/endorse` | operations | with effective date; commission follows as reversal + new accrual (doc 04 §3.5) |
| GET/POST | `/policies/{id}/documents` | role-scoped | `current_policy`, `prior_policy`, `rc`, `vehicle_photo` (rows of `documents`, versioned) |
| GET/POST | `/policies/import` (`?dry_run=true|false`, dry run by default) | operations | GET: the CSV template; POST: multipart CSV/XLSX → `202 {job_id, rows}`; `GET /import-jobs/{id}` (state and row errors report, kept 30 days) |
| POST | `/extract/policy` | operations; partner (own if booking enabled) | `{document_id}` of a policy file already stored through `POST /policies/{id}/documents` (`current_policy` or `prior_policy`) and scanned clean → `202 {job_id}`; the job result, read from `GET /extract/policy/{id}`, is a booking **draft** with per-field confidence (AI-1, doc 13 §9). Nothing is booked: the user confirms the draft through `POST /policies`, which applies every booking rule. Off by default: `403 feature_disabled`; a file not scanned clean `409 document_not_scanned` *(confirm: a multipart upload needs an owner for the file, OQ-94)* |
| GET | `/extract/policy/{id}` | the user who started it | `{state: pending}` or `{state: completed, draft}`, kept 24 hours; a job that ended without a draft answers `502 extraction_failed` (the reader or the model failed) or `403 feature_disabled` *(confirm: replaces the shared `/import-jobs/{id}`, OQ-94)* |
| GET | `/policies/export?…` | role-scoped | server XLSX/CSV (`format` `xlsx`, the default, or `csv`) of the policies the filters of `GET /policies` choose, newest first, with partner code, insurer and customer by name; at most 50 000 (`422`); audited (RPT-01, OQ-79) |
| GET | `/policyholders`, `/policyholders/{id}` | role-scoped | own partner's policyholders (de-dup `(partner_id, mobile_number)`) |

## 7. Finance

| Method | Path | Roles | Purpose |
| --- | --- | --- | --- |
| GET/POST | `/commission-rules` | finance/operations | list/create a new version in a `rule_series_id` with `valid_during` (dimensions: partner or partner type, insurer, lob, vehicle class, subtype, fuel, cover type, cc and seat ranges, make) |
| POST | `/commission-rules/{id}/approve` | finance | maker ≠ checker (CHECK); requires step-up (`rule_approve`) |
| POST | `/commission-rules/resolve` | operations | dry run: `{policy_id}` → winning rule, `scope_rank`, `specificity_count`, candidates; a tie on the first three keys is answered as `tie` with both rules. Resolving by attributes without a policy is not served *(confirm)* |
| GET | `/commission-entries` | finance; partner(own) | ledger rows, filters: `partner`, `policy`, `kind` (`accrual|no_rule|reversal|adjustment`), `fy` (on column `financial_year`), derived `state` (`unbatched|in_batch|paid|reversed`); amounts as 2-dp strings. Filters on `settlement_method` and on the period are not served *(confirm)* |
| POST | `/commission-entries/{id}/recompute` | finance | posts a `reversal` of the entry and a new `accrual`; entries are never updated |
| POST | `/commission-entries/adjustments` | finance | `{partner_id, amount, reason}` (stored as `commission_amount`, `entry_reason`) → `adjustment` entry (reason required, creator recorded) |
| GET | `/commission-recoverables` | finance; partner(own) | what cut and pay left a partner owing (doc 18 COM-04 rule 2, OQ-72): partner code, kind, mode, signed amount, derived state (`receivable|settled|unbatched|in_batch|recovered`); filter `partner` |
| POST | `/commission-recoverables/{id}/settle` | finance | `{settled_on, reference}`: a receivable settled outside the payouts, once; an offset is settled by its payout (409) *(confirm)* |
| GET/POST | `/renewals`, `/renewals/totals`, `/renewals/{id}`, `/renewals/{id}/quote`, `/lost`, `/reopen` | operations, finance (read), partner(own) | policies that end, their state and the decisions about them (doc 18 POL-05) |
| GET/POST | `/payout-batches`, `GET /payout-batches/{id}` (with the frozen invoice and the entries) | operations, finance | create from `{partner_id, period_from, period_to}` (stored as `period_start_on`, `period_end_on`; `draft`); only the partner's unbatched `settlement_method=payout` entries are added |
| POST | `/payout-batches/{id}/approve` | finance (≠ creator) | requires step-up (`payout_approve`); freezes `total_payable_amount`, assigns the gapless invoice number and stores `invoice_snapshot` |
| POST | `/payout-batches/{id}/reference` | finance | `{reference, paid_on}`: the reference of the payment made in another system; settles the payout; requires step-up |
| POST | `/payout-batches/{id}/clear-reference` | finance | `{reason}`: opens a settled payout again; requires step-up |
| POST | `/payout-batches/{id}/cancel` | finance | `{reason}`; draft only, its entries go back to waiting |
| GET/POST | `/tax-rates` | finance (create: maker ≠ checker, step-up `rule_approve`) | `commission.tax_rates` rows (TDS and commission GST): list, add a new effective-dated row, close an open row (`POST /tax-rates/{id}/close` `{valid_to}`); never edited in place |
| GET | `/payout-batches/{id}/export?format=xlsx|csv` | finance | |
| GET | `/payout-batches/{id}/invoice` | finance/partner(own) | the commission invoice rendered from `invoice_snapshot` (PDF, signed URL); there is no separate invoice resource |
| GET | `/reports/{name}` | role-scoped | `?from&to&format=json|xlsx|csv`: `business-summary`, `commission-register`, `tds-register`, `gst-register`, `kyc-expiry`, `renewals-due`, `quote-funnel`, `duplicate-policies` (read through `calc_readonly` views or `system` reads, RLS applied) |

## 8. Admin

| Method | Path | Roles | Purpose |
| --- | --- | --- | --- |
| GET/POST/PATCH | `/users`, `/users/{id}/roles` | super_admin | users and `user_roles` (the permission matrix is code, doc 04 §8); changes need step-up (`user_admin`) and are audited; `POST /users/{id}/disable` revokes all sessions |
| GET/PATCH | `/auth-policies` (GET), `/auth-policies/{id}` (PATCH) | super_admin | `iam.method_policies` rows (methods, MFA, idle/absolute session age, step-up windows); step-up, audited |
| GET/POST | `/rate-cards`, `/rate-cards/{id}/import` (multipart CSV/XLSX, draft only), `/validate` (sets checksum), `/diff?against=`, `/publish` (maker ≠ checker, step-up `rate_card_publish`) | tariff_admin | lifecycle `draft → validated → published` (doc 03 §10); active/retired are derived from `valid_during`, there is no activate/retire call |
| GET/POST | `/tariff/guidelines`, `/tariff/guidelines/{id}` (`draft`/`validate`/`publish`), `/tariff/insurer-overrides`, `/tariff/insurer-overrides/{id}` (`validate` enforces guideline bounds, `publish` maker ≠ checker, step-up `rate_card_publish`) | tariff_admin | manage common regulatory guideline configs (override mutability/bounds + disclosure sections) and per-insurer override cards |
| GET/POST/PATCH | `/insurers` (admin list incl. inactive), `/insurers/{id}`, `/insurers/{id}/logo` | super_admin, tariff_admin | insurer master (`OQ-26`): add, rename (the slug never changes), lines of business, logo, active flag; audited |
| GET/PATCH | `/settings` | super_admin | site settings, staff OAuth domain list, the company's legal details |
| GET | `/audit-log` | super_admin | filter by actor, entity type/id, action, period (field names for PII fields, never values) |
| GET | `/dashboard/{name}` | role-scoped | KPI endpoints `?from&to`: `business`, `quotes`, `finance` (tiles and one trend) |

## 9. Webhooks / async

Signed webhooks (HMAC) for `quote.created`, `policy.booked`, `payout.paid` (optional; for CRM/accounting). PDF/import/export jobs are async (`202` + job resource).

## 10. Scope boundary

This document covers only the domain API at `/api/v1`. L0–L4 document/sync/share/stream endpoints, `/capabilities`, activity, notifications and watches belong to the ChloroFilOS contract (doc 13 §6 Surface A). The v1 contract above stands alone.

## 11. Non-functional

p95 `calculate` < 150 ms; all list endpoints paginated; responses gzip; ETag on catalog/schema; request size caps (JSON 256 KB, uploads 5 MB); OpenAPI contract tests in CI; no PII in logs (mask mobile/PAN).
