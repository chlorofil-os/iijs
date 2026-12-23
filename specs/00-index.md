# calc-v2 — Specification Set

Insurance premium calculator and partner MIS as one platform, **ChloroFilOS** (TypeScript, React PWA on Vite + Tailwind, Node backend, SQLite for minimal deployments and PostgreSQL for full deployments ([20](20-infrastructure.md) §§2,12); tests in Vitest and Playwright). Stack and architecture direction: [13](13-chlorofil-app-plan.md).

## Reading order

| # | Document | Purpose | Audience |
| --- | --- | --- | --- |
| 01 | [Product spec](01-product-spec.md) | Goals, personas, scope, functional requirements (FR-xx) | Product, stakeholders |
| 02 | [High-level design](02-hld.md) | Context, modules, architecture (per doc 13), deployment, cross-cutting concerns, ADRs | Architects, leads |
| 03 | [LLD — calculation engine](03-lld-calc-engine.md) | Rule pipeline, parameters, tax groups, rounding, capability metadata | Backend devs |
| 04 | [LLD — MIS: partners, commission, payout](04-lld-mis.md) | Partner lifecycle, policy booking, commission resolution, TDS, GST, payout state machine | Backend devs |
| 05 | [Data model](05-data-model.md) | Target schema and ER diagram | Backend, DBA |
| 06 | [API spec](06-api-spec.md) | Domain REST `/api/v1` contract plus ChloroFilOS contract (see 13) | Backend, mobile, web |
| 07 | [UI & mobile spec](07-ui-mobile-spec.md) | Screens, schema-driven form, installable PWA, PDF | Frontend, mobile |
| 08 | [Security & NFRs](08-security-nfr.md) | Security controls, NFR budgets | Everyone |
| 09 | [Seed data](09-seed-data.md) | What a fresh environment is loaded with; the rate-card timeline | Backend, tariff owner |
| 10 | [Test plan](10-test-plan.md) | Golden vectors and test matrix | QA, backend |
| 11 | [Decisions & open questions](11-decisions-open-questions.md) | ADRs (proposed) and questions only the owner can answer | Owner, product |
| 12 | [Modern app plan (2026)](12-modern-app-plan-2026.md) | AI features, roadmap, decisions D-1…D-6 | Owner, architects |
| 13 | [ChloroFilOS app plan](13-chlorofil-app-plan.md) | calc-v2 as an application on the chlorofil framework: fit map, hybrid data split, card catalogue, backend, phases | Owner, architects |
| 14 | [Atomic units and module dependency](14-module-dependency.md) | Unit catalogue, layers, full dependency graph, events, ports, build order | Architects, every developer |
| 15 | [Unit designs: calc-core and shared packages](15-units-calc-core.md) | HLD and LLD of units `CC-*`, `CD-*`, `DT-*` | Engine developers |
| 16 | [Unit designs: backend platform and IAM](16-units-api-platform-iam.md) | HLD and LLD of units `AP-*`, `IAM-*` | Backend developers |
| 17 | [Unit designs: catalog, tariff, quotes](17-units-api-tariff-quotes.md) | HLD and LLD of units `CAT-*`, `TAR-*`, `QUO-*` | Backend developers |
| 18 | [Unit designs: partners, policies, commission, reporting](18-units-api-mis.md) | HLD and LLD of units `PRT-*`, `POL-*`, `COM-*`, `RPT-*` | Backend developers |
| 19 | [Unit designs: workspace contract, client, delivery](19-units-workspace-web-ops.md) | HLD and LLD of units `WS-*`, `WEB-*`, `OPS-*` | Frontend, backend, operations |
| 20 | [Infrastructure](20-infrastructure.md) | Deployment profiles S/M/L, process model, adapters and drivers, database operations, secrets, edge, observability, release, backup, tenancy | Architects, operations |
| 21 | [Consistency audit](21-consistency-audit.md) | Specification corrections, implementation gaps and acceptance criteria | All teams |
| 22 | [Storage](22-storage.md) | SQLite and PostgreSQL parity, jobs and recovery | Backend, operations |
| 23 | [Tenancy](23-tenancy.md) | Routing, isolation and moves | Backend, operations |
| 24 | [Billing](24-billing.md) | Plans, usage and subscription lifecycle | Product, finance |
| 25 | [Entitlements](25-entitlements.md) | Module permissions and dependencies | Backend, web |
| 26 | [Branding](26-branding.md) | Domains, templates and publication | Product, web |
| 27 | [Delivery](27-delivery.md) | Dependencies and acceptance evidence | All teams |

Reference rule books are in `reference/` (`calc-rules.md`, `mis-rules.md`, `quote-flow-rules.md`, `reference-lists.md`). Tariff seed data lives in `reference/tariff-2022-23-seed.json`; the values found to differ from public sources are listed in `reference/tariff-verification.md` and await the tariff owner.

## Key design points

1. **Effective-dated rate cards**: every premium rate lives in data, never in code (FR-C3).
2. **Insurer overrides & regulatory guidelines**: common effective-dated guideline configs lock statutory TP/rules and bound insurer-specific OD/add-on overrides (FR-C5, FR-C7, OQ-01).
3. **One calculation engine** (`calc-core`) shared by every client and the server.
4. **IDV and add-on amounts** are user-entered unless the optional helpers (FR-K9, FR-K10) are enabled (OQ-04).
5. **Commission resolution** is most-specific-wins over all rule dimensions, with TDS and GST computed per entry and a full payout state machine (doc 04).
6. **Security** is passwordless, server-enforced and audited. See [08](08-security-nfr.md).
7. **Partner hierarchy and renewals** include internal reporting roll-ups and a renewal due list with configurable reminders in v1 (FR-P7, FR-M9). Override commissions and leads CRM are outside v1 (OQ-23, OQ-25). Fine-grained RBAC remains candidate scope.

## Conventions

- **FR-xx / NFR-xx / OQ-xx / ADR-xx** IDs and the unit ids of doc 14 (`CC-`, `AP-`, `IAM-`, `CAT-`, `TAR-`, `QUO-`, `PRT-`, `POL-`, `COM-`, `RPT-`, `WS-`, `WEB-`, `OPS-`, `CD-`, `DT-`) are stable cross-references.
- Money = decimal(12,2); rates = decimal(7,3); never floats.
- Statutory and regulatory facts in these docs were checked against public sources on 2026-12-10; each one that drives money is data, not code, and carries a CA, counsel or tariff-owner gate before launch (doc 11).
- A decision marked *(confirm)* needs owner sign-off (collected in doc 11).
- No secrets or real PII in these docs.
