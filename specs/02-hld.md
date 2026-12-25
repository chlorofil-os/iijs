# 02 — High-Level Design

## 1. System context

Stack and architecture follow [doc 13](13-chlorofil-app-plan.md): ChloroFilOS React PWA (Vite, Tailwind) with a pure TypeScript `calc-core`, one Node/TypeScript backend with two surfaces (ChloroFilOS contract + domain API `/api/v1`), PostgreSQL, private object storage.

```mermaid
flowchart LR
  subgraph Users
    CU[Customer / Agent]
    PA[Partner]
    OP[Operations / Finance / Tariff admin]
  end
  subgraph Browser[Installable PWA]
    SH[ChloroFilOS shell + calc-v2 app]
    CC[calc-core: pure TS engine]
  end
  subgraph BE[calc-v2 backend: Node/TS]
    CT[ChloroFilOS contract L0-L4]
    DA[Domain API /api/v1]
    WF[workflows: PDF, imports, payouts, notify delivery]
  end
  PG[(PostgreSQL)]
  OBJ[(Private object storage)]
  SMS[SMS / WhatsApp OTP provider]
  MAIL[Email provider]
  CU & PA & OP --> SH
  SH --- CC
  SH --> CT & DA
  CT & DA --> PG
  DA --> OBJ
  WF --> PG & OBJ & SMS & MAIL
```

External integrations (all replaceable behind interfaces): SMS/WhatsApp gateway, transactional email, PDF generation, WhatsApp share link, AI provider (assistant, extraction), future: insurer APIs, IRDAI tariff feeds, bank payout files, GSTN/PAN verification.

## 2. Architectural principles

1. **One engine, many clients.** Calculation lives only in the `calc-core` TypeScript package (pure, no I/O; `decimal.js` is its only runtime dependency), used by card actions in the client (preview) and by the backend (authoritative verify + PDF). Admin and MIS use the same code.
2. **Data-driven rules.** Every rate, slab, constant, tax rate is a row in an effective-dated parameter store; code holds only the *shape* of the pipeline.
3. **Immutable calculation snapshots.** A saved quote stores inputs + rate-card/engine versions + breakdown, so any quote can be explained or recomputed years later.
4. **Decimal money, explicit rounding policy, tax by line.**
5. **Modular monolith** with enforced module boundaries (packages, no cross-module table access). Small team, shared transactions (quote→policy→commission), easy deploy. Extract only if load demands.
6. **Secure by default**: server-side authorisation on every resource, no secrets in repo, private files, signed URLs, audit trail.
7. **Schema-driven UI**: capability metadata (fields, options, limits per class) is served by the API and used by the PWA and validation.

## 3. Module decomposition

```mermaid
flowchart TB
  subgraph Platform
    IAM[IAM<br/>users, roles, passwordless auth, sessions, policies]
    CAT[Catalog<br/>insurers, vehicle classes, capabilities]
    TAR[Tariff<br/>rate cards: bands, rates, params, tax rules]
    CALC[Calc Engine<br/>pure domain library]
    QUO[Quotes<br/>quotes, PDF, share]
    PRT[Partners<br/>profile, KYC, tax profile, status]
    POL[Policies / MIS<br/>policyholders, bookings, documents, import]
    FIN[Finance<br/>commission rules, entry ledger, finance rates, payouts, invoices]
    RPT[Reporting & Dashboards]
    NOT[Notifications]
    FILE[Files & Documents]
    ADM[Admin / Settings / Audit]
  end
  QUO --> CALC --> TAR
  QUO --> CAT
  CALC --> CAT
  POL --> PRT & CAT & FILE
  FIN --> POL & PRT
  QUO -. convert .-> POL
  RPT --> QUO & POL & FIN
  IAM --- PRT
  NOT --- IAM & FIN & QUO
```

Tables are those of [doc 05](05-data-model.md) (one schema per context, 8 schemas, 45 tables). Atomic units and their dependencies: [doc 14](14-module-dependency.md).

