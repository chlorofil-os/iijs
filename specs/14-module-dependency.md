# 14 — Atomic Units and Module Dependency

The whole system cut into **atomic units**: the smallest piece that has one responsibility, one owner for its data, a public interface, and tests that run without the units above it. This document is the catalogue and the dependency graph. The HLD and LLD of each unit are in docs 15–19:

| Doc | Units |
| --- | --- |
| [15](15-units-calc-core.md) | `CC-*` calc-core, `CD-*` domain contract, `DT-*` generated types |
| [16](16-units-api-platform-iam.md) | `AP-*` backend platform, `IAM-*` identity and access |
| [17](17-units-api-tariff-quotes.md) | `CAT-*` catalog, `TAR-*` tariff, `QUO-*` quotes |
| [18](18-units-api-mis.md) | `PRT-*` partners, `POL-*` policies, `COM-*` commission and payouts, `RPT-*` reporting |
| [19](19-units-workspace-web-ops.md) | `WS-*` ChloroFilOS contract surface, `WEB-*` client, `OPS-01` to `OPS-06` delivery |
| [20](20-infrastructure.md) | `OPS-07` to `OPS-12` infrastructure; the deployment profiles every unit runs in |

Unit ids are stable (never renumbered); a retired unit keeps its id with status `retired`. Docs 01–13 stay the source for requirements, rules and data; the unit docs say **where** each rule lives and **what it may call**. Where a unit doc and docs 03–06 differ, docs 03–06 win and the unit doc is corrected.

## 1. Deployables and packages

| Package / folder | Kind | Contains | Runs in |
| --- | --- | --- | --- |
| `packages/calc-core` | library (pure TypeScript, no I/O; `decimal.js` is its only runtime dependency, C-13) | `CC-*` | browser, Node, tests |
| `contract-domain` | OpenAPI 3.1 document and its tool config | `CD-01` | CI |
| `packages/domain-types` | generated TypeScript types | `DT-01` | build time |
| `apps/api` | Node/TypeScript server: one process image, two roles (`web`, `worker`) | `AP-*`, `IAM-*`, `CAT-*`, `TAR-*`, `QUO-*`, `PRT-*`, `POL-*`, `COM-*`, `RPT-*`, `WS-*` | server |
| `apps/api/db` | SQL migrations and seed inputs | `AP-03`, `AP-04` | dev CT, CI, deploy |
| `apps/web` | ChloroFilOS host app (React PWA) | `WEB-*` | browser |
| `e2e`, `dev-stack`, CI and deploy files | delivery | `OPS-*` | dev CT, CI |

```mermaid
flowchart LR
  CD[contract-domain<br/>OpenAPI] --> DT[packages/domain-types]
  CC[packages/calc-core]
  FW[chlorofil checkout<br/>pinned, read-only]
  DT --> WEB[apps/web]
  CC --> WEB
  FW --> WEB
  DT --> API[apps/api]
  CC --> API
  CD -. conformance tests .-> API
  API --> PG[(PostgreSQL)]
  API --> OBJ[(object storage)]
  API --> EXT[SMS / WhatsApp / email / AI provider]
  WEB -- HTTPS, same origin --> API
```

Package rules:

1. `calc-core` imports nothing from the repo and nothing that does I/O. It never imports `apps/*`, `domain-types` or the framework.
2. `apps/web` and `apps/api` never import each other. They share only `calc-core` and `domain-types`.
3. The ChloroFilOS framework is consumed read-only from the pinned checkout (doc 13 §7) and only by `apps/web`. The backend implements the framework's HTTP contract; it does not import framework code.
4. `domain-types` is generated; it is never edited by hand.

## 2. Layers inside `apps/api`

```mermaid
flowchart TB
  ROOT[AP-00 composition root]
  subgraph L4[Layer 4: read side]
    RPT[RPT reporting]
  end
  subgraph L3[Layer 3: domain modules]
    QUO[QUO quotes] --> TAR[TAR tariff] --> CAT[CAT catalog]
    QUO --> CAT
    POL[POL policies] --> PRT[PRT partners]
    POL --> CAT
    POL -. reads source quote .-> QUO
    COM[COM commission] --> POL
    COM --> PRT
    COM --> CAT
    WS[WS workspace contract]
  end
  subgraph L2[Layer 2: identity]
    IAM[IAM]
  end
  subgraph L1[Layer 1: platform]
    AP[AP platform services]
  end
  CCORE[calc-core]
  ROOT --> RPT & QUO & POL & COM & WS & IAM & AP
  RPT --> QUO & POL & COM & PRT
  L3 --> IAM
  PRT --> IAM
  IAM --> AP
  L3 --> AP
  TAR & QUO & COM --> CCORE
```

