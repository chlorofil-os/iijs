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

## State

P0 skeleton (the shared conventions, the seven tags and the operations of the calculator path:
`/app-config`, catalog reads, `/tariff/bundle`, quotes and comparisons), the tariff
administration, and the MIS operations the partner, policy, commission, payout, renewal and
report handlers serve (doc 06 §5 to §7 and `/dashboard/{name}`). Each later phase adds the doc 06
rows it builds; `/policies/export` and `/extract/policy` wait for their handlers. The MIS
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
| `npm run contract:test` | Checks `schemathesis.toml` against the bundled contract: every status an operation documents for a readable request is an expected answer to valid input, every documented refusal an expected answer to invalid input; each create accepting `Idempotency-Key` says what a repeat answers. Needs `contract:bundle` first. |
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

The runner and its script (`npm run contract:fuzz`) belong to `OPS-03`. Until it exists, one run
by hand in the dev environment, with the Schemathesis version the framework's contract uses:

```sh
docker run --rm --network host -v "$PWD/contract-domain:/contract:ro" \
  -e CONTRACT_FUZZ_BASE_URL -e CONTRACT_FUZZ_TOKEN \
  schemathesis/schemathesis:4.31.0 \
  --config-file /contract/schemathesis.toml run /contract/openapi.yaml
```

Schemathesis flags change between major versions; check `schemathesis run --help` for the
installed one.

## Design preview

In the dev CT run `npm run contract:target` to build `dist/target.json`. This adds the planned AP-18 operations from `target-routes.txt` and calculator overrides to a copy of the published bundle. The preview excludes development sign-in. Role sets mirror the server matrix. Scope `own` adds only the caller’s partner and `partial` permits second-factor sessions. Changes to the matrix require reviewing the corresponding route, payload and step-up requirement here.

The preview is for review. Several success payloads remain open records, and the new control, billing, entitlements and branding APIs in docs 23–26 still need matrix entries. Verify response bodies, status codes, multipart handling and role tests against handlers before promoting an operation into `openapi.yaml` and regenerating DT-01. Keep the published client pinned to verified operations.
