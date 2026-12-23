# calc-v2

Insurance premium calculator and partner MIS as one platform.

**Status:** In development. See the [specification index](specs/00-index.md), [source audit](specs/21-consistency-audit.md) and [delivery sequence](specs/27-delivery.md) for implemented and planned scope.

## Direction

- Built as an application on the **ChloroFilOS** framework (TypeScript, React shell, card model, sync contract).
- Cards are the working surface; regulated data (rate cards, KYC, policies, commission, payouts, TDS/GST) lives in a domain store (PostgreSQL, one schema per bounded context).
- One calculation engine, as pure TypeScript with golden-vector tests.
- Stack: Vite, React, Tailwind, a Node backend, PostgreSQL, Vitest, Playwright.

Details: [specs/13-chlorofil-app-plan.md](specs/13-chlorofil-app-plan.md).

## Specs

Start at [specs/00-index.md](specs/00-index.md) (reading order, key design points).

| Area | Docs |
| --- | --- |
| Product and design | [01 product](specs/01-product-spec.md) · [02 HLD](specs/02-hld.md) · [13 ChloroFilOS plan](specs/13-chlorofil-app-plan.md) |
| Engine and MIS | [03 calc engine](specs/03-lld-calc-engine.md) · [04 MIS](specs/04-lld-mis.md) |
| Data and API | [05 data model](specs/05-data-model.md) · [06 API](specs/06-api-spec.md) |
| UI | [07 UI and mobile](specs/07-ui-mobile-spec.md) |
| Quality | [08 security and NFRs](specs/08-security-nfr.md) · [10 test plan](specs/10-test-plan.md) |
| Decisions | [11 decisions and open questions](specs/11-decisions-open-questions.md) · [12 modern app plan](specs/12-modern-app-plan-2026.md) |

Tariff seed data lives in specs/reference/tariff-2022-23-seed.json (extraction-format keys; the seed runner maps them to the database names).

## Rules

- No secrets or real PII in this repo; only anonymised fixtures are allowed.
- Money is `decimal(12,2)`, rates `decimal(7,3)`, never floats.
- `.env` is never committed.

## License

[MIT](LICENSE) - Copyright (c) 2026 Siba Maharana. `dev-stack/` is a trimmed copy of an upstream MIT toolkit and keeps its own [license](dev-stack/LICENSE).