Layer rules (enforced by ESLint boundary rules, checked in `npm run check`):

1. A unit imports only units in its own module or in a lower layer, and only through the unit's `index.ts` (its public interface). No deep imports.
2. No module reads or writes another module's tables. A foreign key to another schema is allowed (the database enforces it); a query is not. `RPT` is the one exception: it reads other modules' tables through views it owns, as the `calc_readonly` role or the `system` actor, and never writes.
3. Calls go down the graph in §2. A reaction that would point upward is an **event** (§5) or a **port** (§6), never an import.
4. No cycles between units. The check fails on any cycle.
5. Each state change and its `platform.audit_log` row are in one transaction (`AP-07`). An event is enqueued in the same transaction as the change that raised it (`AP-16`).
6. Only `AP-02` opens transactions and sets the actor settings; no other unit calls `set_config` or uses the pool directly.
7. Only `AP-00` knows every module. It builds the units in dependency order, registers ports and routes, and starts either the `web` or the `worker` role.

## 3. Unit catalogue

Phase = doc 13 §10. "Depends on" lists direct dependencies only; platform units that almost every backend unit uses (`AP-01` config, `AP-02` database, `AP-05` HTTP kernel, `AP-07` audit, `AP-15` observability, `AP-18` authorisation) are written as **base** to keep the table readable.

### 3.1 Shared packages

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| CC-01 | `domain` | Money, Percent, enums and value types shared by every other unit | `decimal.js` | P1 |
| CC-02 | `rounding` | The three rounding policies as strategies | CC-01 | P1 |
| CC-03 | `tariff` | In-memory rate card: bands, OD rates, TP amounts, parameters, tax rules, and their lookups | CC-01 | P1 |
| CC-04 | `guideline` | Regulatory guideline, insurer override card, override merge and bounds check, disclosure sections | CC-01, CC-03 | P1 |
| CC-05 | `capability` | Per-class capability metadata and the form schema derived from it (a guideline narrows it through a function passed in by the caller, so there is no import of CC-04) | CC-01 | P1 |
| CC-06 | `request` | `QuoteRequest` type and `validateRequest` | CC-01, CC-05 | P1 |
| CC-07 | `tax` | Tax-rule resolution and GST per tax group | CC-01, CC-02, CC-03 | P1 |
| CC-08 | `result` | `Line`, `Totals`, `Meta`, section totals, round-off line | CC-01, CC-02, CC-04 | P1 |
| CC-09 | `pipeline` | `Step` interface, `Context`, one module per step, `buildPipeline` | CC-01 to CC-08, CC-12 | P1 |
| CC-10 | `calculate` | Public entry points `calculate` and `calculateAll`, error types, engine version | CC-03 to CC-09 | P1 |
| CC-11 | `tariff-validate` | Rate-card, guideline and override validation rules (doc 03 §10) | CC-01, CC-03, CC-04, CC-05 | P1 |
| CC-12 | `helpers` | IDV depreciation helper and add-on percentage helpers | CC-01, CC-03 | P1 |
| CC-13 | `vectors` | Golden vectors, property-test generators, snapshot-recompute test | CC-10 | P1 |
| CD-01 | `contract-domain` | `openapi.yaml` for `/api/v1`, lint rules, Schemathesis config | doc 06 | P0 |
| DT-01 | `domain-types` | Types generated from CD-01, drift check | CD-01 | P0 |

