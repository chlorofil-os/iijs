# 13 — calc-v2 as a ChloroFilOS application

Plan for building calc-v2 on the chlorofil checkout (`../chlorofil` or `vendor/chlorofil`; ChloroFilOS: framework-free TS core, command registry, React shell, sync contract L0–L4, assistant plumbing, iframe apps). Read-only survey of that repo (CLAUDE.md, README, PROGRESS.md, specs/app-requirements.md, docs/plugin-api.md, docs/architecture-patterns.md, contract/README.md, spec §6, §14, §15, §19, §20). Nothing in it was modified.

Docs 03–05 and 08–10 apply as written; 02, 06, 07 are shaped by this doc (§11).

## 1. Premise

- Decision 110 in the framework: domain features belong to the application, never to core or built-ins. calc-v2 = an application on ChloroFilOS, not a patch to it. Reference: `chlorofil-os/src/example/` (Fernhill Studio) + `specs/app-requirements.md`.
- Framework version: npm packages `@chlorofil-os/core` and `@chlorofil-os/react` at exact version `0.4.1` (owner decision, 2026-12-11, for `0.4.0`; `apps/web/package.json` moved to `0.4.1`, the published patch; it replaces the checkout pinned at `dd3ba3e`). The contract (`contract/openapi.yaml`, `asyncapi.yaml`), the test fake and the docs are not in the packages: read them from <https://github.com/chlorofil-os/chlorofil> at tag `v0.4.1`. Where this document says "checkout", "`@` alias" or "pin", read "the npm packages at that version"; the survey below was made at `dd3ba3e` and has not been repeated at `0.4.0` *(confirm)*.
- Framework state: contract unversioned (decision 61), packages `@chlorofil-os/{core,react,…}` private and unpublished (decision 92, owner decision 3), Phase 10 (WebMCP/A2UI, Chrome AI/BYOK) blocked on owner decision 2. `check` / full e2e had not run on the merged state at the time of its PROGRESS.
- Provisions the plan uses (all built at the pin): card model, registry/tools, placement rules, summaries/facts/rollups, path context, templates, share (L4), sync (L2/L3), activity, notifications incl. scheduled `deliverAt`/`key`, people directory, watches, `ctx.call` (notify, cancel, people.list), **`ctx.read` / `ctx.query` / `ctx.watch`, `workspace.card.query`, built-in `query` (Filtered view), `useCardQuery`**, **multi-workspace (directory tools, `#/w/<ws>` routes, `workspaces` mount option)**, assistant card + `createAssistantTurn`, iframe app cards, installable offline shell. Remaining gaps are in §8.
- The author's guide (`docs/plugin-api.md` § "Building an app: where each feature lives") is the integration reference; §7 and §5 follow it.

## 2. Fit map

| calc-v2 requirement | ChloroFilOS provision | Fit |
| --- | --- | --- |
| Client → vehicle → quote → comparison hierarchy | card tree, `acceptsChildren` / `allowedParents` / `maxPerParent`, `defaultChildType` | native |
| Live premium on thumbnails, "cheapest of N" | `summarize` (pure, ≤1 ms), `facts` rollups (`premium.final`, `quotes.count`) | native |
| Schema-driven calculator form | full view (`FullContext`, `setData`, `callAction`), views via `fromReact` | native; form renderer is app code |
| Deterministic calc as pure code | card `actions` are pure sync `run(data,args)→{data,result}` with `FromSchema` typed args | native — fits a pure TS engine exactly |
| Conversational quoting (AI-3/AI-4) | assistant card: scoped turn loop, tools = `card.<type>.*` + `workspace.*`, confirmation on destructive, undo | native; backend holds key (decision 89) |
| Sharing a quote | L4 grants + link tokens (viewer role), `Share` dialog | native; replaces public PDF URLs |
| Renewal / licence-expiry / payout reminders | `workspace.notify` with `deliverAt` + `key`, cancel, preferences, quiet hours, Web Push, channels | native |
| WhatsApp/SMS/email delivery | notification **connectors** (backend-declared `kind`, `configSchema`, signed webhook) | backend implements WhatsApp connector |
| Assignees / staff picker | `workspace.people.list`, `GET /me` | native (needs auth backend) |
| Operations watching partner/policy cards | `/me/watches`, kinds `card.changed` / `card.deleted` | native |
| Undo, history, palette, keyboard, a11y, themes | registry audit log, switcher/palette, WCAG shell, shadcn tokens | native (audit is **local, ≤200 entries** — not the financial audit) |
| Installable offline PWA | spec §11.5 offline shell | app code: the framework ships no service worker; calc-v2 has its own (`apps/web/src/pwa/sw.ts`) |
| Quote → PDF | none (no binary storage, spec §15) | domain API |
| Rate cards, KYC, policies, commission, payouts, TDS/GST | none (domain, transactional) | **system of record outside cards** (§3) |
| Reports over many cards, "my quotes this month", cheapest-of across children | `ctx.query({ types, under, where, limit })`, `ctx.watch`, `useCardQuery`, built-in Filtered view; `workspace.card.query` for the assistant; summaries/facts only, never `data` | native (Phase 12); date filters still G4 |
| One login, several workspaces (book, desk, board) | multi-workspace: directory tools, `#/w/<ws>`, L1 `listWorkspaces`/`createWorkspace`/`DELETE`, `workspaces.maxLoaded` (default 5) | native (Phase 11), but one `rootType` per mount: a stored workspace with another root is replaced by a fresh seeded one, so only `book` workspaces are provisioned and listed until N9 |
| Server-side tools for the assistant | spec §15: no server-side execution of `card.*` | framework need N2 |

