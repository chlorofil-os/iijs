# contract-domain

The OpenAPI 3.1 document of the domain API at `/api/v1` (unit `CD-01`, specs/15). Doc 06 is the
prose it is written from; the server's route schemas, the generated types
(`packages/domain-types`, `DT-01`) and the contract tests (`OPS-03`) all read this file. The
ChloroFilOS contract (sync, share, activity, notifications) is a separate surface and is not
described here.

| File | Content |
| --- | --- |
| [openapi.yaml](openapi.yaml) | The document: paths, schemas, security schemes, examples. Hand-written YAML. |
| [redocly.yaml](redocly.yaml) | Lint rules: the recommended set plus the conventions below. |
| [schemathesis.toml](schemathesis.toml) | Conformance run: base URL, auth per role, checks and their expected statuses, operations not fuzzed. |
| [schemathesis.test.mjs](schemathesis.test.mjs) | Checks the expected statuses of `schemathesis.toml` against the statuses the contract documents. |
| [idempotency.test.mjs](idempotency.test.mjs) | Checks that each create accepting `Idempotency-Key` says what a repeat answers (the original record with `200`, or `409`) and documents that status (OQ-71). |
| [schemathesis-framework.toml](schemathesis-framework.toml) | Conformance run of the ChloroFilOS contract surface (`/api/chlorofil`): base URL, auth, seeded workspaces, expected statuses (OPS-03). |
| [strict.mjs](strict.mjs) | The closed copy of the response schemas the conformance run validates against, so an undocumented response member fails it (OPS-03). |
| [fuzz.mjs](fuzz.mjs) | `npm run contract:fuzz`: Schemathesis against the real server, both surfaces, one run per role (OPS-03). |
| [scenarios.mjs](scenarios.mjs) | The stateful assertions of `contract:fuzz`: a repeated `Idempotency-Key` saves one quote, each combination a class does not offer answers `422` `unsupported_combination` (OPS-03). |
| [strict.test.mjs](strict.test.mjs), [fuzz.test.mjs](fuzz.test.mjs), [scenarios.test.mjs](scenarios.test.mjs) | Check the closed copy, that the fuzzed framework operations, roles and configs match the server, and that each scenario fails on a stub that breaks its rule (OPS-03). |

## State

P0 skeleton (the shared conventions, the seven tags and the operations of the calculator path:
`/app-config`, catalog reads, `/tariff/bundle`, quotes and comparisons), the tariff
administration, and the MIS operations the partner, policy, commission, payout, renewal and
report handlers serve (doc 06 §5 to §7 and `/dashboard/{name}`), and the policy file extraction of
POL-04 (`/extract/policy`, `/extract/policy/{id}`). Each later phase adds the doc 06 rows it builds. The MIS
schemas carry the member names the routes answer today, some of them stored column names
*(confirm)*.

## Conventions

Every path follows doc 06 §1; the header of `openapi.yaml` lists the rules for an addition.

- Base path `/api/v1`, JSON. Dates `YYYY-MM-DD`, timestamps UTC with `Z`, ids UUIDs.
- Errors are `application/problem+json` (RFC 9457) with one shared `Problem` schema; every
  operation lists its error responses.
- Money is the `Money` schema (string, 2 decimal places), a percentage the `Percent` schema
  (string, 3 decimal places). No schema is `type: number`.
- Lists: `page[size]`, `page[after]` → `{ data, meta: { next, total? } }`; filters
  `filter[field]`; `sort`.
- `Idempotency-Key` on the creating POSTs doc 06 names (`/quotes`, `/policies`,
  `/payout-batches`).
- Security schemes `cookieSession` (with the CSRF header on unsafe methods) and `bearer`.
  `x-roles` on each operation lists the roles that may call it.
- `ETag` / `If-None-Match` on catalog, schema and tariff bundle reads; `429` with `Retry-After`.
- One tag per doc 06 section; one operation per table row, `operationId` = `<tag><Verb><Noun>`.
  A stored column name is never an API field name.
- Changes within `/v1` are additive; a removal needs `Deprecation` and `Sunset` headers first.
- The version stays 3.1 until lint, type generation and Schemathesis all read 3.2.

## Commands

Run them in the dev environment, never on the host (`dev-stack/ssmd exec app <command>`, from
the repository root).