### 3.2 Backend platform (`apps/api/src/platform`)

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| AP-00 | `server` | Composition root: builds units, registers ports and routes, runs as `web` or `worker` | every backend unit | P0 |
| AP-01 | `config` | Typed environment and runtime config, boot-time checks | — | P0 |
| AP-02 | `db` | Pool, Kysely instance, `withTransaction(actor, fn)`, generated types | AP-01 | P0 |
| AP-03 | `migrations` | SQL migrations, roles, the migration runner, comment and catalog checks | AP-01 | P0 |
| AP-04 | `seed` | Idempotent seed runner and the read-only tariff check | AP-03, CC-03, CC-11 | P1 |
| AP-05 | `http` | Fastify app, problem+json, request id, validation, pagination, idempotency keys, ETag, security headers | AP-01, AP-15 | P0 |
| AP-06 | `crypto` | Token generation, SHA-256 and HMAC hashing, field encryption with key versions, constant-time compare | AP-01 | P3 |
| AP-07 | `audit` | The only writer of `platform.audit_log` | AP-02 | P3 |
| AP-08 | `jobs` | pg-boss wrapper: queues, schedules, retries, dead letters | AP-01, AP-02, AP-15 | P2 |
| AP-09 | `storage` | Object storage adapter, signed URLs | AP-01 | P2 |
| AP-10 | `documents` | `platform.documents`: upload, versions, scan status, verification, download by id | AP-02, AP-07, AP-08, AP-09, AP-16 | P2 |
| AP-11 | `settings` | `platform.settings` read and write, `/app-config`, manifest | AP-02, AP-07 | P2 |
| AP-12 | `numbering` | Gapless numbers from `platform.number_sequences` | AP-02 | P6 |
| AP-13 | `notify` | Channel providers (SMS, WhatsApp, email), templates, delivery jobs | AP-01, AP-08, AP-11 | P3 |
| AP-14 | `pdf` | HTML to PDF rendering worker and its templates | AP-08, AP-10 | P2 |
| AP-15 | `observability` | Structured logs with masking, metrics, traces, health endpoints | AP-01 | P0 |
| AP-16 | `events` | Typed domain events published in the caller's transaction, delivered by AP-08 | AP-02, AP-08 | P2 |
| AP-17 | `tabular` | CSV and XLSX reading and writing (streams) | — | P5 |
| AP-18 | `authz` | `Principal` type, route × role matrix, role guards | AP-05 | P3 |
| AP-19 | `llm` | AI provider client: model choice per tier, limits, logging without PII | AP-01, AP-15 | P4 |
| AP-20 | `housekeeping` | Scheduled purge and retention jobs registered by the owning units | AP-08 | P3 |

### 3.3 Identity and access (`apps/api/src/iam`)

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| IAM-01 | `users` | `iam.users`, `iam.user_roles`: create, read, roles, disable, `/me` | AP-16, base | P3 |
| IAM-02 | `method-policies` | `iam.method_policies`: effective policy of a user (strictest over roles) | base | P3 |
| IAM-03 | `throttles` | Rate limits from `iam.throttles` and counts over `iam.challenges` | AP-02, AP-06 | P3 |
| IAM-04 | `sessions` | `iam.sessions`, `iam.refresh_tokens`: issue, validate, slide, rotate, revoke; builds the `Principal` | IAM-01, IAM-02, AP-06, base | P3 |
| IAM-05 | `challenges` | OTP, magic link and invite on `iam.challenges` | IAM-01, IAM-03, IAM-04, AP-06, AP-13, base | P3 |
| IAM-06 | `passkeys` | WebAuthn registration and authentication | IAM-01, IAM-03, IAM-04, base | P3 |
| IAM-07 | `oauth` | OAuth/OIDC sign-in and linking | IAM-01, IAM-03, IAM-04, AP-06, AP-11, base | P3 |
| IAM-08 | `totp-recovery` | TOTP and recovery codes | IAM-01, IAM-03, IAM-04, AP-06, base | P3 |
| IAM-09 | `step-up` | Second factor and step-up orchestration, the `requireStepUp` guard | IAM-02, IAM-04, IAM-05, IAM-06, IAM-08 | P3 |
| IAM-10 | `privacy` | `iam.consents`, data export, anonymisation orchestration | IAM-01, IAM-04, AP-16, base | P3 |

### 3.4 Catalog, tariff, quotes

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| CAT-01 | `catalog` | Insurers, vehicle classes, lookups, the class schema endpoint | CC-05, AP-10, base | P1 |
| TAR-01 | `rate-cards` | `tariff.cards` and its five content tables: import, validate, checksum, diff, publish | CC-03, CC-11, CAT-01, AP-06, AP-17, IAM-09, base | P1 |
| TAR-02 | `guidelines` | Guideline cards with override and disclosure rules | CC-04, CC-11, CAT-01, AP-06, IAM-09, base | P1 |
| TAR-03 | `insurer-overrides` | Insurer override cards validated against a guideline | TAR-02, CAT-01, CC-04, CC-11, AP-06, IAM-09, base | P2 |
| TAR-04 | `bundle` | As-of resolution of card + guideline + overrides, process cache, `/tariff/bundle` | TAR-01, TAR-02, TAR-03, CC-03, CC-04, base | P1 |
| QUO-01 | `calculation` | Stateless `/quotes/calculate` and `/comparisons/calculate` | TAR-04, CAT-01, CC-10, base | P2 |
| QUO-02 | `quotes` | `quotes.quotes`, `quotes.subjects`: verify and persist, list, hide, convert prefill | QUO-01, AP-11, base | P2 |
| QUO-03 | `quote-documents` | Quote PDF, share, QR verification | QUO-02, AP-06, AP-10, AP-11, AP-13, AP-14 | P2 |

