# Contributing

How the repository is organised and the rules every change follows.

## State of the repo

Specs in `specs/` (start at `specs/00-index.md`), a database in `apps/api` (Postgres migrations, seed runner, generated Kysely types) and a basic page in `apps/web`. The dev stack is `dev-stack/`: run everything inside the dev environment through `dev-stack/ssmd`, never directly on the host (usage: `dev-stack/README.md`). `npm run check` runs typecheck and build for the workspaces, and typecheck plus unit tests for `packages/calc-core`.

calc-v2 is an insurance premium calculator and partner MIS.

## Which doc is current

- **Doc 13 (`13-chlorofil-app-plan.md`) is the current direction** for stack and client.
- Stack per doc 13: app on the ChloroFilOS framework, TypeScript, React shell, Vite, Tailwind, Node backend, PostgreSQL, Vitest, Playwright. Client is a PWA only.
- Data model: one Postgres schema per bounded context (`iam`, `catalog`, `tariff`, `quotes`, `partners`, `policies`, `commission`, `platform`), plus `workspace` for the ChloroFilOS workspace store (WS-01, migration 0012) and `reporting` for the read-only projections (migration 0021); all SQL is schema-qualified, no role relies on `search_path`. Doc 05 is the spec; the SQL in `apps/api/db/migrations/` is the truth where they differ. Apply with `npm run db:migrate -w apps/api` through `dev-stack/ssmd exec app` (never on the host); the runner refuses a changed file on a database that already applied it. Before the first release a migration may be edited in place, then rebuild the dev database (drop the ten schemas above, re-run `db:migrate` and `db:seed`); after release, changes are new numbered files. Master data loads with `npm run db:seed -w apps/api` (idempotent; a changed input for a published rate card is refused). Every schema, table, column, function, sequence, trigger, constraint, index and policy needs a COMMENT in its migration, checked by `npm run db:check-comments -w apps/api`; column naming rules are in doc 05 §0.
- Backend choices (doc 13 §12, C-9 to C-13): Fastify, Kysely with SQL migrations, pg-boss (no Redis), npm workspaces, Zod, decimal.js, Playwright for PDFs.
- Do not patch the ChloroFilOS framework from this repo; framework gaps go to its `specs/app-requirements.md` "Requested by applications" section (doc 13 §8).

## Architecture (spans several docs)

- **Calc engine (03):** pure TypeScript `calc-core` package with golden-vector tests (doc 10). Pipeline steps are code; parameters are data. Rate cards are effective-dated and immutable, tax is per line `tax_group`, rounding is a declared policy (`LINE_HALF_UP` default).
- **MIS (04):** partner lifecycle, policy booking, commission resolution (most-specific-wins), TDS/GST, payout state machine. Commission entries are immutable snapshots.
- **Data split (13):** cards are the working surface (client, vehicle, quote). Regulated data (rate cards, KYC, policies, commission, payouts, TDS/GST) lives in a PostgreSQL domain store (one schema per bounded context). One backend deployable with two surfaces: the ChloroFilOS contract and the domain API at `/api/v1`.
- **Units (14–19):** doc 14 is the catalogue of atomic units with the dependency graph, events, ports and build order; docs 15–19 hold the HLD and LLD of each unit. A unit imports only lower layers through the public `index.ts` of the unit it uses; no module queries another module's tables.
- **Quote flow:** client-side preview, then `POST /api/v1/quotes` re-runs the engine on the server, which is authoritative. The client result is a preview only; no on-device figure is ever stored as the quote (ADR-05). Forms are schema-driven from `GET /vehicle-classes/{slug}/schema`.
- **Everything after sign-in is a ChloroFilOS card** and uses the framework's features only: no page beside the shell, forms open inside their card (`Panel` in `apps/web/src/app/views/common`), and `Modal` is for the step-up prompt alone. A new card type also goes into `apps/api/src/workspace/store/placement.ts`, the server's placement table.
- **Payouts move no money.** The payment is made in another system and its reference is recorded here (doc 18 COM-05); approval by a second person stays.

## Editing rules

- Money is `*_amount` `decimal(12,2)`, percentages `*_percent` `decimal(7,3)`; never floats.
- No secrets or real PII; only anonymised fixtures. `.env` is never committed.
- Rates, tax parameters and commission logic change through a rate-card or rule version, never a code constant (doc 12 §9).
- Read a setting (`settings.getSetting`) before a transaction opens, never inside one: it runs in a transaction of its own as the system actor, and a call nested in a transaction of another actor is refused.
- Mark unconfirmed decisions *(confirm)* and collect them in doc 11.
- OpenAPI is the API source of truth; doc 06 is the prose source it is generated from.
- IDs are stable; never renumber. Schemes: `FR-<letter><n>`, `NFR-n`, `OQ-nn` (P0–P2, each with a proposed default), `ADR-nn`, doc 10 `G1–G4`/`D1–D3` (golden vectors), doc 13 `N1–N8`/`C-n`, doc 14 unit ids (`CC-`, `AP-`, `IAM-`, `CAT-`, `TAR-`, `QUO-`, `PRT-`, `POL-`, `COM-`, `RPT-`, `WS-`, `WEB-`, `OPS-`, `CD-`, `DT-` + number), doc 11 §3 `M-n` (migration alignment items). Cross-reference with `[NN]` and `§`.