| Command | What it does |
| --- | --- |
| `npm run contract:lint` | Lints `openapi.yaml` with `redocly.yaml`. This also validates every example against its schema. |
| `npm run contract:bundle` | Resolves every `$ref` and writes one file, `contract-domain/dist/openapi.json` (not committed). |
| `npm run contract:test` | Checks `schemathesis.toml` against the bundled contract: every status an operation documents for a readable request is an expected answer to valid input, every documented refusal an expected answer to invalid input; each create accepting `Idempotency-Key` says what a repeat answers. The closed response schemas and the inputs of `contract:fuzz` are checked too. Needs `contract:bundle` first. |
| `npm run contract:types` | Types drift (OPS-03): regenerates the types into a temporary directory and fails when they differ from `packages/domain-types/src/generated.ts`; `npm run check` runs it through the package check. |
| `npm run contract:fuzz` | Schemathesis against the real server, below. Not part of `npm run check`. |
| `npm run check` | Runs the three, before the workspace checks. A lint error fails it. |

## Contract tests

Schemathesis runs against the running server with a seeded test database, once per role, and
never against production (`OPS-03`, doc 10 §3). `schemathesis.toml` reads two environment
variables:

| Variable | Value |
| --- | --- |
| `CONTRACT_FUZZ_BASE_URL` | origin and base path of the server under test, ending in `/api/v1` |
| `CONTRACT_FUZZ_TOKEN` | bearer access token of the role's seeded test user |

A schema-valid request is not always an accepted one: the capability rules per vehicle class
answer `422`, the rate limiter `429`, a quote in the wrong state `409`. `schemathesis.toml` lists
these as expected statuses of the `positive_data_acceptance` check; an operation that documents a
new status of this kind needs it added there, and `contract:test` fails until it is.

`npm run contract:fuzz` (`OPS-03`, [fuzz.mjs](fuzz.mjs)) is the runner. It needs a migrated and
seeded database behind `DATABASE_URL`, and Docker or uv for Schemathesis 4.31.0 (the version the
framework's contract uses). It runs in CI after `npm run check`, or by hand in the dev
environment:

1. Self-check, per surface: a stub answers `GET /api/v1/app-config` and
   `GET /api/chlorofil/capabilities` with a member the contract does not document; the run must
   fail on each, or nothing else runs.
2. For each role: the API starts in development mode with the development sign-in holding only
   that role (`contract-fuzz.<role>@calc-v2.test`), signs in for a bearer token and seeds the
   role's workspace. Then the scenarios of [scenarios.mjs](scenarios.mjs) run: `POST /quotes`
   sent twice with one `Idempotency-Key` must answer `201` then `200` with the same quote, and
   every combination the served capability excludes (a policy variant or a zone the class does
   not offer) must answer `422` `unsupported_combination` from `POST /quotes/calculate` and
   `POST /quotes`. Schemathesis tolerates both answers, so it cannot assert them. Then
   Schemathesis runs the domain API (`schemathesis.toml`) and the ChloroFilOS contract at
   `/api/chlorofil` (`schemathesis-framework.toml`, only the routes the server mounts). The
   development sign-in is refused in production, so the run cannot reach a production server;
   the script also refuses `NODE_ENV=production`.

Both runs validate responses against a closed copy ([strict.mjs](strict.mjs)):
`dist/openapi.strict.json` for the domain API, and `dist/framework.strict.json` for the framework
contract (bundled to JSON by Redocly first; its published response schemas are open). Every
response object schema is closed (`unevaluatedProperties: false` where it lists members and says
nothing of others), so a response member the contract does not document fails the run with the
request that produced it. The published contracts stay as written.

| Variable | Default |
| --- | --- |
| `CONTRACT_FUZZ_RUNNER` | `docker` (official image, host network); `uvx` runs it through uv |
| `CONTRACT_FUZZ_PORT` | `3190`, the port of the server under test |
| `CONTRACT_FUZZ_FRAMEWORK_SPEC` | the framework's `contract/openapi.yaml` at the tag of the installed `@chlorofil-os/core`; a file path or URL |

Extra arguments go to every `schemathesis run` (`npm run contract:fuzz -- --max-examples 20`).
Schemathesis flags change between major versions; check `schemathesis run --help` for the
installed one.

## Design preview

In the dev CT run `npm run contract:target` to build `dist/target.json`. This adds the planned AP-18 operations from `target-routes.txt` and calculator overrides to a copy of the published bundle. The preview excludes development sign-in. Role sets mirror the server matrix. Scope `own` adds only the caller’s partner and `partial` permits second-factor sessions. Changes to the matrix require reviewing the corresponding route, payload and step-up requirement here.

The preview is for review. Several success payloads remain open records, and the new control, billing, entitlements and branding APIs in docs 23–26 still need matrix entries. Verify response bodies, status codes, multipart handling and role tests against handlers before promoting an operation into `openapi.yaml` and regenerating DT-01. Keep the published client pinned to verified operations.