TAR-01 to TAR-03 share `tariff/card-lifecycle` (module-internal, not a unit): the `draft → validated → published` lifecycle, maker ≠ checker, step-up, the timeline lock and the publish path that closes the open predecessor. TAR-01 and TAR-02 use CAT-01 only for the list of vehicle classes; TAR-04 reaches CAT-01 only through them and imports no catalog module itself.

### 3.5 Partners, policies, commission, reporting

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| PRT-01 | `partners` | `partners.partners`: create with user and invite, code, status machine, hierarchy | IAM-01, IAM-04, IAM-05, AP-11, base | P5 |
| PRT-02 | `kyc` | `partners.kyc` and partner documents: encrypted fields, duplicate PAN, verification, licence expiry | PRT-01, AP-06, AP-10, AP-13 | P5 |
| PRT-03 | `tax-profiles` | `partners.tax_profiles`: versioned tax category, PAN status, TDS section, GST registration | PRT-01, COM-01, base | P6 |
| POL-01 | `policyholders` | `policies.policyholders`: de-duplication per partner, merge, anonymise | PRT-01, base | P5 |
| POL-02 | `booking` | `policies.policies`, `policies.motor`: book, edit, cancel, endorse | POL-01, PRT-01, CAT-01, QUO-02, AP-10, AP-16, base | P5 |
| POL-03 | `policy-import` | Bulk import with dry run and row report | POL-02, CAT-01, AP-08, AP-10, AP-17 | P5 |
| POL-04 | `policy-extraction` | Policy PDF to booking draft (AI-1) | AP-08, AP-10, AP-19, CAT-01, base | P5 |
| POL-05 | `renewals` | Due list and reminder schedule | POL-02, AP-08, AP-11, AP-13 | P6 |
| COM-01 | `tax-rates` | `commission.tax_rates`: effective-dated TDS and commission-GST rows | base | P6 |
| COM-02 | `rules` | `commission.rules`: versions, approval, the resolver | PRT-01, CAT-01, IAM-09, base | P6 |
| COM-03 | `tax-calc` | Pure TDS and GST calculators | COM-01, CC-01 | P6 |
| COM-04 | `entries` | `commission.entries` ledger: accrual, no-rule, reversal, adjustment | COM-02, COM-03, PRT-03, POL-02, AP-11, AP-16, base | P6 |
| COM-05 | `payouts` | `commission.batches`, `commission.items`: state machine, invoice number and snapshot | COM-04, PRT-01, PRT-02, PRT-03, AP-11, AP-12, IAM-09, base | P6 |
| COM-06 | `statements` | Partner statement, invoice PDF, payout exports, TDS certificate data | COM-04, COM-05, PRT-02 (PAN for certificate data), AP-08, AP-09, AP-10, AP-14, AP-17 | P6 |
| RPT-01 | `reports` | Dashboards and reports over read views in its own `reporting` schema (views only), all list exports including `/policies/export` | read views over QUO, POL, COM, PRT; AP-17, base | P5–P6 |

### 3.6 ChloroFilOS contract surface (`apps/api/src/workspace`)

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| WS-01 | `store` | Workspace documents and card tree (L0, L1): revisions, order keys, tombstones | base | P3 |
| WS-02 | `sync` | Push, pull, outbox log, `mutationId` dedupe, per-workspace checkpoint (L2) | WS-01 | P3 |
| WS-03 | `stream` | SSE stream of changes (L3) | WS-02, IAM-04 | P3 |
| WS-04 | `share` | Grants and link tokens (L4) | WS-01, IAM-01, AP-06 | P3 |
| WS-05 | `engagement` | Activity, notifications with schedule, watches, people directory, connectors (connector secrets encrypted) | WS-01, IAM-01, AP-06, AP-08, AP-13 | P3 |
| WS-06 | `assistant` | Assistant turn endpoint: prompt policy, SSE relay, limits | AP-19, IAM-04, base | P4 |
| WS-07 | `directory` | Workspaces per user and role, `/capabilities`, `/me` | WS-01, IAM-01 | P3 |