| Module | Owns (tables, see doc 05) | Key responsibilities |
| --- | --- | --- |
| IAM | `iam.users`, `iam.user_roles`, `iam.passkeys`, `iam.external_identities`, `iam.oauth_states`, `iam.challenges`, `iam.totp`, `iam.recovery_codes`, `iam.sessions`, `iam.refresh_tokens`, `iam.method_policies`, `iam.throttles`, `iam.consents` | Passwordless sign-in (OTP, magic link, passkeys, OAuth/OIDC, TOTP and recovery codes; any primary method for any role, `OQ-39`), session lifetimes, step-up, RBAC (matrix in code), throttling |
| Catalog | `catalog.insurers`, `catalog.vehicle_classes` (capability metadata is calc-core code) | Master data + schema for forms |
| Tariff | `tariff.cards`, `tariff.bands`, `tariff.own_damage_rates`, `tariff.third_party_amounts`, `tariff.parameters`, `tariff.tax_rules`, `tariff.guideline_cards`, `tariff.guideline_override_rules`, `tariff.guideline_disclosure_rules`, `tariff.insurer_override_cards`, `tariff.insurer_own_damage_overrides`, `tariff.insurer_parameter_overrides` | Immutable effective-dated rate cards, common regulatory guideline configs (what is statutory vs. insurer-overridable and disclosure section rules) and validated per-insurer overrides (`draft → validated → published`) |
| Calc Engine | (none — pure) | `calculate()` pipeline, validation, rounding, tax |
| Quotes | `quotes.quotes`, `quotes.subjects` (PDFs are `platform.documents`) | Persist (immutable), list, PDF, share, convert; comparison is a card, not a table |
| Partners | `partners.partners`, `partners.kyc`, `partners.tax_profiles`, `platform.documents` (partner-owned) | Onboarding, KYC, status (history in `platform.audit_log`) |
| Policies | `policies.policyholders`, `policies.policies`, `policies.motor`, `platform.documents` (policy-owned) | Booking, edits, cancellations, documents, import |
| Finance | `commission.rules`, `commission.entries` (signed ledger with TDS/GST columns), `commission.batches` (invoice snapshot), `commission.items`, `commission.tax_rates`, `platform.number_sequences` | Commission resolution, TDS, GST, payout workflow |
| Reporting | views / read models | Dashboards, exports |
| Notifications | (none: pg-boss jobs and ChloroFilOS notification connectors) | Pluggable `OtpProvider` / `WhatsAppProvider` / `EmailProvider` adapter pattern (`OQ-29`: MSG91 / Exotel / Gupshup for SMS and WhatsApp, Meta Cloud API for WhatsApp only; AWS SES Mumbai / SMTP / Resend / Postmark for email); secrets/DLT IDs in env, channel/template settings in `platform.settings` |
| Files | `platform.documents` (metadata, versions, scan/verify status), storage adapter | Private storage, signed URLs, AV scan |
| Admin | `platform.settings`, `platform.audit_log` | Site constants, feature flags, audit trail |

## 4. Technology (per doc 13)

| Layer | Choice | Notes |
| --- | --- | --- |
| Client | ChloroFilOS React PWA: TypeScript, Vite, Tailwind; installable, offline shell | card-based shell, domain wording via `strings`; calculator = `quote` card full view |
| Calc library | `packages/calc-core`: pure TypeScript, no I/O, decimal arithmetic (`decimal.js` only, C-13) | shared by client actions, backend verify/PDF, tests |
| Backend | One Node/TypeScript deployable: ChloroFilOS contract surface (L0-L4, activity, notifications, people, watches, assistant) + domain API `/api/v1` | SSE-heavy contract suits Node; auth shared across surfaces |
| DB | PostgreSQL 18 in every environment (doc 20 §5, OQ-92; `uuidv7()` is native from 18, the migrations keep their SQL fallback `platform.uuid_v7()`) | workspace tables (cards, outbox, grants), `pgboss` and the eight context schemas (`iam`, `catalog`, `tariff`, `quotes`, `partners`, `policies`, `commission`, `platform`) are separate schemas; exclusion constraints on effective-dated rows; FORCE RLS with fail-closed transaction-local actor settings and roles `calc_migrator`/`calc_app`/`calc_readonly`/`calc_definer` (doc 05 §11) |
| Storage | S3-compatible private bucket | signed URLs |
| PDF | Worker rendering HTML to PDF with font subsetting | rupee glyph, small files |
| Tests | Vitest (unit, golden vectors) and Playwright (e2e) | |
| Observability | Structured JSON logs, metrics, tracing | NFR-6 |
| CI/CD | Containers; check + e2e + contract fuzz gates | |