## 3. Architecture: workspace surface + system of record

Cards are the **working surface**; regulated/large/transactional data stays in a domain store. Reasons observed in the framework: 2,000-card budget per workspace (§14), 4 MB persisted-size warning, per-card-field merge (not transactional), card `data` opaque to the server, no server-side action execution, no co-editing inside a card, no binary storage, whole `data` visible to every reader with a grant.

```mermaid
flowchart LR
  subgraph Browser[Browser — installable PWA]
    SH[ChloroFilOS shell + core]
    APP[calc-v2 app: card types, views, strings, seed]
    CC[calc-core: pure TS engine]
    RC[(rate-card cache)]
    SH --- APP --- CC --- RC
  end
  subgraph BE[calc-v2 backend — one deployable]
    CT[ChloroFilOS contract<br/>L0–L4 + activity, notifications, people, watches, assistant, schemas]
    DA[Domain API /api/v1<br/>tariff, quotes verify/PDF, partners, policies, finance, imports]
    WF[workflows: PDF, imports, payouts, notify delivery]
    AUTH[auth: OTP, magic link, passkeys, OAuth/OIDC, TOTP, recovery codes; cookie + CSRF]
  end
  PG[(PostgreSQL)]
  OBJ[(object storage)]
  AIP[AI provider]
  APP -- sync / share --> CT
  APP -- fetch credentials:include --> DA
  CT & DA --> PG
  DA --> OBJ
  CT -- createAssistantTurn --> AIP
  DA -- extraction / import assist --> AIP
  WF --> PG & OBJ
```

**Data placement rule:**

| Lives in cards (workspace doc, synced via contract) | Lives in the domain store (authoritative) |
| --- | --- |
| Client, vehicle, quote **inputs** and the **adopted snapshot** (`rateCard`, `engineVersion`, `lines`, `totals`), comparison, notes, links, templates | Rate cards, calc params, tax params, insurers, class capabilities |
| Partner **desk** cards: ids + display summary refreshed from the API | Partner profile/KYC/bank (encrypted), documents, status history |
| Policy cards materialised **on open/pin**: `policyId` + cached summary | Policies, policyholders, policy documents, commission rules, the `commission.entries` ledger, TDS/GST, payout batches, `audit_log` |
| Quote verification stamp (`quoteId`, `verifiedAt`, `rateCardChecksum`) | Verified quote records, generated PDFs, notification log |