### 3.7 Client (`apps/web/src`)

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| WEB-01 | `host` | Vite host wiring to the framework checkout, mount options, runtime `config.json`, `strings`, locale, seed | framework | P0 |
| WEB-02 | `api-client` | Typed fetch for `/api/v1`: cookies, CSRF, problem handling, idempotency keys, step-up retry | DT-01 | P2 |
| WEB-03 | `tariff-cache` | Bundle download, IndexedDB cache with ETag, in-memory registry | WEB-02, CC-03, CC-04 | P2 |
| WEB-04 | `schema-form` | One form renderer driven by the class capability | CC-05, CC-06 | P2 |
| WEB-05 | `quoting` | Card types `book`, `client`, `vehicle`, `quote`, `comparison` and the calculator view | WEB-01 to WEB-04, CC-10, CC-12 | P2 |
| WEB-06 | `auth-ui` | Sign-in, magic-link landing, invite, security page, step-up modal | WEB-01, WEB-02 | P3 |
| WEB-07 | `desk` | Partner workspace: `desk`, `statement`, `policy-ref` (built: `statement` in `types/statement`; `desk` and `policy-ref` are the WEB-08 types, OQ-84) | WEB-01, WEB-02, WEB-04 | P5 |
| WEB-08 | `board` | Operations and finance workspace: `board`, `partner-ref`, `payout-batch`, `import-job` and their consoles | WEB-01, WEB-02, WEB-06 | P5–P6 |
| WEB-09 | `tariff-board` | `tariff-root`, `rate-card`, `guideline`, `insurer-override`: import, validate, diff, publish | WEB-01, WEB-02, WEB-06 | P2 |
| WEB-10 | `admin` | Full views of an `admin` card on the operations board (visible to the roles allowed): users and roles, auth policies, settings, insurers, audit log, reports | WEB-01, WEB-02, WEB-06 | P3–P6 |
| WEB-11 | `pwa` | Manifest, service worker, offline shell, version check | WEB-01, WEB-02 | P2 |
| WEB-12 | `assistant-ui` | Assistant card scope, tool allow-list, confirmation rules | WEB-05, framework | P4 |

### 3.8 Delivery

| Id | Unit | Responsibility | Depends on | Phase |
| --- | --- | --- | --- | --- |
| OPS-01 | `dev-stack` | The development environment (`dev-stack/ssmd`) | — | P0 |
| OPS-02 | `check` | `npm run check` chain and the CI workflow | every package | P0 |
| OPS-03 | `contract-tests` | OpenAPI lint, types drift, Schemathesis against the running server | CD-01, DT-01, AP-00 | P0–P3 |
| OPS-04 | `e2e` | Playwright suites per phase | WEB-*, AP-00 | P2 |
| OPS-05 | `deploy` | Image build, container deploy, runtime config, migration step | AP-00, AP-03, WEB-01 | P3 |
| OPS-06 | `backup-dr` | Backups, point-in-time recovery, restore drill, bucket versioning | OPS-05 | P3 |
| OPS-07 | `profiles` | Deployment profiles S, M, L as configuration sets; boot-time validation of driver combinations (doc 20 §2, §4) | AP-01, OPS-05 | P0–P3 |
| OPS-08 | `edge` | Reverse proxy or load balancer, TLS, cache rules, limits (doc 20 §7) | OPS-05 | P3 |
| OPS-09 | `telemetry` | Collector, dashboards, alert rules, runbooks (doc 20 §8) | AP-15 | P3 |
| OPS-10 | `secrets-keys` | Secret injection and rotation runbooks (doc 20 §6) | AP-01, AP-06 | P3 |
| OPS-11 | `database-ops` | Pooler, replication, failover, backups, the `migrate` one-shot (doc 20 §5, §10) | AP-03, OPS-06 | P3 |
| OPS-12 | `release` | CI pipeline, image signing, SBOM, deploy, rollback, smoke checks (doc 20 §9) | OPS-02, OPS-03, OPS-04 | P0–P3 |

## 4. Full unit dependency graph (backend)

Platform base units (`AP-01`, `AP-02`, `AP-05`, `AP-07`, `AP-15`, `AP-18`) are drawn once as **base**; an arrow to `base` is omitted where §3 already lists it.