## 5. Key runtime flows

### 5.1 Quote (client preview, authoritative save)

```mermaid
sequenceDiagram
  participant C as Client (PWA)
  participant A as API
  participant K as Calc Engine
  participant T as Tariff cache
  participant S as Quotes svc
  participant W as PDF worker
  C->>A: GET /vehicle-classes/{slug}/schema
  A-->>C: fields, options, limits (capabilities)
  C->>K: calculate(request, rateCard) in-browser preview (nothing persisted)
  K-->>C: breakdown lines + totals + versions
  C->>A: POST /quotes {inputs, insured name, vehicle no}
  A->>K: recalculate (server authoritative)
  A->>S: persist snapshot
  S-)W: enqueue PDF
  A-->>C: quote id + snapshot (+ pdf status), adopted into the quote card
  C->>A: GET /quotes/{id}/pdf  → signed URL
```

### 5.2 Compare

Comparison card (`calculateAll`) → engine runs once per column using the shared base rate card + active regulatory guideline + each column's optional insurer override card (statutory TP stays uniform; OD/add-ons reflect insurer overrides where configured, otherwise base tariff) → result not persisted; saving a column is a normal `POST /quotes` (a comparison has no table).

### 5.3 Partner onboarding → booking → commission → payout

```mermaid
sequenceDiagram
  participant O as Operations admin
  participant P as Partners
  participant Pol as Policies
  participant F as Finance
  O->>P: create partner (invite, KYC docs)
  P-->>O: PENDING_KYC → verified → ACTIVE
  O->>Pol: book policy (or import file)
  Pol->>F: event PolicyBooked
  F->>F: resolve commission rule (effective on policy date)
  F->>F: post commission.entries accrual (snapshot, TDS, GST)
  O->>F: create payout batch (period, partner)
  F-->>O: draft items = the partner's unbatched settlement_method=payout entries
  O->>F: approve (maker-checker) → mark PAID (UTR)
  F-)P: notify partner + statement available
```

## 6. Deployment view

```mermaid
flowchart LR
  LB[HTTPS LB / WAF] --> APP[Node backend containers x2<br/>contract + domain API]
  APP --> PGDB[(PostgreSQL primary + replica)]
  APP --> S3[(Private bucket)]
  WORKER[Workers x2: same image, worker role<br/>pg-boss jobs and schedules:<br/>PDF, mail, SMS, imports, purges] --> PGDB & S3
  BACKUP[Nightly dump + PITR] --> PGDB
```

Environments: development (`dev-stack/ssmd`, never on the host), staging (anonymised data), production. Runtime `config.json` per environment; secrets via environment/secret manager only. Container or VPS hosting (doc 13 §7). The diagram is profile M of [doc 20](20-infrastructure.md), which defines the minimal (S), standard (M) and scaled (L) setups and what changes between them.

## 7. Cross-cutting concerns