Rules: no PII/KYC/bank beyond display needs in card `data`; money is never authoritative in a card; large collections (policies, entries) are **server-paginated tables inside a full view**, not child cards; documents referenced by id, signed URL resolved by the view (cards hold no URLs that expire). **Summaries are readable by other cards in scope (`ctx.read`/`ctx.query`, spec §7.3) and by the assistant: they hold no PII, KYC or secrets either** (policy number and premium totals are the ceiling; a person's name stays in `data` and is never copied into a summary or fact: a `client` or `partner-ref` tile shows its title, which the user typed, plus non-personal chips). Card `data` may hold only what the view must display (a client's name and contact, a partner's name and code); KYC, bank and tax data never.

**One workspace per person.** Every user has one workspace, a book, and what their roles add is cards in it: `board` (operations, finance, tariff admin, super admin), `desk` (partner), `tariff-root` (tariff admin, super admin) and `account` (everyone). The client adds missing ones through `workspace.card.create` after the mount. This replaces the design below, which needs N9; with it, a board shared by all staff would become possible again.

**Workspaces per role (superseded).** Phase 11 gives a workspace directory per user. A book and a desk are one per user; the operations board and the tariff board are one shared workspace each, granted to every user holding the role. The backend exposes the user's workspaces via L1: agent → *book* (+ optional extra books), partner → *desk*, operations/finance → *operations board*, tariff admin → *tariff board*; the shell switches with `workspace.directory.open` / `#/w/<ws>`, loaded slices capped by `workspaces.maxLoaded`. Root type, `strings` and visible types come from the workspace's root type; the mount enables multi-workspace with the `workspaces` option (default off outside `?workspaces`, decision 143). Rights are the backend's: a partner's grant never covers a board workspace.

## 4. Engine placement

`calc-core` = framework-free TS package, no I/O, one runtime dependency (`decimal.js`, C-13; same ethos as `@chlorofil-os/core`). Consumers: card actions (client), backend verify + PDF, tests.

- **Preview in the card, authority on save.** `card.quote.calculate` is a pure action over `data` using the rate card named in `data.rateCard` (checksum) from an in-memory registry loaded before mount (`GET /api/v1/tariff/bundle`: rate card, guideline and insurer override cards; ETag, cached in IndexedDB). Missing card → refusal worded via `byType`. Same code path serves the form, the assistant and the palette.
- **Adopt pattern.** "Get Quotation" is a view-level `POST /api/v1/quotes` (async, server re-runs calc-core, stores record, queues PDF) → the view calls pure action `card.quote.adopt` with the server snapshot (`quoteId`, `rateCard`, `engineVersion`, `lines`, `totals`, `pdfRef`). A client snapshot that differs from the server's is overwritten; the diff is surfaced (not silent).
- Assistant can set inputs and calculate (sync, pure); it cannot save (async). The assistant proposes, the user presses Get Quotation. Intended: no surprise server writes from a model.
- Determinism: engine version + rate-card checksum recorded in every snapshot; golden vectors and property tests (doc 10) run in Vitest (`test/core`-style) and in the backend.
- Size: the engine and tables sit in the app's chunks; rate-card JSON is data, loaded lazily; framework `core` budget (32 KB gz) is unaffected; per-type view chunk ≤30 KB gz.

## 5. Card type catalogue (app-defined, in `apps/web/src/app/types/`)

`builtInTypes`: keep `note`, `link`, `trash`, `templates`, `assistant`; drop `container`/`app`/probe unless used. `chrome: { numbers: false, cardIds: false }`; domain `strings` (end users never see "card").

### Quoting (agent book)

| Type | data (sketch) | Accepts | Summary / facts | Actions (tools) |
| --- | --- | --- | --- | --- |
| `book` (root) | `{ agentName?, defaultInsurer? }` | `client`, `quote`, `comparison`, `note`, `trash` | `quotes.count`, `premium.sum` | — |
| `client` | `{ name, mobile?, email? }` | `vehicle`, `quote`, `note`, `link` | latest quote premium, `quotes.count` | `setContact` |
| `vehicle` | `{ vehicleClass, fuel, regNo?, ageCode, band, zone?, subclass? }` | `quote`, `comparison`, `note` | class + age chip | `setVehicle` |
| `quote` | `{ variant, inputs, snapshot?, quoteId?, status }` | — | `status`, `metrics: final premium`, `premium.final` | `setInput`, `calculate`, `adopt`, `clearAddons` |
| `comparison` | `{ vehicleClass, variant, inputs, insurerIds[] }` | `quote` | cheapest/most expensive, spread | `setInsurers`, `calculateAll` |

Quick path preserved: Plus on the root → "New quote" creates a `quote` directly (root accepts `quote`); zoom opens the calculator full view. Client/vehicle structure is optional, not a gate.

Placement: `quote` allowed under `book|client|vehicle|comparison`; `maxPerParent` none; `comparison.accepts quote` only. Auto-naming (`suggestTitle`): `"<client> — <regNo|class> — Quote k"`.
Rollups: `premium.final` min/max need G7 (non-sum facts, open) — the comparison's own `summarize` computes cheapest from its direct quote children; the book's "recent quotes / this month" lists are Filtered views over `ctx.query` on `premium.final` and `status` facts (date filters wait on G4, so a quote stores `quotedOn` as a fact bucket such as `period.2026-10`).

App-author mechanics (from the guide), applied:

- **Plus / templates**: root `acceptsChildren` lists `quote` first (`defaultChildType: "quote"`); enable the built-in Templates card (opt-in under `builtInTypes: false`: `registerCardType(templatesType)`, listed in the root's `acceptsChildren`, and in `allowedParents` of any type that has them) for per-class starter quotes; "New from template ▸" gives one-tap presets.
- **Settings dialog**: `views.settings` on `quote` for per-card options (insurer, rounding display, add-on presets); `settingsRows: []` to hide framework rows.
- **Dock**: `BootOptions.seed` docks the assistant card beside the stage with `ui.card.dock` so the quoting stage opens with the assistant visible.
- **`copyData` and `onDelete`**: Duplicate/paste/template clone `data`. `quote.copyData` drops `quoteId`, `verifiedAt` and `snapshot` (a copy is a draft, never a second verified record); every `*-ref` type sets `controls.copy: "never"` or drops the reference in `copyData`; `onDelete` only releases local caches and **never deletes domain records** (it runs once per permanently deleted card).
- **Thumbnails**: tiles come from `summarize` only (`text` ≤140 chars, `status`, ≤3 `metrics`, `progress`, `facts`): quote tile = final premium + status chip + insurer; comparison tile = cheapest vs highest.
- **Own UI adds children**: a vehicle's "Add quote for this vehicle" button uses `ctx.addChild`; `controls.add: "never"` on types where Plus makes no sense (`comparison`).
- **Styling**: app types are built into the host app, so they may use the preset's Tailwind classes (host `content` includes the app files and `chlorofilContent`).

### Partner & policy desk (partner role)

| Type | Notes |
| --- | --- |
| `desk` (root) | `acceptsChildren: statement, policy-ref, note, link, trash`; facts from last statement fetch |
| `statement` | `{ partnerId, period }`; view = server-paginated commission/TDS/GST table (domain API); facts `commission.payable`, `tds`, `gst` cached |
| `policy-ref` | `{ policyId, cached: { insurer, policyNo, net, start, end, status } }` materialised on open/pin; view fetches detail + documents |

### Operations / finance board

| Type | Notes |
| --- | --- |
| `board` (root) | `acceptsChildren: partner-ref, payout-batch, import-job, admin, note, link, trash` |
| `admin` | no domain data; full views = users and roles, auth policies, settings, insurers, audit log, reports (each shown only to the roles the API allows) |
| `partner-ref` | `{ partnerId, cached: { code, name, status, kycStatus } }`; full view = partner console (KYC, commission rules, TDS/GST, documents) |
| `payout-batch` | `{ batchId, cached: { partner, period, status, payable } }`; full view = maker-checker workflow |
| `import-job` | policy import progress/errors |

### Tariff board

| Type | Notes |
| --- | --- |
| `tariff-root` | accepts `rate-card`, `guideline`, `insurer-override` |
| `rate-card` | `{ rateCardId, cached: { code, status, effectiveFrom } }`; full view = import, validate, diff, publish with a start date (domain API; active and retired are derived from `valid_during`) |
| `guideline` | `{ guidelineId, cached: { code, status, effectiveFrom } }`; full view = override rules, disclosure rules, validate, publish |
| `insurer-override` | `{ insurerOverrideId, cached: { insurer, code, status, effectiveFrom } }`; full view = override rows, validate against the guideline, publish |

Heavy tables/forms in these full views are first-party React views (same realm, cookie auth, `credentials: "include"` — same-origin with the API). **Not** iframe apps: opaque-origin iframes get no cookies and no host auth channel. Iframe cards remain for third-party/embeddable tools only.

All `*-ref`/domain-backed types follow one rule: `isValid` requires only ids + cached summary; `summarize` reads cache only (pure); the view refreshes the cache through a pure `refresh` action (`setData` from the fetched result), so UI and assistant share one code path and thumbnails never block on network.

## 6. Backend (single deployable, two surfaces)

**Surface A — ChloroFilOS contract** (`contract/openapi.yaml`, `asyncapi.yaml`): L0 document, L1 tree, L2 sync (outbox, pull/push, `mutationId` dedupe), L3 SSE stream (+ `stream-ticket` if bearer), L4 share, features `schemasWrite`, `export`/`import`, `activity`, `notifications` (+ connectors), `assistant`; `GET /capabilities`, `GET /me`, people directory, watches.

- Implementation notes from the contract README: sibling order `(orderKey,id)` bytewise → Postgres `COLLATE "C"`; `rev` changes on every write; per-workspace monotonic `checkpoint` (sequence); remember `mutationId`s for `limits.mutationIdRetentionSeconds`; SSE needs a runtime that holds long connections cheaply (Node) → **Node/TypeScript backend**.
- Bootstrap from `contract/fake/server.mjs` (Node built-ins, in-memory, implements all levels incl. notifications/watches/delivery log): fork it into the real server by swapping storage for Postgres; keep it as the dev/CI double. `npm run contract:fuzz` (Schemathesis) in CI against the real server.
- Auth declared in `/capabilities`: `cookie` + CSRF (same-origin, SPA) — passwordless only: OTP (WhatsApp/SMS), magic link, passkeys, OAuth/OIDC (any method for any role, `OQ-39`), TOTP second factor, recovery codes; per-role recommendations and MFA policy per doc 05 §2; sign-in UI is the backend's (framework scope excludes it). `getToken` bearer remains available for the Android wrapper if needed.
- Assistant: `POST /workspaces/{ws}/assistant/turns` streams AG-UI-style SSE; backend holds provider credentials and vendor choice (decision 89: no client keys). Stateless per request; never executes tools (client runs them through the registry). Prompt/context policy: ≤16 KB context, ≤25 tool calls/turn (framework budgets). Models by tier: cheap/fast for field mapping, larger for multi-step; pick current model IDs at build time.
- Notification connectors: declare `whatsapp` (`connect: form`, `configSchema`, `secretFields`), `sms`, `email`, `webhook`; delivery logged; signed webhook bodies (`X-Chlorofil-Signature`).

**Surface B — Domain API** `/api/v1` (OpenAPI, separate file `contract-domain/openapi.yaml`, same lint/types-drift/Schemathesis toolchain): tariff (rate cards lifecycle, active card, catalog/schema), quotes (`POST /quotes` verify+persist+PDF, `GET /quotes/{id}/pdf`), partners/KYC/documents, policies/import, commission rules/entries, payouts/TDS/GST, reports, extraction (`POST /extract/policy` → draft), admin. Content of docs 04–06 applies; resource list unchanged, auth/session shared with surface A.

**Data**: PostgreSQL for full deployments. The personal SQLite adapter and shared database isolation requirements are specified in doc 20 §§2 and 12. The following PostgreSQL design applies to full deployments. Workspace tables for the contract (cards `rev`, `order_key COLLATE "C"`, tombstones, outbox log, grants, links, notifications, watches, activity) + domain tables from doc 05 with FKs, exclusion constraints on effective-dated rate cards/commission rules, and FORCE RLS keyed by actor kind (partner, agent/customer, staff, auth; doc 05 §11). Workspace content and the domain records (eight context schemas, doc 05) are separate schemas; cross-reference by id only.

## 7. Repository and process (adopt the chlorofil conventions)

```text
calc-v2/
├── apps/web/                 ChloroFilOS app (Vite + React + TS + Tailwind, `chlorofil` preset)
│   └── src/app/{types,views,strings.ts,seed.ts,main.tsx}   (mirrors src/example/)
├── packages/calc-core/       pure engine + tariff types + golden vectors (no I/O; decimal.js only)
├── packages/domain-types/    generated from contract-domain/openapi.yaml
├── apps/api/                 Node/TS backend (contract surface + domain surface)
├── contract-domain/          openapi.yaml, redocly.yaml, schemathesis.toml
├── e2e/                      Playwright-library node scripts (framework style), run.mjs
└── specs/                    this folder
```

- **Consuming the framework** (author's guide, "A host app outside this repo"): packages are private and unpublished, so the app **builds against a checkout of `chlorofil-os/`** pinned at `bce3016` (git worktree or submodule at `vendor/chlorofil`), not an npm link:
  - Vite: `resolve.alias["@"]` = the checkout's `src`; the checkout's `node_modules` (React, `@vitejs/plugin-react`, Tailwind) may serve the app.
  - `src/cards/index.ts` imports `./demo` (dev-only counters needing Vue/Svelte/Solid/Lit plugins): resolve `./demo` to `export const demoTypes = []`, as `vite.config.ts`'s `demoCards()` does outside the dev server.
  - Tailwind: the framework ships a Tailwind 3 style JavaScript preset (`presets: [chlorofilPreset]`, `content: [<app files>, ...chlorofilContent]`; a static preset import and no top-level `await`). `apps/web` is on Tailwind 4 (`@tailwindcss/vite`), which no longer finds a JavaScript config by itself: the app's CSS entry must load it with `@config "./tailwind.config.js"`. Whether the preset renders identically under Tailwind 4 is checked in P0 before any view is built; if it does not, `apps/web` pins the framework's Tailwind major *(confirm)*.
  - CSS: `import "@/index.css"` (theme tokens, spec §13.4).
  - TypeScript: copy `tsconfig.app.json`'s flags (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`, …), map `@/*` to the checkout, `types: ["vite/client"]`.
  - Production builds have no `window.__chlorofil`; e2e drives the shell by roles/names (`article[data-chlorofil-card]` tiles with "Open", "Card actions", "Zoom out", Plus by `strings.addType`, menu entries as flat items incl. `New from template ▸ <title>`).
  - Never patch the framework from here; gaps go to its `specs/app-requirements.md` "Requested by applications" section as framework items (§8). Moving to published packages later (owner decision 3) replaces the alias with a dependency.
- **Rules carried over** (their CLAUDE.md): strict TS flags (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`), ESLint boundary rules (core ← shell-common ← components/cards ← shell), Tailwind utilities only (no hand CSS), block comments on definitions only, minimal runtime deps (`react`, `react-dom`, `lucide-react` + app needs justified), data without `null` members (merge-patch), pure parts of types in view-free files, one command path (every state change a registry tool).
- **CI**: a Gitea Actions workflow on the lab runners runs `npm run check`, the e2e suite of the phase and the contract tests on every push *(confirm the runner labels)*.
- **Flow**: build → commit on `main` → `npm run check` + the phase's suite → fix → push. `npm run check` = lint, format check, build, unit tests, comment audit, package builds and the contract check (the framework's own chain; calc-v2 adds the same for its domain contract). Worktrees only for real parallelism.
- **Infra**: their pattern — dev box LXC with systemd services; prod container deploy script (`deploy/lxc/deploy.sh` model: build image, deploy, host port, `config.json` runtime config incl. `assistant.endpoint`). Postgres as a second container. Refuse dirty-tree deploys; tag by SHA.

## 8. Framework needs (do not patch; filed in chlorofil's `specs/app-requirements.md`, "Requested by applications")

| # | Need | Used by | Status in framework | Workaround until built |
| --- | --- | --- | --- | --- |
| ~~N1~~ | `ctx.read` / `ctx.query` / `ctx.watch`, Filtered view (G11) | portfolio/report cards, "my quotes this month" | **Built** on `origin/main` (Phase 12, decisions 112, 137–142); a Filtered view tile shows filters, not a match count (thumbnails have no `data`); app types with fixed queries count on the tile | — |
| N2 | Server-backed/async tools reachable by the assistant | assistant querying partner/commission data, saving quotes | out of scope (spec §15) | view-level fetch + pure `adopt`/`refresh` actions; optional separate domain MCP edge for external agents (spec §20.9) |
| ~~N3~~ | Date-dependent summaries (G4) | days-to-renewal, KYC expiry chips | **Built** in 0.4.1: `env.now`, `wakeAt`, `onWake` (used by `types/tariff-board/ref.ts`) | — |
| N4 | Non-sum fact aggregation (G7: min/max/date) | next renewal, earliest licence expiry, cheapest premium | open gap | compute in the parent's own `summarize` over direct children |
| ~~N5~~ | Multi-workspace per user | one login with agent book + operations board | **Built** (Phase 11, decisions 105–108, 143); off outside `?workspaces` unless the mount enables it; WC shell watch list follows the first workspace (open leftover) | — |
| N6 | Per-subtree templates (G1 remainder) | per-class quote presets | open | one template set; presets as quote `defaultData` by `vehicleClass` |
| N7 | Field-level read restriction inside a card | PII/KYC in cards | not provided (data opaque, all readers see all) | keep PII/KYC out of cards; ids + cache only |
| N8 | Phase 10 (WebMCP/A2UI, Chrome AI/BYOK) | optional | blocked on owner decision 2 | not used; backend-held key per decision 89 |
| N9 | A root card type per workspace (directory entry or `rootTypes[]` on the mount) | partner desk, operations board, tariff board (C-5) | not provided: one `rootType` per mount; another stored root is replaced by a fresh seeded workspace (framework spec 09-architecture §5) | the server provisions and lists only `book` workspaces (WS-07, `MOUNTED_ROOT_TYPE`) |
| N10 | The active workspace id in the view context | Get Quotation's `source_workspace_id` | not provided | parse `#/w/<ws>` from the location (`calculator/save.ts`) |

None blocks any phase. N3/N4 only shape how renewal/expiry chips and "cheapest" facts are computed (in the type's own `summarize` or view). Filed in chlorofil's `specs/app-requirements.md` ("Requested by applications", 2026-12-22): N2, N4, N6, N7, N9, N10; N1, N3 and N5 need nothing. N9 blocks the desk, board and tariff-board workspaces.

## 9. AI features on this stack

| Doc-12 feature | Implementation |
| --- | --- |
| AI-3 conversational quote entry | assistant card scoped to a client/vehicle/book; tools `card.quote.setInput`, `calculate`, `card.client.setContact`, `workspace.card.create`; destructive calls confirm; undo via audit; **numbers only from `calculate`** |
| AI-4 explain premium | assistant reads the quote's `describe()` (≤2 KB, `chlorofil://card/<id>`) containing `lines`; may not edit totals (tool scope read-only) |
| AI-1 policy PDF → booking | domain endpoint `POST /extract/policy` (upload → object storage → AP-19 extraction → structured draft + confidence); the view shows the draft form prefilled, user confirms → `POST /policies`; assistant not involved; OD+TP=net checks enforced server-side |
| AI-2 tariff import assistant | backend job produces a **draft rate card**; deterministic validator (doc 03 §10); tariff admin validates and a second admin publishes |
| AI-5 anomaly review | server rules → notifications (`kind: anomaly.commission`, `anomaly.kyc`) to finance via `workspace.notify` |
| AI-6 NL reports | read-only reporting views behind a domain MCP/HTTP edge with RLS; show generated SQL; in-workspace questions ("open quotes this month") use `workspace.card.query`, which the assistant already has |

Eval set: NL→fields cases written from the golden vectors; sample policy PDFs (synthetic or masked). Model-output validation = the same `isValid`/JSON Schema subset the registry uses.

## 10. Phases (their style: scope, then phase suite; pick order by priority, ask only on material trade-offs)

| Phase | Scope | Exit |
| --- | --- | --- |
| P0 Foundations | monorepo, framework checkout pinned at `bce3016` with the `@` alias/Tailwind/tsconfig wiring (§7), `check` + CI, contract-domain skeleton, fake backend forked with Postgres stub, runtime `config.json`, dev box services | `npm run check` green; app mounts the shell with a seeded `book` |
| P1 Engine & tariff | `calc-core` (9 classes, comp/LO, tax groups, rounding policies), rate-card model + import/validate from the seed file (doc 09), golden vectors G1–G4, property tests | golden vectors and invariants green (doc 10) |
| P2 Quote cards | types `book/client/vehicle/quote/comparison`, schema-driven calculator view, `calculate`/`adopt`, offline rate-card cache, Get Quotation → server verify + PDF, share via L4, seed workspace, `strings`, e2e `quote-criteria`, `compare-criteria` | agent quotes → PDF → share end to end on the fork backend |
| P3 Real backend | Node server: contract L0–L4 + activity/notifications/people/watches/schemas on Postgres, auth (OTP + passkeys, cookie/CSRF), connectors (WhatsApp/SMS/email), Schemathesis in CI, LXC deploy | contract:fuzz green; two-device sync; share link redeem |
| P4 Assistant | `createAssistantTurn` via AP-19, scope + tools for quoting, eval set, confirmation rules, cost/latency limits | scripted + live evals pass |
| P5 Partners & policies | domain tables, partner/KYC console views, `desk` and `board` roots as separate workspaces (Phase 11), Filtered views over `ctx.query` for pinned policies/partners, policy booking + import, document store, AI-1 extraction, MIS tables (server-paginated) | operations books/imports without DB access; partner sees own business only (RLS tests) |
| P6 Finance | commission rules + resolver, entries, TDS/GST, payout batches (maker-checker), statements, scheduled reminders via `workspace.notify`, exports | one month reconciled end to end |
| P7 Seed, pilot & launch | doc 09 seed data, pilot, Android TWA/Capacitor wrapper if store presence needed | doc 10 §9 go-live checklist |

P1–P2 (+P3 for auth/persistence) deliver the calculator before any MIS work.

## 11. Cross-document decisions

| Item | Decision |
| --- | --- |
| Doc 06 API | two surfaces (ChloroFilOS contract + domain API) behind one auth |
| Doc 07 UI | card-based shell, domain wording via `strings`; calculator = `quote` card full view; MIS consoles = full views of `*-ref` cards |
| Doc 03 engine API | TS: `calculate(request, bundle, options) → CalcResult`, pure (`bundle` = rate card + guideline + optional insurer override; `options` = as-of date + rounding policy; doc 03 §1) |
| Units and dependencies | docs 14–19: atomic units, their HLD/LLD, the dependency graph and build order; phases below map to unit tiers in doc 14 §8 |
| ADR-05 | preview client-side (same code), **authoritative on Get Quotation** (verify + persist) |

## 12. Defaults taken (state once, change on request)

| ID | Default |
| --- | --- |
| C-1 | Build on the published npm packages `@chlorofil-os/core` and `@chlorofil-os/react` at exact version `0.4.1`, with their peer versions (React 18.3, Tailwind 3); no checkout, no `@` alias (owner decision, 2026-12-11) |
| C-2 | Backend = Node/TS on Postgres, forked from the contract fake |
| C-3 | Hybrid data split as §3 (cards = working surface; domain store = record) |
| C-4 | Android = PWA wrapper only if store listing is a requirement |
| C-5 | One workspace per person, with a card per role in it (board, desk, tariff board); replaces one workspace per role, which the framework cannot mount (N9) |
| C-6 | Partner portal = same shell, `desk` card; no separate app |
| C-7 | **Confirmed by owner:** the GitHub line (`origin/main`) is the canonical chlorofil and the only source for calc-v2 |
| C-8 | **Confirmed by owner:** calc-v2 is a new, separate project based on chlorofil (sibling repo, framework consumed from the pinned `origin/main` checkout; decision 110's separation holds) |
| C-9 | **Confirmed by owner:** HTTP framework = Fastify (refines C-2: the real server is forked from the contract fake's behaviour, not its Node-built-ins code). JSON-schema validation is Fastify core and OpenAPI generation the `@fastify/swagger` plugin; SSE for assistant turns |
| C-10 | **Confirmed by owner:** Postgres access = Kysely (typed SQL builder) with plain SQL migrations. Exclusion constraints, RLS, `numeric` and `COLLATE "C"` stay hand-written SQL; `pg` returns `numeric` as strings |
| C-11 | **Confirmed by owner:** background jobs on full deployments = pg-boss (Postgres-backed). No Redis dependency; covers reminders, PDF generation, rate-card import |
| C-12 | **Confirmed by owner (revised):** package manager = npm workspaces (`packages/calc-core`, `apps/web`, `apps/api`), matching the framework's `npm run check` flow (§7). pnpm was considered and deferred: it would need a framework change (CI, Dockerfile, install tests, an undeclared `esbuild`) *(confirm)*; revisit only as a framework-owner item |
| C-13 | Default (change on request): Zod at the edges with types generated from OpenAPI (feeds the types-drift check); `decimal.js` inside `calc-core` for money and rates (never floats); PDFs rendered with Playwright `page.pdf()` |

Open (material): none. Pin bump policy: move the pinned `origin/main` commit deliberately (after the framework's `check` and e2e are green there), never track a moving branch.