```mermaid
flowchart TB
  subgraph CCG[calc-core]
    CC03[CC-03 tariff]; CC04[CC-04 guideline]; CC05[CC-05 capability]; CC10[CC-10 calculate]; CC11[CC-11 tariff-validate]; CC01[CC-01 domain]
  end
  subgraph APG[platform]
    BASE[base: AP-01 02 05 07 15 18]
    AP06[AP-06 crypto]; AP08[AP-08 jobs]; AP09[AP-09 storage]; AP10[AP-10 documents]
    AP11[AP-11 settings]; AP12[AP-12 numbering]; AP13[AP-13 notify]; AP14[AP-14 pdf]
    AP16[AP-16 events]; AP17[AP-17 tabular]; AP19[AP-19 llm]; AP20[AP-20 housekeeping]
    AP08 --> BASE; AP10 --> AP08 & AP09; AP13 --> AP08 & AP11; AP14 --> AP08 & AP10
    AP16 --> AP08; AP20 --> AP08; AP11 --> BASE; AP12 --> BASE
  end
  subgraph IAMG[IAM]
    I01[IAM-01 users]; I02[IAM-02 method-policies]; I03[IAM-03 throttles]; I04[IAM-04 sessions]
    I05[IAM-05 challenges]; I06[IAM-06 passkeys]; I07[IAM-07 oauth]; I08[IAM-08 totp-recovery]
    I09[IAM-09 step-up]; I10[IAM-10 privacy]
    I04 --> I01 & I02 & AP06
    I03 --> AP06
    I05 --> I01 & I03 & I04 & AP13
    I06 --> I01 & I03 & I04
    I07 --> I01 & I03 & I04 & AP11
    I08 --> I01 & I03 & I04
    I09 --> I02 & I04 & I05 & I06 & I08
    I10 --> I01 & I04
  end
  subgraph DOM[domain modules]
    CAT01[CAT-01 catalog]
    T01[TAR-01 rate-cards]; T02[TAR-02 guidelines]; T03[TAR-03 insurer-overrides]; T04[TAR-04 bundle]
    Q01[QUO-01 calculation]; Q02[QUO-02 quotes]; Q03[QUO-03 quote-documents]
    P01[PRT-01 partners]; P02[PRT-02 kyc]; P03[PRT-03 tax-profiles]
    L01[POL-01 policyholders]; L02[POL-02 booking]; L03[POL-03 policy-import]; L04[POL-04 policy-extraction]; L05[POL-05 renewals]
    C01[COM-01 tax-rates]; C02[COM-02 rules]; C03[COM-03 tax-calc]; C04[COM-04 entries]; C05[COM-05 payouts]; C06[COM-06 statements]
    R01[RPT-01 reports]
    CAT01 --> CC05 & AP10
    T01 --> CC03 & CC11 & AP17 & I09
    T02 --> CC04 & CC11 & I09
    T03 --> T02 & CAT01 & I09
    T04 --> T01 & T02 & T03
    Q01 --> T04 & CAT01 & CC10
    Q02 --> Q01 & AP11
    Q03 --> Q02 & AP14 & AP13 & AP10 & AP06
    P01 --> I01 & I04 & I05 & AP11
    P02 --> P01 & AP06 & AP10 & AP13
    P03 --> P01 & C01
    L01 --> P01
    L02 --> L01 & P01 & CAT01 & Q02 & AP10 & AP16
    L03 --> L02 & AP17 & AP08
    L04 --> AP19 & AP10 & AP08 & CAT01
    L05 --> L02 & AP13 & AP08
    C02 --> P01 & CAT01 & I09
    C03 --> C01 & CC01
    C04 --> C02 & C03 & P03 & L02 & AP16
    C05 --> C04 & P01 & P02 & P03 & AP12 & I09
    C06 --> C04 & C05 & P02 & AP14 & AP17 & AP08 & AP09
    R01 -. read views .-> Q02 & L02 & C04 & P01
  end
  subgraph WSG[workspace contract]
    W01[WS-01 store]; W02[WS-02 sync]; W03[WS-03 stream]; W04[WS-04 share]; W05[WS-05 engagement]; W06[WS-06 assistant]; W07[WS-07 directory]
    W02 --> W01; W03 --> W02 & I04; W04 --> W01 & I01; W05 --> W01 & I01 & AP13; W06 --> AP19 & I04; W07 --> W01 & I01
  end
```

## 5. Domain events

An event is the only way a lower unit causes work in a higher one. The publisher enqueues the event in its own transaction (`AP-16`, a pg-boss job written through the same connection); delivery is at least once, so every handler is idempotent on the event id. Events carry ids and non-PII facts only.