| Concern | Approach |
| --- | --- |
| AuthN | Passwordless only. Cookie session + CSRF (same-origin PWA); any enabled method for any role (OTP by SMS/WhatsApp, magic link, passkey, OAuth/OIDC; role defaults are recommendations, `OQ-39`), with a TOTP/passkey/recovery-code second factor for roles whose `iam.method_policies` row requires it (staff); step-up for money actions; every session has idle and absolute expiry; bearer tokens (access 15 min / refresh 30 d rotating with reuse detection, hashed at rest) only for a wrapper if needed |
| AuthZ | Server-side policy per resource (route × role matrix in code, doc 04 §8, doc 08 §3); data scoping via PostgreSQL RLS on `partner_id` / `owner_user_id` |
| Validation | Request validation generated from capability metadata (shared JSON Schema subset) for calc; strict enums; Indian mobile/PAN/IFSC/GSTIN validators |
| Auditing | mandatory append-only `audit_log` (INSERT-only; actor, role, action, entity, field-name diff for PII / non-PII before-after, ip, request id) for every state-changing, settings/branding, tariff/guideline/override, quote save/hide, policy book/edit/cancel/endorse, partner/KYC, commission/payout/adjustment, role/permission, and auth event |
| Idempotency | business keys in the database rather than a key store (doc 06 §1): `quotes (owner, client_request_id)`; policy number unique per `(partner, insurer)` plus a cross-partner boolean check (doc 05 §11.4) |
| Concurrency | DB sequences for partner code; gapless invoice numbers via `number_sequences`; rate cards and commission rules are immutable versions (no in-place edit, so no optimistic locking) |
| Time | UTC instants (`YYYY-MM-DDTHH:MM:SS.sssZ`) and IST business dates (`YYYY-MM-DD`), never derived from `created_at`; the IST business date, financial year and `reporting_on = COALESCE(issued_on, policy_start_on)` are computed in application code or plain comparisons on ISO dates and never depend on the database session time zone. PostgreSQL is the only supported database (doc 05 §0, `OQ-45`) |
| Files | Private; random keys; MIME sniff; size caps; AV scan; signed, expiring URLs |
| Config/Secrets | `.env` never committed; secret manager; rotation runbook |
| Errors | RFC 9457 problem+json, HTTP status semantics |
| Versioning | URL `/api/v1`; OpenAPI as source of truth; deprecation headers |
| i18n / l10n | Full i18n & l10n architecture from day one (`strings` catalogue, locale-aware `Intl` currency/date/number formatting, `Accept-Language`, UTF-8/Unicode PDF fonts, admin-configurable active locales in `platform.settings`); English (`en`) ships first, additional language packs (`hi`, `or`, etc.) drop in without code changes (`OQ-31`) |
| Feature flags | in `platform.settings`: IDV helper, quote→policy conversion, QR verification, renewal reminders, AI features. Insurer overrides and variants are data (override cards, guideline capability rules), not flags |
| Backups/DR | daily full + WAL PITR; restore drill quarterly; file bucket versioning |

## 8. Capacity and sizing

Design for ≈100k policies without architectural change; one app node + one DB suffice initially. Quote snapshots store only breakdown + version ids.

## 9. Architecture decisions (proposed; see doc 11 for status)

| ADR | Decision | Status |
| --- | --- | --- |
| ADR-02 | Calc engine as pure library; **code-defined pipeline steps, data-defined parameters** (not a full rules DSL) | Proposed |
| ADR-03 | Effective-dated rate cards, immutable once published | Proposed |
| ADR-04 | Tax by line `tax_group` with effective-dated tax rules (`tariff.tax_rules` inside the rate card; `commission.tax_rates` for TDS and commission GST) | Proposed |
| ADR-05 | Preview client-side (same `calc-core`), authoritative on Get Quotation (server verify + persist) | Proposed |
| ADR-06 | Single `users` identity table; `partners` 1:1 profile for partner users | Proposed |
| ADR-07 | Commission entries are an append-only signed ledger; recompute = reversal + new accrual | Proposed |
| ADR-08 | Money decimals; rounding policy configurable (`LINE_HALF_UP` default; `END_HALF_UP` and `WHOLE_RUPEE_HALF_UP` options) | **Decided (2026-12-07, OQ-05)** |
| ADR-09 | Private files + signed URLs; no public PDFs | Proposed |

## 10. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Tariff values incorrectly entered or out of date | Wrong premiums | Tariff owner validation workshop against IRDAI sheets before go-live; rate-card diff tool |
| Ambiguous business rules (insurer effect, GST, TDS, cut-n-pay) | Rework | Resolve top OQs (doc 11) before engine freeze |
| Scope creep from stub modules (leads, renewals, hierarchy) | Delay | Mark as candidate; separate backlog |