| Event | Published by | Handled by | Effect |
| --- | --- | --- | --- |
| `PartnerCreated` | PRT-01 | WS-07, AP-13 | provision the partner's `desk` workspace; send the invite |
| `PartnerKycVerified` | PRT-02 | PRT-01, AP-13 | allow `pending_kyc → active`; notify |
| `PartnerStatusChanged` | PRT-01 | IAM-04, AP-13 | revoke sessions when login is blocked; notify |
| `PolicyBooked` | POL-02 | COM-04, POL-05, AP-13 | post the accrual or `no_rule` entry; schedule renewal reminders; notify the partner |
| `PolicyEdited` | POL-02 | COM-04 | reversal and new accrual when a commission input changed |
| `PolicyCancelled` | POL-02 | COM-04, POL-05 | reversal (and adjustment when already paid); cancel reminders |
| `CommissionComputed` | COM-04 | RPT-01, AP-13 | `no_rule` alert to finance |
| `CommissionRuleChanged` | COM-02 | — (audit only) | no automatic recompute; recompute is an explicit finance action |
| `PayoutBatchApproved` | COM-05 | COM-06 | render the invoice and statement |
| `PayoutPaid` | COM-05 | AP-13, COM-06 | notify the partner; statement available |
| `PayoutReversed` | COM-05 | COM-04, AP-13 | post the adjustment entry; notify |
| `QuoteSaved` | QUO-02 | QUO-03 | render the quote PDF |
| `RateCardPublished`, `GuidelinePublished`, `InsurerOverridePublished` | TAR-01, TAR-02, TAR-03 | TAR-04 | drop the bundle cache. A job reaches one worker only, so the cache does not rely on it: every node re-reads the three published checksums for the date (one indexed query, at most once every few seconds) and rebuilds when they differ; the event only shortens the wait |
| `UserDisabled` | IAM-01 | IAM-04, WS-04 | revoke sessions and grants |
| `UserRolesChanged` | IAM-01 | WS-04 | end the grants to a user who holds no staff role any more (OQ-88) |
| `UserAnonymised` | IAM-10 | IAM-04, WS-04 | revoke sessions and grants (the modules' own PII is handled through the `Anonymiser` port, not this event) |
| `DocumentScanned` | AP-10 | PRT-02, POL-02 | a failed scan blocks verification and alerts operations |

## 6. Ports (dependency inversion)

Where a lower unit needs something a higher unit owns, the lower unit declares an interface and the higher unit registers an implementation at start-up in `AP-00`. The lower unit never imports the higher one.

| Port (declared in) | Implemented by | Purpose |
| --- | --- | --- |
| `PrincipalEnricher` (IAM-04) | PRT-01 | adds `partner_id` and the partner's login-block state to the `Principal` built from a session |
| `Anonymiser` (IAM-10) | PRT-01, PRT-02, POL-01, QUO-02, WS-05, WS-07 | each module anonymises its own PII when a user is anonymised, and reports what statutory retention kept |
| `DataExporter` (IAM-10) | PRT-01, POL-01, QUO-02, COM-06, WS-05, WS-07 | each module contributes its part of a user's data export |
| `InAppChannel` (AP-13) | WS-05 | the in-app copy of every queued notification: the first paragraph of its email text, written once per delivery job into the recipient's inbox (in the recipient's book); nothing for a user without one or with an archived one (OQ-75) |
| `Purger` (AP-20) | IAM-04, IAM-05, IAM-03, QUO-02, AP-10, WS-02 (expired `mutationId`s) | each module registers its own retention sweep |
| `DocumentOwnerPolicy` (AP-10) | PRT-02, POL-02, QUO-03 | decides who may upload, read or verify a document of that owner kind |
| `WorkspaceProvisioner` (WS-07) | PRT-01, IAM-01 | which workspaces a user gets for the roles held |
| `StepUpAction` registry (IAM-09) | TAR-01, TAR-02, TAR-03, COM-02, COM-05, IAM-01 | the named actions that need a step-up (`rate_card_publish`, `rule_approve`, `payout_approve`, `user_admin`) |
| `TariffOptions` (CAT-01) | TAR-04 | option lists that come from the card in force (NCB, loading, deductible) and the guideline's capability rules, needed by `/lookups/{set}` and the class schema endpoint |
| `QuoteDocumentStatus` (QUO-02) | QUO-03 | the `pdf: {status}` member of a quote response |
| `CutAndPayExposure` (POL-02) | COM-04 | what a partner still owes from cut and pay, checked against its cap before a policy becomes cut and pay (OQ-21, OQ-72) |

## 7. Client dependency graph

```mermaid
flowchart TB
  FW[framework checkout]
  CC[calc-core]
  DT[domain-types]
  W01[WEB-01 host] --> FW
  W02[WEB-02 api-client] --> DT
  W03[WEB-03 tariff-cache] --> W02 & CC
  W04[WEB-04 schema-form] --> CC
  W05[WEB-05 quoting] --> W01 & W02 & W03 & W04 & CC
  W06[WEB-06 auth-ui] --> W01 & W02
  W07[WEB-07 desk] --> W01 & W02 & W04
  W08[WEB-08 board] --> W01 & W02 & W06
  W09[WEB-09 tariff-board] --> W01 & W02 & W06
  W10[WEB-10 admin] --> W01 & W02 & W06
  W11[WEB-11 pwa] --> W01 & W02
  W12[WEB-12 assistant-ui] --> W05 & FW
```

Source layout: card types and their views stay where doc 13 §7 puts them (`apps/web/src/app/types`, `apps/web/src/app/views`), grouped in one sub-folder per unit; every other unit is `apps/web/src/app/<unit>/`.

Client rules: a card type's pure parts (`isValid`, `summarize`, actions) live in view-free files and import only `calc-core` and types; views import the pure parts, never the reverse. Only `WEB-02` calls `fetch` for `/api/v1`; sync with the contract surface is the framework's. No unit under `apps/web` holds a rate, a tax percentage or a commission rule.

## 8. Build order

Topological tiers: every unit in a tier depends only on earlier tiers, so units in one tier can be built in parallel.

| Tier | Units | Phase |
| --- | --- | --- |
| 0 | OPS-01, OPS-02, CD-01, DT-01, AP-01, AP-15, WEB-01 | P0 |
| 1 | AP-02, AP-03, AP-05, AP-18, CC-01 | P0–P1 |
| 2 | CC-02, CC-03, CC-05 | P1 |
| 3 | CC-04, CC-06, CC-07, CC-12 | P1 |
| 4 | CC-08, CC-11 | P1 |
| 5 | CC-09, then CC-10, then CC-13; AP-04 | P1 |
| 6 | AP-06, AP-07, AP-08, AP-09, AP-11, AP-17 | P2–P3 |
| 7 | AP-16, then AP-10 and IAM-01; AP-13, AP-20, IAM-02, IAM-03 | P2–P3 |
| 8 | AP-14, IAM-04, CAT-01, TAR-01, TAR-02 (step-up guard stubbed until tier 10) | P1–P3 |
| 9 | IAM-05, IAM-06, IAM-07, IAM-08, IAM-10, TAR-03, WS-01 | P2–P3 |
| 10 | IAM-09, TAR-04, WS-02, WS-04, WS-05, WS-07 | P2–P3 |
| 11 | QUO-01, WS-03, WEB-02, WEB-04 | P2–P3 |
| 12 | QUO-02, WEB-03, WEB-06, WEB-11 | P2–P3 |
| 13 | QUO-03, WEB-05, WEB-09, OPS-03, OPS-04, OPS-05, OPS-06 | P2–P3 |
| 14 | AP-19, WS-06, WEB-12 | P4 |
| 15 | PRT-01, COM-01 | P5–P6 |
| 16 | PRT-02, PRT-03, POL-01, COM-02, COM-03 | P5–P6 |
| 17 | POL-02, POL-04 | P5 |
| 18 | POL-03, POL-05, COM-04, WEB-07 | P5–P6 |
| 19 | COM-05, then COM-06; RPT-01, AP-12 (before COM-05), WEB-08, WEB-10 | P6 |

Phase P2 runs the client against the framework's fake contract server (doc 13 §6) and a thin domain API (`CAT-01`, `TAR-*`, `QUO-*` behind a development sign-in: a fixed seeded user selected by an environment variable, compiled out of production builds and refused at boot when the environment is production, `AP-01`), so tiers 6–13 do not all have to finish before the calculator is usable; the real auth and contract surface (tiers 7–12, `IAM-*`, `WS-*`) land in P3.

## 9. Requirement coverage

| Requirements (doc 01) | Units |
| --- | --- |
| FR-A1 to FR-A7 | IAM-01 to IAM-10, AP-07, AP-18, WEB-06 |
| FR-C1, FR-C2 | CAT-01, CC-05 |
| FR-C3, FR-C4 | TAR-01, CC-03, CC-11, WEB-09 |
| FR-C5, FR-C7 | TAR-02, TAR-03, CC-04 |
| FR-C6 | CAT-01 (zone helper lookup), WEB-04 |
| FR-K1 to FR-K12 | CC-01 to CC-12, QUO-01 |
| FR-Q1 to FR-Q6 | QUO-02, QUO-03, WEB-05, POL-02 (convert) |
| FR-P1 to FR-P8 | PRT-01, PRT-02, PRT-03, WEB-07, WEB-08 |
| FR-M1 to FR-M9 | POL-01 to POL-05, RPT-01, WEB-08 |
| FR-F1 to FR-F10 | COM-01 to COM-06, AP-12 |
| FR-R1 to FR-R5 | RPT-01, AP-11, AP-13, WEB-10 |
| FR-X1, FR-X2 | IAM and AP-11, WEB-10, OPS deployment profiles. TEN-01–03 and ENT-01–02 (docs 23, 25). |
| FR-X3 | BILL-01–03 (doc 24). |
| FR-X4 | AP-11, AP-13, AP-14, WEB-11 and deployment routing. BRAND-01–03 (doc 26). |
| NFR-1 to NFR-8 | CC-13, AP-15, OPS-02 to OPS-06, AP-06, IAM-10, WEB-11 |
| AI-1 to AI-6 (doc 12) | POL-04 (AI-1), TAR-01 draft import (AI-2), WEB-12 and WS-06 (AI-3, AI-4), RPT-01 and COM-04 alerts (AI-5), RPT-01 (AI-6) |
