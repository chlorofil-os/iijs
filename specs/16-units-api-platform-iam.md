# 16 — Unit Designs: backend platform and IAM

HLD and LLD of the units `AP-00` to `AP-20` and `IAM-01` to `IAM-10` catalogued in [doc 14](14-module-dependency.md) §3.2 and §3.3. Docs 05 (data model), 06 (API) and 08 (security) remain the source of the rules and win on any conflict; this document says where each rule lives and what it may call.

Code layout: `apps/api/src/platform/<unit>/` and `apps/api/src/iam/<unit>/`. Every unit exports only through its `index.ts`; no deep imports (doc 14 §2). "**base**" means `AP-01` config, `AP-02` db, `AP-05` http, `AP-07` audit, `AP-15` observability, `AP-18` authz. Values the specs do not give are marked *(confirm)* rather than invented.

---

## Part A — Platform (`apps/api/src/platform`)

## AP-00 `server` — composition root: builds units, registers ports and routes, runs as `web` or `worker`

**HLD:**

- **Purpose:** the only unit that knows every module. Builds units in dependency order (doc 14 §8), wires ports (doc 14 §6), event handlers (doc 14 §5) and routes, then starts one process role.
- **Owns:** `apps/api/src/server.ts`, `apps/api/src/main.ts`; no tables.
- **Public interface:** `buildServer(config, role)`, `start()`, `stop()`; CLI `node dist/main.js --role web|worker`.
- **Depends on:** every backend unit · **Used by:** OPS-03, OPS-04, OPS-05.
- **Requirements:** doc 02 §6 (app nodes and workers from one image), NFR-3 · **Phase:** P0

**LLD:**

- **Files:** `src/main.ts`, `src/server.ts`, `src/wiring/ports.ts`, `src/wiring/events.ts`, `src/wiring/routes.ts`.

```ts
type ProcessRole = "web" | "worker";
interface Server { start(): Promise<void>; stop(): Promise<void> }
function buildServer(config: Config, role: ProcessRole): Promise<Server>;
```

- **Behaviour:**
  1. Load `AP-01` config; fail fast on a failed boot check.
  2. Construct units tier by tier; each unit factory receives only the units it lists as dependencies in doc 14 §3.
  3. Register port implementations: `PrincipalEnricher`, `Anonymiser`, `DataExporter`, `Purger`, `DocumentOwnerPolicy`, `WorkspaceProvisioner`, `StepUpAction`.
  4. Register event handlers per doc 14 §5.
  5. `web`: register routes (`/api/v1` and the contract surface), listen. `worker`: start pg-boss workers and schedules (`AP-08`, `AP-20`), no HTTP listener except health.
  6. `stop()`: stop accepting requests, drain in-flight requests and jobs, close the pool.
- **Errors:** none of its own; a wiring error aborts start-up with a logged cause.
- **Tests:** server builds in both roles with a test database; every port has exactly one registration set; route table equals the `AP-18` matrix keys (no unguarded route).

## AP-01 `config` — typed environment and runtime config, boot-time checks

**HLD:**

- **Purpose:** one typed, validated, immutable config object; secrets only from the environment or secret manager.
- **Owns:** `src/platform/config/`; `.env.example` (no values). No tables.
- **Public interface:** `loadConfig(env): Config`, `Config` type.
- **Depends on:** — · **Used by:** every backend unit.
- **Requirements:** S7 (env checks at boot, debug off), S11 (no secrets in repo), doc 02 §7 Config/Secrets · **Phase:** P0

**LLD:**

- **Files:** `config/index.ts`, `config/schema.ts`.

```ts
interface Config {
  env: "development" | "staging" | "production";
  http: { host: string; port: number; publicOrigin: string; trustedProxies?: string[] }; // TRUSTED_PROXIES, doc 20 §7
  db: { appUrl: string; readonlyUrl: string; poolMax: number };
  crypto: { pepper: Secret; kek: KekConfig; activeKeyVersion: number };
  storage: StorageConfig; notify: NotifyConfig; llm: LlmConfig; oauth: Record<string, OAuthClientConfig>;
}
function loadConfig(env: NodeJS.ProcessEnv): Config; // throws ConfigError listing every bad key
```

- **Behaviour:**
  1. Parse with Zod; report all invalid keys at once; never log a secret value.
  2. Boot checks in `production`: HTTPS `publicOrigin`, debug off, pepper and key-encryption key present, the app connection role is `calc_app` (not `calc_migrator`).
  3. The object is frozen; no unit reads `process.env` directly.
  4. Business settings (branding, toggles, legal details) are **not** here: they are `platform.settings` (`AP-11`).
- **Errors:** `ConfigError` at start-up only.
- **Tests:** missing or malformed keys rejected with all names listed; secrets redacted in the error; production checks.

## AP-02 `db` — pool, Kysely instance, `withTransaction(actor, fn)`, generated types

**HLD:**

- **Purpose:** the only way to reach PostgreSQL. Opens transactions and sets the actor settings that row-level security reads.
- **Owns:** `src/db/` (generated `types.ts`, `pg-types.ts`), the pools. No tables.
- **Public interface:** `withTransaction(actor, fn)`, `withReadonly(fn)`, `Db` (Kysely transaction type), `Actor`.
- **Depends on:** AP-01 · **Used by:** every unit that stores data.
- **Requirements:** doc 05 §11.2, §11.3; S6; doc 14 §2 rule 6 · **Phase:** P0

**LLD:**

- **Files:** `platform/db/index.ts`, `platform/db/transaction.ts`, `src/db/types.ts` (generated by `gen-types.mjs`).

```ts
type ActorKind = "staff" | "system" | "partner" | "agent" | "authentication";
interface Actor { kind: ActorKind; userId?: string; partnerId?: string }
function withTransaction<T>(actor: Actor, fn: (trx: Db) => Promise<T>): Promise<T>;
function withReadonly<T>(fn: (db: ReadonlyDb) => Promise<T>): Promise<T>; // calc_readonly pool
function listen(channel: string, onNotify: () => void): () => void;         // one LISTEN connection per process
```

- **Behaviour:**
  1. `withTransaction` takes a connection (role `calc_app`), `BEGIN`, then `select set_config('app.actor_kind',$1,true), set_config('app.user_id',$2,true), set_config('app.partner_id',$3,true)`; runs `fn`; `COMMIT` or `ROLLBACK`.
  2. This is the **only** place that calls `set_config`; never `SET` or `set_config(…, false)` on a pooled connection. Settings revert at commit/rollback, so an unset connection matches no policy (fail closed).
  3. `actor` is derived server-side from the session (`IAM-04`), never from input. `system` is for jobs and seeds; `authentication` only for IAM units before a session exists.
  4. `pg` returns `numeric` as strings; money and percentages cross this boundary as strings and become `Money`/`Percent` (CC-01) in the caller. No float parsing.
  5. Nested calls reuse the outer transaction (savepoint) and may not change the actor.
  6. `withReadonly` uses the `calc_readonly` role: fixed-predicate policies, no PII columns (used by RPT-01).
  7. `listen` calls `onNotify` on every NOTIFY of `channel` (TAR-04 behaviour 6). All channels of a process share one dedicated `calc_app` connection, on `DATABASE_LISTEN_URL` when set (the primary directly: PgBouncer in transaction mode does not deliver NOTIFY, doc 20 §4), else `DATABASE_URL`. A broken connection is opened again after a growing delay (1 s to 30 s), and every handler is then called once, since a NOTIFY sent meanwhile is lost.
- **Errors:** maps unique/FK/exclusion/check violations to typed `DbConstraintError(constraintName)`; callers translate to problem codes.
- **Tests:** settings do not leak across transactions on one connection; unset settings return no rows; `calc_app` cannot update immutable tables; numeric round-trips as string.

## AP-03 `migrations` — SQL migrations, roles, the migration runner, comment and catalog checks

**HLD:**

- **Purpose:** the schema of record: eight context schemas, roles, RLS, immutability triggers.
- **Owns:** `apps/api/db/migrations/0001…0011*.sql`, `scripts/migrate.mjs`, `scripts/check-comments.mjs`, `platform.schema_migrations`.
- **Public interface:** `npm run db:migrate -w apps/api`, `npm run db:check-comments -w apps/api`, catalog tests.
- **Depends on:** AP-01 · **Used by:** AP-04, OPS-02, OPS-05.
- **Requirements:** doc 05 §0, §11; S17, S20 · **Phase:** P0

**LLD:**

- **Files:** as above; migrations: 0001 extensions/conventions, 0002 identity, 0003 catalog, 0004 tariff, 0005 quotes, 0006 partners/KYC, 0007 policies, 0008 commission/payouts, 0009 platform/audit, 0010 roles/RLS, 0011 readonly RLS hardening.

```ts
// scripts/migrate.mjs (plain node)
// for each file in order: if applied and sha256 differs -> REFUSE; if not applied -> run in one tx, record (name, sha256)
```

- **Behaviour:**
  1. Runs as `calc_migrator` with `app.actor_kind = 'system'`, only through `dev-stack/ssmd exec app` or the deploy step; never on the host.
  2. A changed file on a database that already applied it is refused. Before first release a migration may be edited in place and the dev database rebuilt (drop the eight schemas, re-run migrate and seed); after release changes are new numbered files.
  3. Every schema, table, column, function, sequence, trigger, constraint, index and policy has a COMMENT; `db:check-comments` fails otherwise.
  4. Catalog tests (doc 05 §11.5): RLS per actor kind on every scoped table; every FK has a covering index; immutable tables not updatable by `calc_app`; SECURITY DEFINER functions have a fixed `search_path`, owner `calc_definer`, EXECUTE only for `calc_app`; `calc_readonly` cannot widen its view; secret-column naming (`*_hash`, `*_encrypted`) and grants; owner-scoped uniques.
  5. Roles: `calc_migrator` (owns schemas, DDL only), `calc_app` (DML, no DDL, no BYPASSRLS), `calc_readonly` (SELECT, fixed policies), `calc_definer` (NOLOGIN, owns definer functions).
  6. Pending alignment with the corrected specs, doc 11 §3: M-1 `commission.entries.posted_on`/`tax_year`; M-2 `lower_deduction_*` on tax profiles; M-3 drop `aadhaar_encrypted`; M-4 band rule `lower < value ≤ upper`; M-8 invoice number ≤16 and per-supplier sequence scope; M-9 Bharat-series registration. (M-5, M-6, M-7 are seed items, AP-04; M-10 is AP-20.)
- **Errors:** runner exit codes; `REFUSING` on a changed applied file.
- **Tests:** the catalog tests above; a fresh database migrates from empty; rerun is a no-op.

## AP-04 `seed` — idempotent seed runner and the read-only tariff check

**HLD:**

- **Purpose:** load master data a fresh environment needs (doc 09) without ever changing a value by hand.
- **Owns:** `scripts/seed.mjs`, `scripts/check-tariff.mjs`, `scripts/lib/tariff-card.mjs`, `db/seeds/*.json`; reads `specs/reference/tariff-2022-23-seed.json` in place.
- **Public interface:** `npm run db:seed -w apps/api`; `npm run db:check-tariff -w apps/api -- <rate_card_code>`.
- **Depends on:** AP-03, CC-03, CC-11 · **Used by:** OPS-02, OPS-05.
- **Requirements:** doc 09; OQ-02, OQ-11, OQ-26; FR-C3 · **Phase:** P1

**LLD:**

- **Files:** as above; delta files `db/seeds/rate-card-RC-2024-01.delta.json`, `rate-card-RC-2025-09.delta.json` (to be written once the tariff worklist is confirmed).

```ts
// one unit = one transaction; result per unit: "created" | "unchanged" | "REFUSING"
type SeedUnit = () => Promise<"created" | "updated" | "unchanged">;
```

- **Behaviour:**
  1. Runs as `calc_migrator` with the `system` actor. No ledger table: each unit compares the database with its input; a second run reports `unchanged`.
  2. Units: verify `catalog.vehicle_classes` (9, created by migration 0003); upsert `catalog.insurers` (37; a renamed insurer keeps its slug); two disabled system users (maker and checker); rate cards; guideline cards.
  3. Rate cards (doc 09, M-5): `RC-2022-23` `[2022-06-01, 2024-01-05)`, `RC-2024-01` `[2024-01-05, 2025-09-22)`, `RC-2025-09` `[2025-09-22, )`. Later cards = previous content + delta file, generated, never typed. Each: import as draft → structural checks (CC-11) → checksum (SHA-256 over code and canonical content) → validated → published (approver ≠ creator).
  4. A draft left by an interrupted run is rebuilt. A validated or published card whose input no longer hashes to the stored checksum → `REFUSING`, nothing overwritten.
  5. Guidelines (M-6): `IRDAI-BASE-2022` `[2022-06-01, 2026-12-15)`; `IRDAI-2026-4LAYER` `[2026-12-15, )` with four-layer disclosure rows for `two-wheeler` and `private-car` only and two-section rows under `'*'`.
  6. The runner maps extraction-format keys (`od_rates`, `rate_pct`, `needs_review`, …) to database names; it never changes a value. `needs_review` → `is_review_required`.
  7. Not seeded: `commission.tax_rates`, `platform.settings` legal data, `platform.number_sequences` (doc 09 §3).
  8. `check-tariff` is read-only: recomputes the checksum and the CC-11 report for a stored card.
- **Errors:** non-zero exit with the failing unit and reason.
- **Tests:** second run writes nothing; changed input for a published card is refused; counts match doc 09 §2; the three cards do not overlap and leave no gap from 2022-06-01.

## AP-05 `http` — Fastify app, problem+json, request id, validation, pagination, idempotency keys, ETag, security headers

**HLD:**

- **Purpose:** the HTTP kernel every route uses, so conventions of doc 06 §1 are implemented once.
- **Owns:** `platform/http/`; no tables *(see idempotency note)*.
- **Public interface:** `createApp()`, `route(def)`, `problem(code, …)`, `paginate()`, `etag()`, `requireCsrf` hook.
- **Depends on:** AP-01, AP-15 · **Used by:** every unit with routes; AP-18.
- **Requirements:** doc 06 §1, §11; S10, S12, S15; C-9, C-13 · **Phase:** P0

**LLD:**

- **Files:** `http/app.ts`, `http/problem.ts`, `http/validation.ts`, `http/pagination.ts`, `http/idempotency.ts`, `http/headers.ts`, `http/csrf.ts`.

```ts
interface Problem { type: string; title: string; status: number; detail?: string; code: string;
                    errors?: Record<string, string[]>; request_id: string }
interface RouteDef<B, Q, R> { method: Method; path: string; body?: ZodType<B>; query?: ZodType<Q>;
  access: AccessRule /* AP-18 */; stepUp?: StepUpActionName; idempotent?: boolean; handler: Handler<B, Q, R> }
interface Page<T> { data: T[]; meta: { next: string | null; total?: number } }
```

- **Behaviour:**
  1. Errors are RFC 9457 `application/problem+json` with real statuses; `code`, `errors`, `request_id` are extension members. Internal exceptions are never echoed.
  2. Request schemas are explicit allow-lists (Zod at the edge, types from DT-01; Fastify JSON-schema validation and `@fastify/swagger` for OpenAPI). Unknown fields are rejected (S10).
  3. `X-Request-Id` accepted or minted; attached to logs, problems and audit rows.
  4. Cursor pagination: `?page[size]` (default 25) and `page[after]`; filtering `?filter[field]`, `sort=-created_at`.
  5. Money in and out as 2-dp strings; dates `YYYY-MM-DD`; instants UTC `Z`.
  6. `Idempotency-Key` on non-safe POSTs that create money or records (`/quotes`, `/policies`, `/payout-batches`). The specs name no table for idempotency keys: quotes dedupe on `quotes (owner_user_id, client_request_id)` and the others on natural uniques (policy number per partner and insurer; `commission.items.entry_id`). A general key store is not specified *(confirm)*; until then the hook passes the key to the handler, which maps it to the natural unique.
  7. Cookie sessions: state-changing methods require the CSRF token (double check against `iam.sessions.csrf_token_hash`); bearer requests skip CSRF. Explicit CORS origins, no wildcard.
  8. Headers: CSP, HSTS, `X-Content-Type-Options`; gzip; `ETag`/`If-None-Match` helper for catalog, schema and bundle.
  9. Caps: JSON body 256 KB, uploads 5 MB. `429` carries `Retry-After`. `Deprecation`/`Sunset` headers helper.
- **Errors:** `validation_failed` (422), `too_many_attempts` (429), generic 400/401/403/404/409/413/500 problems.
- **Tests:** problem shape and status for each class of error; unknown field rejected; CSRF required on cookie POST, not on bearer; body caps; ETag 304; no stack trace in any response.

## AP-06 `crypto` — token generation, SHA-256 and HMAC hashing, field encryption with key versions, constant-time compare

**HLD:**

- **Purpose:** the single implementation of every secret-handling primitive (doc 05 §0).
- **Owns:** `platform/crypto/`; no tables.
- **Public interface:** `randomToken`, `randomOtp`, `sha256`, `hmac`, `encryptField`, `decryptField`, `timingSafeEqual`, `signToken`/`verifyToken`.
- **Depends on:** AP-01 · **Used by:** IAM-03 to IAM-08, QUO-03, PRT-02, TAR-01 to TAR-03, WS-04.
- **Requirements:** S2, S3, S11; OQ-46; NFR-4 · **Phase:** P3

**LLD:**

- **Files:** `crypto/tokens.ts`, `crypto/hash.ts`, `crypto/envelope.ts`, `crypto/kek.ts`.

```ts
function randomToken(bytes?: number): string;        // CSPRNG, default 32 bytes, never < 16 (128 bit)
function randomOtp(): string;                         // 6 digits, CSPRNG, unbiased
function sha256(value: string | Uint8Array): string;  // for tokens with >= 128 bits of entropy
function hmac(value: string): string;                 // HMAC-SHA-256 with the server pepper, for low-entropy values
function encryptField(plain: string): Promise<Uint8Array>;   // [key version | wrapped data key | iv | ciphertext | tag]
function decryptField(blob: Uint8Array): Promise<string>;
function timingSafeEqual(a: string, b: string): boolean;
```

- **Behaviour:**
  1. `*_hash`: SHA-256 for session, refresh, magic-link and invite tokens; HMAC-SHA-256 with pepper for OTP codes, recovery codes, contact targets (`target_hash`), throttle keys and PAN (`pan_hash`).
  2. `*_encrypted`: envelope encryption. Value under an `AES-256-GCM` data key; the data key is wrapped by the key-encryption key selected at installation: (a) a symmetric key in the secret manager, KMS or protected host file for minimal installations, or (b) a public key whose private key stays in an external KMS/HSM (the app asks the KMS to unwrap). No client-held keys for server-read columns (OQ-46).
  3. The blob starts with a key-version prefix; decrypt selects the key by version; rotation = new active version, re-encrypt lazily or by job.
  4. All comparisons of secrets are constant-time. Session ids and tokens are CSPRNG, never UUID v7.
  5. `signToken` (HMAC, expiry inside) serves the non-PII quote QR verification token (QUO-03).
  6. Plaintext secrets are never logged; decrypt calls are audited by the caller where doc 08 requires access logging.
- **Errors:** `CryptoError` (internal 500, no detail to the client).
- **Tests:** known-answer vectors; tampered blob fails; old key version still decrypts after rotation; OTP distribution unbiased; naming test (only `*_hash`/`*_encrypted` columns carry outputs).

## AP-07 `audit` — the only writer of `platform.audit_log`

**HLD:**

- **Purpose:** mandatory append-only audit of every state change, in the same transaction as the change.
- **Owns:** `platform.audit_log` (INSERT-only; `audit_log_id bigint identity`).
- **Public interface:** `audit(trx, entry)`; route `GET /audit-log` (super_admin).
- **Depends on:** AP-02 · **Used by:** every unit that changes state.
- **Requirements:** FR-A7; doc 02 §7 Auditing; doc 05 §9; NFR-6 · **Phase:** P3

**LLD:**

- **Files:** `audit/index.ts`, `audit/routes.ts`, `audit/pii-fields.ts`.

```ts
interface AuditEntry { action: string; entityType: string; entityId: string;
  fieldChanges?: Record<string, { before?: unknown; after?: unknown } | "changed">; // "changed" for PII fields
  metadata?: Record<string, unknown> }
function audit(trx: Db, entry: AuditEntry): Promise<void>; // actor, role, ip, request id from request context
```

- **Behaviour:**
  1. One row: `occurred_at`, `actor_user_id` (NULL for auth failures), `actor_role_name`, `ip_address`, `request_id`, `action_name`, `entity_type`, `entity_id`, `field_changes`, `metadata`.
  2. PII rule: for PII fields only the **field name** is recorded (`"changed"`), never a value; non-PII fields carry before/after. The PII field list is code (`pii-fields.ts`) and tested against doc 05 §12 (PII confined to `users`, `partners.kyc`, `policyholders`, `quotes.subjects`).
  3. `audit()` requires the caller's transaction: change and audit row commit or roll back together (doc 14 §2 rule 5).
  4. Auth events use `entity_type` `user` or `session` with `metadata.method`, `metadata.reason`, `metadata.target_hash`; never the target or a code.
  5. No UPDATE or DELETE path exists (grants plus `platform.forbid_mutation()`).
  6. `GET /audit-log`: filter by actor, entity type/id, action, period; cursor pagination on `audit_log_id`.
- **Errors:** none of its own.
- **Tests:** a rolled-back change leaves no audit row; PII values never appear; update/delete of a row fails; every mutating route in the matrix produces a row (generated test).

## AP-08 `jobs` — pg-boss wrapper: queues, schedules, retries, dead letters

**HLD:**

- **Purpose:** background work on PostgreSQL (no Redis, C-11).
- **Owns:** the `pgboss` schema (managed by pg-boss); `platform/jobs/`.
- **Public interface:** `defineQueue`, `enqueue(trx?, queue, payload, opts)`, `schedule(name, cron, queue)`, `startWorkers()`.
- **Depends on:** AP-01, AP-02, AP-15 · **Used by:** AP-10, AP-13, AP-14, AP-16, AP-20, POL-03, POL-05, WS-05.
- **Requirements:** C-11; doc 08 §5 Reliability; FR-R4 · **Phase:** P2

**LLD:**

- **Files:** `jobs/index.ts`, `jobs/queues.ts`, `jobs/worker.ts`.

```ts
interface QueueDef<P> { name: string; schema: ZodType<P>; retryLimit: number; retryBackoff: boolean;
  deadLetter: string; handler(payload: P, ctx: JobContext): Promise<void> }
function enqueue<P>(trx: Db | null, queue: QueueDef<P>, payload: P, opts?: { singletonKey?: string; startAfter?: Date }): Promise<string>;
```

- **Behaviour:**
  1. With `trx`, the job row is written through the caller's connection, so it exists only if the caller commits (this is how AP-16 gets "event in the same transaction").
  2. Handlers run in the `worker` role under the `system` actor (`withTransaction({kind:"system"})`); payloads carry ids and non-PII facts only.
  3. Retries with exponential backoff; after `retryLimit` the job moves to the queue's dead-letter queue and raises an alert metric. Retry counts and backoff values per queue are not given by the specs *(confirm)*.
  4. Delivery is at least once: every handler is idempotent (on job id or a business key); on a queue defined `exclusive`, `singletonKey` allows one waiting, retrying or running job per key (elsewhere it only names the job). `latestState(trx, queue, key)` tells what became of the newest job of a key.
  5. Cron schedules for reminders and housekeeping; time zone of business schedules is IST.
  6. A queue backlog never blocks request handling (PDF backlog does not block calculate).
- **Errors:** handler exceptions → retry; validation failure of a payload → dead letter at once.
- **Tests:** job absent after caller rollback; retry then dead letter; singleton; handler idempotency harness.

## AP-09 `storage` — object storage adapter, signed URLs

**HLD:**

- **Purpose:** private bytes behind one interface (S3-compatible bucket).
- **Owns:** `platform/storage/`; the bucket. No tables.
- **Public interface:** `put`, `get`, `signedGetUrl`, `delete` (retention only).
- **Depends on:** AP-01 · **Used by:** AP-10 (the only domain-facing caller).
- **Requirements:** S8, S9; ADR-09 · **Phase:** P2

**LLD:**

- **Files:** `storage/index.ts`, `storage/s3.ts`, `storage/memory.ts` (tests).

```ts
interface ObjectStore {
  put(key: string, body: Readable, meta: { mediaType: string; sizeBytes: number; sha256: string }): Promise<void>;
  get(key: string): Promise<Readable>;
  signedGetUrl(key: string, ttlSeconds: number, downloadName?: string): Promise<{ url: string; expiresAt: string }>;
  delete(key: string): Promise<void>;
}
```

- **Behaviour:**
  1. Keys are random (CSPRNG) and opaque; never derived from user input, file name or owner id.
  2. The bucket is private; no public ACL, no listing. Bucket versioning on (doc 02 §7 Backups).
  3. Signed URLs are short-lived (10 minutes for documents and PDFs) and issued only by AP-10 after authorisation.
  4. Data region: India (doc 08 §4 sector rules).
- **Errors:** `StorageError` (500/503 problem, no provider detail).
- **Tests:** contract test run against the memory and S3 adapters; URL expires; unsigned access denied.

## AP-10 `documents` — `platform.documents`: upload, versions, scan status, verification, download by id

**HLD:**

- **Purpose:** one document store for partner KYC files, policy files and quote PDFs.
- **Owns:** `platform.documents`.
- **Public interface:** `upload`, `storeGenerated`, `list`, `signedDownload`, `setVerification`; event `DocumentScanned`; port `DocumentOwnerPolicy` (declared); implements `Purger`.
- **Depends on:** AP-02, AP-07, AP-08, AP-09, AP-16 · **Used by:** CAT-01, PRT-02, POL-02, POL-03, POL-04, QUO-03, AP-14, COM-06.
- **Requirements:** FR-P3, FR-M4, FR-Q4; S8, S9; doc 05 §9 · **Phase:** P2

**LLD:**

- **Files:** `documents/index.ts`, `documents/sniff.ts`, `documents/scan.ts`.

```ts
type Owner = { partnerId: string } | { policyId: string } | { quoteId: string } | { batchId: string };
interface DocumentOwnerPolicy { canUpload(p: Principal, o: Owner, type: string): Promise<boolean>;
  canRead(p: Principal, o: Owner): Promise<boolean>; canVerify(p: Principal, o: Owner): Promise<boolean> }
function upload(trx: Db, p: Principal, owner: Owner, type: DocumentType, file: Upload): Promise<DocumentRef>;
function signedDownload(p: Principal, documentId: string): Promise<{ url: string; expires_at: string }>;
```

- **Behaviour:**
  1. Exactly one owner (`num_nonnulls(partner_id, policy_id, quote_id, batch_id) = 1`). Types: partner `aadhaar` (masked copy only), `pan`, `licence`, `bank_passbook`; policy `current_policy`, `prior_policy`, `rc`, `vehicle_photo`; quote `pdf`; batch `invoice` or `statement` (generated only, access via COM-06).
  2. Upload: size ≤ 5 MB; media type from content sniffing against the allow-list PDF/JPEG/PNG (client type ignored); `content_sha256` computed; bytes to AP-09 under a random key; row inserted with `version_number = max + 1` per `(owner, document_type)`; the highest version is current. Re-upload never overwrites.
  3. `virus_scan_status` starts `pending`; an AV scan job (AP-08) sets it and publishes `DocumentScanned`. A failed scan blocks verification and alerts operations. The scanner product is not named by the specs *(confirm)*.
  4. `status` ∈ `pending|verified|rejected`; verification columns (`verified_by_user_id`, `verified_at`, `rejection_reason`) are the only updatable ones; `expires_on` for licences.
  5. Access is decided by the owning module through `DocumentOwnerPolicy`; download is by document id only and returns a signed URL valid 10 minutes. No client-supplied path.
  6. Generated PDFs (quote, statement, invoice) enter through `storeGenerated` with the `system` actor.
  7. Purger: deletes objects whose rows the retention rules release (quote PDFs with their quote subjects policy *(confirm)*).
- **Errors:** `validation_failed` (type/size/MIME), 403, 404, `202` while a generated document is not ready.
- **Tests:** MIME spoof rejected; > 5 MB rejected; version increments; partner cannot read another partner's document; unscanned or infected file cannot be verified.

## AP-11 `settings` — `platform.settings` read and write, `/app-config`, manifest

**HLD:**

- **Purpose:** runtime business configuration as audited data.
- **Owns:** `platform.settings` (`setting_key` pk, `setting_value` jsonb).
- **Public interface:** `getSetting(key)`, `setSetting(trx, key, value)`; routes `GET /app-config` (public), `GET/PATCH /settings` (super_admin), dynamic `manifest.webmanifest`.
- **Depends on:** AP-02, AP-07 · **Used by:** AP-13, IAM-07, QUO-02, QUO-03, PRT-01, POL-05, COM-04, COM-05, WS-05.
- **Requirements:** FR-R3; OQ-21, OQ-27, OQ-30, OQ-31, OQ-32, OQ-33; doc 06 §2, §8 · **Phase:** P2

**LLD:**

- **Files:** `settings/index.ts`, `settings/keys.ts` (typed registry with a Zod schema and default per key), `settings/routes.ts`.

```ts
interface SettingDef<T> { key: string; schema: ZodType<T>; default: T; public: boolean }
function getSetting<T>(def: SettingDef<T>): Promise<T>;   // cached per process, short TTL
function setSetting<T>(trx: Db, def: SettingDef<T>, value: T): Promise<void>; // audited
```

- **Behaviour:**
  1. Keys named by the specs: branding (`site_name`, `theme_color`, `background_color`, `logo_url`, `icon_urls`, `banner_url`), `support`, `grievance_officer`, `irdai_license`, `terms_url`, `privacy_url`, `notice_version`, `min_client_version`, `force_reload`; `quote_validity_days` (default 15); QR verification toggle (default off); landing page toggle/URL (default off); active locales (default `en`); IDV helper, quote→policy conversion, renewal reminders and AI feature toggles; renewal reminder cadence (default 45/30/15/7 days); default reporting-date basis; `cut_and_pay` enablement (**default off**, OQ-40) and its TDS/clawback offset mode; partner onboarding gates per `partner_type`; read-only statement access for inactive/suspended partners; partner hierarchy toggle; company legal details (legal name, GSTIN, PAN, state default Odisha/21, SAC default `997161`, `is_reverse_charge` default false, invoice prefix ≤ 3 characters); staff OAuth domain/tenant allow-list; notification provider and template selection; default CPA amount *(no value seeded, confirm)*.
  2. A key not in the registry cannot be written. Values are validated by the key's schema. Secrets never live here (they are AP-01).
  3. Every write is audited (non-PII before/after) and requires step-up `user_admin` *(the specs require step-up for user admin and auth policies; for settings it is not stated: confirm)*.
  4. `/app-config` returns only keys flagged `public`; tax rates are never exposed. Served as `system`.
  5. The manifest is rendered from the same settings.
- **Errors:** `validation_failed`, 403.
- **Tests:** unknown key rejected; `/app-config` contains no non-public key; default applies when a row is absent; write audited.

## AP-12 `numbering` — gapless numbers from `platform.number_sequences`

**HLD:**

- **Purpose:** gapless, race-safe invoice numbers.
- **Owns:** `platform.number_sequences` (`sequence_scope`, `financial_year`, `last_issued_number`).
- **Public interface:** `nextNumber(trx, scope, financialYear)`, `formatInvoiceNumber(prefix, fy, n)`.
- **Depends on:** AP-02 · **Used by:** COM-05.
- **Requirements:** FR-F4, FR-F7; OQ-43; doc 04 §5 · **Phase:** P6

**LLD:**

- **Files:** `numbering/index.ts`.

```ts
function nextNumber(trx: Db, scope: string, financialYear: string): Promise<number>;
function formatInvoiceNumber(prefix: string, financialYear: string, n: number): string; // "<P>/<YY-YY>/<NNNNNN>"
```

- **Behaviour:**
  1. `insert … on conflict (sequence_scope, financial_year) do update set last_issued_number = last_issued_number + 1 returning last_issued_number`, inside the caller's (approval) transaction: a rollback releases the number, so there are no gaps; the row lock serialises concurrent approvals.
  2. Scope is per supplier: `invoice:<partner_id>` (the partner is the supplier under forward charge). Rows are created on first use; none is seeded.
  3. Format `<prefix>/<YY-YY>/<NNNNNN>`, prefix ≤ 3 characters from settings; total length ≤ 16 characters (CGST Rule 46) is asserted, and only letters, digits, `-` and `/` are allowed.
  4. Written under the `system` actor (RLS: `number_sequences` is system only).
- **Errors:** `NumberFormatError` (500) if the formatted number would exceed 16 characters.
- **Tests:** concurrent calls yield consecutive numbers; rollback leaves no gap; new financial year starts at 1; length check.

## AP-13 `notify` — channel providers (SMS, WhatsApp, email), templates, delivery jobs

**HLD:**

- **Purpose:** deliver OTPs and notifications through replaceable providers.
- **Owns:** `platform/notify/`; no tables (delivery state is the pg-boss job and logs).
- **Public interface:** `sendOtp`, `sendEmail`, `notify(event)`; provider interfaces `OtpProvider`, `WhatsAppProvider`, `EmailProvider`; ports `ContactResolver` (IAM-01) and `InAppChannel` (WS-05, doc 14 §6), registered by AP-00.
- **Depends on:** AP-01, AP-08, AP-11 · **Used by:** IAM-05, QUO-03, PRT-02, POL-05, WS-05; handles events of doc 14 §5.
- **Requirements:** FR-R4, FR-A1; OQ-29, OQ-38; S13; doc 07 §7 · **Phase:** P3

**LLD:**

- **Files:** `notify/index.ts`, `notify/providers/{msg91,ses,smtp,…}.ts`, `notify/templates/`.

```ts
interface OtpProvider { sendSms(toE164: string, templateId: string, vars: Record<string, string>): Promise<ProviderRef> }
interface WhatsAppProvider { sendAuthCode(toE164: string, code: string): Promise<ProviderRef> }
interface EmailProvider { send(to: string, template: EmailTemplate, vars: Record<string, string>): Promise<ProviderRef> }
function sendOtp(channel: "sms" | "whatsapp" | "email", target: string, code: string): Promise<void>;
```

- **Behaviour:**
  1. Provider choice and template ids come from `platform.settings`; credentials, DLT ids and WABA ids from AP-01. Default adapters: MSG91 (SMS and WhatsApp), AWS SES `ap-south-1` or SMTP (email); others swap behind the interfaces.
  2. SMS: a DLT-registered content template with a registered header and tagged variables; any URL in an SMS is a tagged variable on a whitelisted domain.
  3. WhatsApp OTP: an **authentication template** whose body is fixed by the platform; only the code (and the expiry footer of 5 minutes) is supplied. No custom text.
  4. Email OTP is the optional fallback of OQ-38: off unless enabled in settings; primary sign-in only.
  5. OTP sends are synchronous to the request with a short timeout (the code must leave before the `202`) *(confirm: or enqueue with high priority)*; other notifications are jobs with retry and dead letter.
  6. Messages never contain a credential or secret except the OTP message itself; the target and code are never logged (target is masked).
  7. Provider calls are HTTPS with signed/authenticated requests.
  8. In-app copy: a queued notification to a user the `ContactResolver` knows as active is handed to the `InAppChannel`, if one is registered, before its email or SMS is sent and whether or not the user has a verified address: the first paragraph of the rendered email text, a level by kind, the job id and the instant the job was queued, so every run of one job hands the same message. Not for `otp`, `magic_link`, `invite` or `quote_share`; nothing when the template cannot be filled *(OQ-75)*.
- **Errors:** provider failure of an OTP send → the challenge request still answers uniformly; the failure is metered and alerted.
- **Tests:** fake providers capture messages; WhatsApp path passes only the code; disabled email OTP refused; no secret in logs.

## AP-14 `pdf` — HTML to PDF rendering worker and its templates

**HLD:**

- **Purpose:** render quote, statement and invoice PDFs from stored snapshots.
- **Owns:** `platform/pdf/`, templates, the embedded font subset.
- **Public interface:** `enqueueRender(trx, job)`, queue `pdf.render`; `render(job)` for a unit that renders in its own job (QUO-03, whose snapshot holds personal data that may not be queued; COM-06, whose statement is printed for one request and not kept, OQ-76).
- **Depends on:** AP-08, AP-10 · **Used by:** QUO-03, COM-06.
- **Requirements:** FR-Q4, FR-F7; doc 07 §4; C-13; NFR-2 (PDF ready < 5 s p95) · **Phase:** P2

**LLD:**

- **Files:** `pdf/index.ts`, `pdf/worker.ts`, `pdf/templates/{quote,statement,invoice}.tsx`, `pdf/fonts/`.

```ts
interface RenderJob { template: "quote" | "statement" | "invoice"; owner: Owner; documentType: string;
  data: unknown /* the immutable snapshot, no live lookups */; locale: string }
```

- **Behaviour:**
  1. Worker keeps one headless Chromium (Playwright) and renders HTML with `page.pdf()`; A4 portrait; one page for a quote.
  2. Input is the stored snapshot only, so a re-render is identical. No network access from the page.
  3. Fonts: an embedded subset containing `₹` and the active locales' scripts; target < 80 KB per page.
  4. Output goes to AP-10 (`storeGenerated`) as a new version; the requester polls (`202` until ready).
  5. Layout of sections follows the snapshot's disclosure sections (doc 03 §8); amounts with Indian digit grouping; amount in words for invoices.
  6. Concurrency is bounded; a backlog never blocks other queues.
- **Errors:** render failure → retry, then dead letter; the document stays not ready.
- **Tests:** golden PDF text extraction (lines sum to totals, rupee glyph present); size budget; same snapshot renders byte-stable text.

## AP-15 `observability` — structured logs with masking, metrics, traces, health endpoints

**HLD:**

- **Purpose:** one logging, metrics and tracing setup with PII masking.
- **Owns:** `platform/observability/`.
- **Public interface:** `logger`, `metrics`, `tracer`, routes `/healthz`, `/readyz`.
- **Depends on:** AP-01 · **Used by:** every unit.
- **Requirements:** NFR-6; doc 08 §5 Observability; doc 06 §11 (no PII in logs) · **Phase:** P0

**LLD:**

- **Files:** `observability/logger.ts`, `observability/mask.ts`, `observability/metrics.ts`, `observability/health.ts`.

```ts
interface Logger { info(msg: string, fields?: Fields): void; warn(...): void; error(...): void; child(fields: Fields): Logger }
function mask(fields: Fields): Fields; // mobile, email, PAN, bank account, tokens, codes
```

- **Behaviour:**
  1. JSON logs with `request_id`, actor kind and user id (never name or contact). Mobile, email, PAN, account numbers, tokens and OTPs are masked or dropped by key and by pattern.
  2. Metrics named by the specs: calculate latency, OTP send/fail, payout state counts, queue depth, error rate. Alerts on error rate, latency, queue depth.
  3. Traces via OpenTelemetry (doc 12 §1).
  4. `/healthz` (process up), `/readyz` (database reachable, migrations at the expected version).
  5. Security logs are retained at least one year and held in India (doc 05 §11.1); retention is a deployment setting (OPS-05).
- **Errors:** none.
- **Tests:** masking unit tests with real-looking samples; a log line can never contain a 6-digit OTP field or a full PAN.

## AP-16 `events` — typed domain events published in the caller's transaction, delivered by AP-08

**HLD:**

- **Purpose:** let a lower unit cause work in a higher one without importing it (doc 14 §5).
- **Owns:** `platform/events/`; the event catalogue types.
- **Public interface:** `publish(trx, event)`, `subscribe(eventName, handlerName, fn)`.
- **Depends on:** AP-02, AP-08 · **Used by:** POL-02, COM-02, COM-04, COM-05, PRT-01, PRT-02, QUO-02, TAR-01 to TAR-03, IAM-01, AP-10.
- **Requirements:** doc 04 §9; doc 14 §2 rule 5, §5 · **Phase:** P2

**LLD:**

- **Files:** `events/index.ts`, `events/catalogue.ts`.

```ts
type DomainEvent =
  | { name: "PolicyBooked"; policyId: string; partnerId: string }
  | { name: "PolicyEdited" | "PolicyCancelled"; policyId: string }
  | { name: "PayoutBatchApproved" | "PayoutPaid" | "PayoutReversed"; batchId: string }
  | { name: "QuoteSaved"; quoteId: string } /* … the full list of doc 14 §5 */;
function publish(trx: Db, event: DomainEvent): Promise<void>;
function subscribe<E extends DomainEvent>(name: E["name"], handlerName: string, fn: (e: E, eventId: string) => Promise<void>): void;
```

- **Behaviour:**
  1. `publish` enqueues one job per subscriber through `enqueue(trx, …)`: the event exists only if the publisher commits.
  2. Catalogue = doc 14 §5: `PartnerCreated`, `PartnerKycVerified`, `PartnerStatusChanged`, `PolicyBooked`, `PolicyEdited`, `PolicyCancelled`, `CommissionComputed`, `CommissionRuleChanged`, `PayoutBatchApproved`, `PayoutPaid`, `PayoutReversed`, `QuoteSaved`, `RateCardPublished`, `GuidelinePublished`, `InsurerOverridePublished`, `UserDisabled`, `UserAnonymised`, `DocumentScanned`.
  3. Payloads carry ids and non-PII facts only.
  4. At-least-once delivery: each handler is idempotent on `eventId` (or a business unique, e.g. one accrual per policy).
  5. Handlers run as `system`. Cache-drop events (`*Published`) must reach every node: the TAR-04 cache is also keyed by checksum/ETag so a missed event cannot serve stale data beyond the next lookup.
  6. Events are also written to `audit_log` by the publisher (doc 04 §9).
- **Errors:** handler failure → AP-08 retry and dead letter.
- **Tests:** no delivery after rollback; duplicate delivery harmless; unknown event name is a type error.

## AP-17 `tabular` — CSV and XLSX reading and writing (streams)

**HLD:**

- **Purpose:** one codec for imports and server-side exports.
- **Owns:** `platform/tabular/`.
- **Public interface:** `readRows(stream, format)`, `writeRows(format, columns)`.
- **Depends on:** — · **Used by:** TAR-01, POL-03, COM-06, RPT-01.
- **Requirements:** FR-C4, FR-M6, FR-M8, FR-F8; doc 04 §7 (no client-side workbook generation) · **Phase:** P5

**LLD:**

- **Files:** `tabular/csv.ts`, `tabular/xlsx.ts`.

```ts
function readRows(input: Readable, format: "csv" | "xlsx"): AsyncIterable<{ rowNumber: number; cells: Record<string, string> }>;
function writeRows(format: "csv" | "xlsx", columns: ColumnDef[]): { push(row: Record<string, string>): void; end(): Readable };
```

- **Behaviour:**
  1. Streaming in both directions; no whole-file buffering.
  2. All cells are read as **strings**; money and percentages are parsed by the caller into decimals. A numeric cell that lost precision in the source is the caller's validation error, not silently rounded.
  3. Writing: cells that start with `=`, `+`, `-`, `@` are escaped (formula injection). Money written as 2-dp text/number per column definition.
  4. The XLSX library is not named by the specs *(confirm; any new runtime dependency needs justification, doc 13 §7)*.
- **Errors:** `TabularFormatError` with row number.
- **Tests:** round trip; large file memory bound; formula-injection escaping; decimal strings unchanged.

## AP-18 `authz` — `Principal` type, route × role matrix, role guards

**HLD:**

- **Purpose:** deny-by-default authorisation for every route; RBAC lives here, data scoping in RLS.
- **Owns:** `platform/authz/` (the matrix is versioned code, not a table).
- **Public interface:** `Principal`, `AccessRule`, `requireAccess(rule)`, `toActor(principal)`, `matrix`.
- **Depends on:** AP-05 · **Used by:** every unit with routes; IAM-04 fills the `Principal`.
- **Requirements:** FR-A3; S6; doc 04 §8; doc 08 §3 · **Phase:** P3

**LLD:**

- **Files:** `authz/principal.ts`, `authz/matrix.ts`, `authz/guard.ts`.

```ts
type RoleName = "customer" | "agent" | "partner" | "operations" | "finance" | "tariff_admin" | "super_admin";
interface Principal { userId: string; roles: RoleName[]; sessionId: string; authLevel: 1 | 2;
  partnerId?: string; loginBlocked?: boolean; stepUpAt?: string }
type AccessRule = { roles: RoleName[]; own?: "partner" | "user"; public?: false } | { public: true };
function toActor(p: Principal | null): Actor; // staff | partner | agent | authentication
```

- **Behaviour:**
  1. Every route declares an `AccessRule`; a route without one fails registration. No principal → 401; role not allowed → 403.
  2. Matrix source: doc 04 §8 and the role columns of doc 06 §5–§8. Examples: book policy = operations, super_admin, partner (own, if enabled); payout approve = finance ≠ creator + step-up; tax profile = finance; rules propose = operations, approve = finance.
  3. `toActor`: any staff role → `staff`; partner role with `partnerId` → `partner`; agent/customer → `agent`; none → `authentication`. A user with both agent and partner roles acts as `partner` on partner routes and `agent` on quote routes (decided per route by `own`).
  4. A session with `authLevel 1` whose role requires MFA may call only second-factor endpoints (`second_factor_required`).
  5. A partner id in the body or query is never trusted: `own: "partner"` forces the session's `partnerId` (S6).
  6. Maker ≠ checker is enforced in the owning unit and by DB CHECK, not here.
- **Errors:** 401 `session_expired`, 403, `second_factor_required`.
- **Tests:** generated route × role test over the whole matrix; no route unguarded; posted `partner_id` ignored.

## AP-19 `llm` — AI provider client: model choice per tier, limits, logging without PII

**HLD:**

- **Purpose:** the single outbound path to the AI provider; the backend holds the key.
- **Owns:** `platform/llm/`.
- **Public interface:** `complete(request)`, `stream(request)`, `extractStructured(schema, input)`.
- **Depends on:** AP-01, AP-15 · **Used by:** POL-04, WS-06.
- **Requirements:** doc 12 §5; doc 13 §6, §9; OQ-47 · **Phase:** P4

**LLD:**

- **Files:** `llm/index.ts`, `llm/tiers.ts`, `llm/redact.ts`.

```ts
type Tier = "fast" | "capable";            // mapped to model ids in config, chosen at deployment
interface LlmRequest { tier: Tier; system: string; messages: Message[]; tools?: ToolDef[]; maxOutputTokens: number }
function extractStructured<T>(schema: ZodType<T>, input: DocumentInput, tier: Tier): Promise<{ value: T; confidence: Record<string, number> }>;
```

- **Behaviour:**
  1. AP-01 selects a local or hosted driver and model per tier at deployment. Never fall back to a different provider without explicit configuration and approval.
  2. Limits per call: timeout, max tokens, per-user and global rate and cost caps; values are not given by the specs *(confirm)*. Framework budgets for assistant turns: ≤ 16 KB context, ≤ 25 tool calls per turn (enforced by WS-06).
  3. PII minimisation: identifiers are masked before sending where the task allows; raw KYC is never sent. AI-1 (policy PDF extraction) stays behind a feature flag, off until the configured processing path is approved (OQ-47). Mask identifiers before extraction and reject the request if masking fails.
  4. Model output is untrusted data: validated against the schema; it never becomes a premium, commission or approval.
  5. Logs record model tier, token counts, latency and outcome; prompts and outputs are logged PII-minimised (doc 12 §5).
  6. The model never executes tools on the server (the client runs registry tools; doc 13 §6).
- **Errors:** `LlmUnavailable` (503 problem), schema-validation failure returned as a typed result, not thrown to the user as an internal error.
- **Tests:** fake transport; redaction; schema-invalid output rejected; caps enforced; flag off blocks POL-04 path.

## AP-20 `housekeeping` — scheduled purge and retention jobs registered by the owning units

**HLD:**

- **Purpose:** run each module's retention sweep on a schedule without knowing its tables.
- **Owns:** `platform/housekeeping/`; port `Purger` (declared).
- **Public interface:** `registerPurger(purger)`, schedule `housekeeping.sweep`.
- **Depends on:** AP-08 · **Used by:** IAM-03, IAM-04, IAM-05, QUO-02, AP-10 (implement `Purger`).
- **Requirements:** doc 05 §11.1; doc 08 §4; NFR-5; M-10 · **Phase:** P3

**LLD:**

- **Files:** `housekeeping/index.ts`.

```ts
interface Purger { name: string; schedule: string /* cron */; run(now: Date): Promise<{ purged: number }> }
function registerPurger(p: Purger): void;
```

- **Behaviour:**
  1. Each owning unit deletes only its own rows; housekeeping only schedules and reports.
  2. Defaults (doc 05 §11.1, all *(confirm with counsel)*, tunable): challenges 24 h after expiry (the sweep also writes `magic_link_expired`); throttles after 1 h (hourly sweep); sessions and refresh tokens 90 d after absolute expiry or revocation; unconfirmed TOTP rows; `quotes.subjects` after 2 y; quotes 7 y; policy, finance and audit records 10 y (no automatic purge is specified for them); security logs ≥ 1 year.
  3. Runs as `system`; each run is audited as one summary row (counts, no values).
  4. Sweeps are idempotent and batch-limited so they never hold long locks.
- **Errors:** a failing purger is retried by AP-08 and alerted; others still run.
- **Tests:** rows older than the limit removed, newer kept; a failing purger does not block the rest.

---

## Part B — Identity and access (`apps/api/src/iam`)

Authentication is passwordless only (doc 05 §2): no password column, hash or reset flow exists. Any role may use any enabled primary method (`otp_sms`, `otp_whatsapp`, `magic_link`, `passkey`, `oauth`; `OQ-39`); role differences are UI recommendations. Every challenge endpoint answers identically for known and unknown targets.

## IAM-01 `users` — `iam.users`, `iam.user_roles`: create, read, roles, disable, `/me`

**HLD:**

- **Purpose:** the single identity table and its roles.
- **Owns:** `iam.users`, `iam.user_roles`.
- **Public interface:** `createUser`, `findByContact`, `getUser`, `setRoles`, `disableUser`, `markContactVerified`; routes `GET/PATCH /me`, `GET/POST/PATCH /users`, `/users/{id}/roles`, `POST /users/{id}/disable`; events `UserDisabled`, `UserAnonymised`; implements `WorkspaceProvisioner`, registers `StepUpAction` `user_admin`.
- **Depends on:** AP-16, base · **Used by:** IAM-04 to IAM-10, PRT-01, WS-04, WS-05, WS-07.
- **Requirements:** FR-A3, FR-A5, FR-A6; ADR-06; S7 · **Phase:** P3

**LLD:**

- **Files:** `iam/users/index.ts`, `iam/users/routes.ts`, `iam/users/normalise.ts`.

```ts
type UserStatus = "invited" | "active" | "disabled" | "anonymised";
interface User { userId: string; fullName: string; mobileNumber?: string; emailAddress?: string;
  mobileVerifiedAt?: string; emailVerifiedAt?: string; status: UserStatus; roles: RoleName[] }
function createUser(trx: Db, input: { fullName: string; mobile?: string; email?: string; status: "invited" | "active"; roles: RoleName[] }): Promise<User>;
function disableUser(trx: Db, userId: string, reason: string): Promise<void>;
```

- **Behaviour:**
  1. At least one of mobile or email; mobile unique, `lower(email)` unique; mobile normalised to E.164 from `^[6-9][0-9]{9}$`; email lower-cased.
  2. `user_id` is UUID v7 minted in the app; `user_id::text` is the framework principal id.
  3. A contact receives OTPs or links only if verified, except purposes `register` and `invite`, which verify on consumption.
  4. Self-registration (`authentication` actor) may insert only status `invited`/`active` with role `customer`. Other roles are set by `super_admin` (step-up `user_admin`, audited).
  5. Disable: status → `disabled`; a DB trigger revokes sessions and refresh tokens and sets `revoked_at` on passkeys; the unit also publishes `UserDisabled`. Every request joins `users.status = 'active'`, so access ends even if the trigger fails.
  6. Users are never deleted; anonymisation (IAM-10) replaces values in place.
  7. `/me` returns profile (`full_name`, `organisation_name`, `state_code`, `pin_code`), roles, effective auth policy and enrolled factors.
  8. `webauthn_handle` (32 random bytes) is set at the first passkey; never the id or PII.
- **Errors:** uniform responses on duplicate contact (no existence disclosure); `validation_failed`; 403.
- **Tests:** uniqueness without enumeration; disable revokes everything; `authentication` actor cannot grant roles; RLS self-only.

## IAM-02 `method-policies` — `iam.method_policies`: effective policy of a user (strictest over roles)

**HLD:**

- **Purpose:** methods, MFA, session lifetimes and step-up windows as audited data.
- **Owns:** `iam.method_policies` (11 rows seeded by migration).
- **Public interface:** `effectivePolicy(roles)`, `actionPolicy(action)`; routes `GET/PATCH /auth-policies` (super_admin, step-up, audited).
- **Depends on:** base · **Used by:** IAM-04, IAM-09, WEB-06 (through `/me`).
- **Requirements:** OQ-39; doc 05 §2 "Policy resolution"; S14 · **Phase:** P3

**LLD:**

- **Files:** `iam/method-policies/index.ts`, `routes.ts`.

```ts
interface RolePolicy { primaryMethods: Method[]; recommendedMethods: Method[]; mfaRequired: boolean;
  secondFactorMethods: SecondFactor[]; sessionMaxAge: Duration; sessionIdleMaxAge: Duration }
interface ActionPolicy { stepUpWindow: Duration; secondFactorMethods: SecondFactor[] }
function effectivePolicy(roles: RoleName[]): Promise<RolePolicy>; // strictest over roles
```

- **Behaviour:**
  1. Rows: `policy_scope` `role` (one per role) or `action` (`payout_approve`, `rule_approve`, `rate_card_publish`, `user_admin`).
  2. Strictest wins: minimum of session ages and idle ages, MFA if any role requires it, intersection of primary methods (all five enabled by default), union of second-factor requirements.
  3. Defaults *(confirm)*: staff absolute 12 h, idle 30 min, MFA required (passkey with user verification, or TOTP); customer and agent idle 30 d / absolute 90 d; partner idle 8 h / absolute 7 d; action step-up window 5 min, second factor required.
  4. Constraints: `is_multi_factor_required ⇒ second_factor_methods` non-empty; idle ≤ absolute; role rows need ≥ 1 primary and ≥ 1 recommended method.
  5. `recommended_authentication_methods` only orders the sign-in UI; it never restricts.
  6. Changes are audited as `method_policy_changed`.
- **Errors:** `validation_failed`, `step_up_required`.
- **Tests:** strictest-wins over role combinations; constraints; change audited.

## IAM-03 `throttles` — rate limits from `iam.throttles` and counts over `iam.challenges`

**HLD:**

- **Purpose:** request and failure limits shared by every node without Redis.
- **Owns:** `iam.throttles` (UNLOGGED: `key_hash`, `window_started_at`, `hit_count`).
- **Public interface:** `hit(kind, subject, limit, window)`, `countChallenges(by, since)`; implements `Purger`.
- **Depends on:** AP-02, AP-06 · **Used by:** IAM-05, IAM-06, IAM-07, IAM-08.
- **Requirements:** S2, S7; doc 06 §1 Rate limits; doc 05 §2 "Rate limits" · **Phase:** P3

**LLD:**

- **Files:** `iam/throttles/index.ts`.

```ts
function hit(trx: Db, kind: string, subject: string, limit: number, windowSeconds: number): Promise<{ allowed: boolean; retryAfter: number }>;
function countChallenges(trx: Db, by: { targetHash?: string; ip?: string }, sinceSeconds: number): Promise<number>;
```

- **Behaviour:**
  1. Fixed-window counter, one statement: `insert … on conflict (key_hash) do update` resetting the window when it has elapsed; key = HMAC of `kind:ip` or `kind:target_hash`.
  2. Request limits for OTP count rows of `iam.challenges` (`(target_hash, created_at)`, `(ip_address, created_at)`): 3 per 10 min per mobile, 10 per hour per IP.
  3. Verify-failure and other counters use `iam.throttles`. A resend or a new code never resets the failure count.
  4. Runs as the `authentication` actor (RLS: only `authentication` and `system` see these tables).
  5. Caveat: `iam.throttles` is UNLOGGED — emptied by a crash or failover and not replicated; counters then restart from zero. The per-challenge `attempt_count` (logged table) still caps guesses.
  6. Purger: rows older than 1 hour, hourly.
- **Errors:** `too_many_attempts` (429 with `Retry-After`).
- **Tests:** limit reached then released after the window; concurrent hits counted once each; resend does not reset.

## IAM-04 `sessions` — `iam.sessions`, `iam.refresh_tokens`: issue, validate, slide, rotate, revoke; builds the `Principal`

**HLD:**

- **Purpose:** one revocation point and device list for cookie and bearer sessions.
- **Owns:** `iam.sessions`, `iam.refresh_tokens`.
- **Public interface:** `issueSession`, `authenticateRequest` (Fastify hook → `Principal`), `rotateRefresh`, `revokeSession`, `revokeAllForUser`, `raiseAuthLevel`, `markStepUp`; routes `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/sessions`, `DELETE /auth/sessions/{id}`; port `PrincipalEnricher` (declared); implements `Purger`; handles `UserDisabled`, `UserAnonymised`, `PartnerStatusChanged`.
- **Depends on:** IAM-01, IAM-02, AP-06, base · **Used by:** IAM-05 to IAM-10, PRT-01, WS-03, WS-06.
- **Requirements:** FR-A4; S3, S7; doc 05 §2 "Session lifetime", "Refresh tokens" · **Phase:** P3

**LLD:**

- **Files:** `iam/sessions/index.ts`, `hook.ts`, `refresh.ts`, `routes.ts`.

```ts
interface PrincipalEnricher { enrich(userId: string): Promise<{ partnerId?: string; loginBlocked?: boolean }> }
function issueSession(trx: Db, userId: string, kind: "cookie" | "bearer", methods: AuthMethod[], device: DeviceInfo): Promise<IssuedSession>;
function authenticateRequest(req: Request): Promise<Principal | null>;
function rotateRefresh(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }>;
```

- **Behaviour:**
  1. Tokens are CSPRNG; only `token_hash` (SHA-256) is stored. Cookie session: httpOnly `__Host-` cookie + `csrf_token_hash`. Bearer: 15-minute access token (`token_hash` replaced on each refresh) + opaque rotating refresh token.
  2. Expiries: `absolute_expires_at = created_at + session_max_age`, never extended. `idle_expires_at = least(now + idle_max_age, absolute)`, slid on each accepted request (write throttled to once a minute) or, for bearer, on refresh. Valid iff `revoked_at IS NULL AND now() < idle_expires_at` and `users.status = 'active'`.
  3. `authentication_methods ⊆ {otp, magic_link, passkey, oauth, totp, recovery}`; `authentication_level = 2` requires `passkey` or ≥ 2 methods. A role with MFA required starts at level 1 and may call only second-factor endpoints until raised.
  4. Refresh: `SELECT … WHERE token_hash = $1 FOR UPDATE`; if `used_at` or `revoked_at` is set → revoke the family and the session (`reuse_detected`), audit `refresh_reuse_detected`, 401. Else set `used_at`, insert the child (`parent_refresh_token_id`, unique: no forks). Lifetime ≤ 30 days and never beyond the session's absolute expiry. No grace window; clients serialise refresh.
  5. `Principal` = session + roles + `PrincipalEnricher` result (`partnerId`, `loginBlocked`). A blocked partner is refused (or limited to read-only statements when the setting allows).
  6. Revocation: logout (current or `?all=true`), per-session delete (and its refresh family), user disabled, admin. `(revoked_at IS NULL) = (revoked_reason IS NULL)`.
  7. `GET /auth/sessions` is the device list: id, `device_label`, `user_agent`, ip, created, last seen, both expiries, `current`. `device_id` is a client-held random uuid.
  8. Purger: sessions and refresh rows 90 d after absolute expiry or revocation.
- **Errors:** `session_expired` (401), `refresh_reuse_detected` (401), `invalid_credentials`.
- **Tests:** idle slide capped by absolute; reuse revokes family and session; concurrent refresh of one parent → one child; disabled user's session rejected; RLS own rows only.

## IAM-05 `challenges` — OTP, magic link and invite on `iam.challenges`

**HLD:**

- **Purpose:** every out-of-band proof (code or link) with one lifecycle.
- **Owns:** `iam.challenges`.
- **Public interface:** `requestOtp`, `verifyOtp`, `requestMagicLink`, `confirmMagicLink`, `issueInvite`, `acceptInvite`; routes `POST /auth/otp/request`, `/auth/otp/verify`, `/auth/magic-link/request`, `/auth/magic-link/confirm`, `/auth/invite/accept`; implements `Purger`.
- **Depends on:** IAM-01, IAM-03, IAM-04, AP-06, AP-13, base · **Used by:** IAM-09, PRT-01.
- **Requirements:** FR-A1, FR-A2; S1, S2, S4, S18; OQ-38 · **Phase:** P3

**LLD:**

- **Files:** `iam/challenges/index.ts`, `service.ts`, `common.ts`, `otp.ts`, `magic-link.ts`, `invite.ts`, `purger.ts`, `routes.ts`.

```ts
type DeliveryMethod = "otp_sms" | "otp_whatsapp" | "otp_email" | "magic_link";
type Purpose = "login" | "register" | "link_email" | "step_up" | "invite";
function requestOtp(input: { target: string; channel: "sms" | "whatsapp" | "email"; purpose: Purpose }, ctx: ReqCtx): Promise<{ challengeId: string; resendAfter: number }>;
function verifyOtp(challengeId: string, code: string, ctx: ReqCtx): Promise<VerifiedChallenge>;
```

- **Behaviour:**
  1. OTP: 6-digit CSPRNG, stored as `secret_hash` (HMAC), TTL 5 min, `max_attempt_count` 5, never returned. Request limits via IAM-03. Response `202 {challenge_id, resend_after}` identical for known and unknown targets; for an unknown target on `login` no message is sent.
  2. Verify: `UPDATE … SET attempt_count = attempt_count + 1 … RETURNING`; constant-time compare; consume with `consumed_at` once. `purpose = register` verifies the contact on consumption and creates the `customer` user. Success → IAM-04 session.
  3. `target_hash` is the keyed hash of the normalised E.164 or lower-case email: the row holds no PII.
  4. `otp_email` is optional (OQ-38), off unless enabled; primary sign-in only, never a second factor or step-up.
  5. Magic link: token ≥ 128 bits, TTL 10 min, URL `/auth/magic#t=<token>` (fragment). Request sets a `__Host-` nonce cookie; `binding_hash` = hash of the nonce. A GET never consumes; only `POST /auth/magic-link/confirm` with the matching cookie does. Missing cookie → `409 same_browser_required` with an OTP fallback hint. No cross-device approval.
  6. Invite: `magic_link` challenge with purpose `invite`, 7 days, single use, `user_id` required, no browser binding. Accepting does not log in: the invitee proves the recorded mobile with an OTP, then enrols a first factor (passkey, or TOTP for staff without one). "Resend invite" revokes the old link. Issue is audited; admins never set or see a credential.
  7. `step_up` and `link_email` need a `session_id`.
  8. Audit: `otp_requested`, `magic_link_requested`, `magic_link_consumed`, `login_success`, `login_failure`.
  9. Purger: 24 h after expiry, writing `magic_link_expired` for unconsumed links.
  10. Delivery starts after the challenge is committed and the answer does not wait for it, so a known contact takes no longer than an unknown one. This replaces "sent before the `202`" of AP-13 behaviour 5 for sign-in codes *(confirm)*.
  11. Wrong codes are counted per contact over all its challenges: 10 per 30 minutes *(confirm)*. Magic links share the OTP request limits *(confirm)*. `resend_after` is 60 s *(confirm)*.
  12. An invite link stays open until the code it sent is verified, so it can send a new code; the verification closes it. The invite code is a `purpose = invite` challenge by SMS. Staff who create an `invited` user get `invite_sent` in the answer; the link goes by e-mail only, so the user needs a recorded e-mail and mobile *(confirm)*.
  13. `link_email` verifies the address already recorded on the account; it does not change it *(confirm)*.
- **Errors:** `invalid_credentials` (uniform), `challenge_expired`, `too_many_attempts`, `same_browser_required`.
- **Tests:** OTP never in a response or log; 6th attempt refused; resend keeps the failure count; GET on the link does not consume; confirm without cookie → 409; invite alone yields no session; enumeration test (same body and timing class).

## IAM-06 `passkeys` — WebAuthn registration and authentication

**HLD:**

- **Purpose:** phishing-resistant primary factor and second factor.
- **Owns:** `iam.passkeys` (revoked, never deleted).
- **Public interface:** `registrationOptions`, `verifyRegistration`, `authenticationOptions`, `verifyAuthentication`, `listPasskeys`, `revokePasskey`; routes `/auth/passkeys/authenticate/{options,verify}`, `/auth/passkeys/register/{options,verify}`, `GET /auth/passkeys`, `DELETE /auth/passkeys/{id}`.
- **Depends on:** IAM-01, IAM-03, IAM-04, base · **Used by:** IAM-09.
- **Requirements:** FR-A2; doc 05 §2 DDL; doc 06 §2 · **Phase:** P3

**LLD:**

- **Files:** `iam/passkeys/index.ts`, `routes.ts`.

```ts
function authenticationOptions(identifier?: string): Promise<PublicKeyCredentialRequestOptionsJSON>;
function verifyAuthentication(assertion: AuthenticationResponseJSON, ctx: ReqCtx): Promise<{ userId: string; userVerified: boolean }>;
function verifyRegistration(p: Principal, attestation: RegistrationResponseJSON, deviceName: string): Promise<void>;
```

- **Behaviour:**
  1. RP ID = the host name of `publicOrigin` *(confirm: not the registrable domain, so a passkey never works on a sibling host; moving the site to another host ends the passkeys)*. Passkeys are discoverable and the options name no account: an `identifier` is accepted and ignored, since an answer that depends on it would tell who has an account. User handle = `users.webauthn_handle`.
  2. The WebAuthn challenge is single-use and short-lived; it is a row of `iam.oauth_states` (doc 11 M-11; providers `passkey-use`, `passkey-add`), five minutes, bound to the browser by the cookie `__Host-calc_passkey` and deleted by the first answer.
  3. Verification: origin, RP ID hash, challenge, signature against `public_key`; user verification required when the passkey serves as the second factor or for step-up.
  4. Signature counter (WebAuthn Level 3 §7.2): if the stored or the received count is non-zero and the received one is not greater than the stored one → audit `passkey_clone_suspected` and refuse with the uniform failure; otherwise the received count is stored.
  5. Stores `authenticator_transports`, `authenticator_model_id`, `is_backup_eligible`, `is_backed_up` (not backed up unless eligible), `device_name`, `last_used_at`.
  6. Registration needs a session, and for privileged roles a fresh step-up; audited `passkey_registered`, user notified.
  7. Revoke sets `revoked_at`; blocked with `last_factor` if it is the last usable factor.
  8. A passkey login with user verification yields `authentication_level 2`.
- **Errors:** `invalid_credentials`, `last_factor`, `step_up_required`.
- **Tests:** replayed assertion rejected; counter rule cases (0/0, 0→n, n→n, n→lower); revoked credential refused; last factor protected.

## IAM-07 `oauth` — OAuth/OIDC sign-in and linking

**HLD:**

- **Purpose:** sign-in with an external identity without ever creating an account from it.
- **Owns:** `iam.external_identities`, `iam.oauth_states` (UNLOGGED).
- **Public interface:** `start`, `callback`, `startLink`, `unlink`; routes `GET /auth/oauth/{provider}/start`, `/callback`, `POST /auth/oauth/{provider}/link`, `DELETE /auth/oauth/{provider}`.
- **Depends on:** IAM-01, IAM-03, IAM-04, AP-06, AP-11, base · **Used by:** WEB-06 (through routes).
- **Requirements:** FR-A2; S19; OQ-39 · **Phase:** P3

**LLD:**

- **Files:** `iam/oauth/index.ts`, `providers/{google,microsoft}.ts`, `routes.ts`.

```ts
interface ProviderAdapter { name: string; issuerFor(claims: IdClaims): string;
  vouchesForEmail(claims: IdClaims): boolean; allowed(claims: IdClaims, settings: OAuthSettings): boolean }
function callback(provider: string, code: string, state: string, ctx: ReqCtx): Promise<IssuedSession>;
```

- **Behaviour:**
  1. Authorization code + PKCE `S256`, `state`, `nonce`, scopes `openid email` only. State row: `state_hash`, `nonce_hash`, `code_verifier_encrypted`, `binding_hash`, intent `login|link`, TTL ≤ 10 min; consumed by `DELETE … RETURNING` (single use).
  2. Identity key `(provider, issuer, provider_subject)`; never the email. Provider access and refresh tokens are not stored.
  3. Any role may sign in or link (OQ-39). Linking: (a) from a session (`link_method = 'session'`, fresh step-up for privileged roles); or (b) email match (`link_method = 'email_match'`) only when the adapter vouches for the address **and** it equals the verified email of exactly one existing or `invited` user (which it then activates).
  4. Vouching: Google `email_verified = true` and either an `hd` claim or a `gmail.com` address, since for other domains Google only knows who once had the address; such an account is linked from a session. Microsoft Entra has no `email_verified` claim and its `email` is mutable: email match for Entra only for tenants on the allow-list and with the optional `xms_edov` claim true *(confirm)*.
  5. An unlinked identity with no matching user → the uniform failure. OAuth never creates an account.
  6. Optional allow-lists from `platform.settings`: Google `hd` **ID-token claim** (not the request parameter), Entra `tid`.
  7. Unlink blocked if it is the last usable factor. Link and unlink are audited (`oauth_linked`, `oauth_unlinked`) and notified to the user.
  8. `iam.oauth_states` is UNLOGGED: a crash or failover drops in-flight logins, which must be restarted.
- **Errors:** `invalid_credentials` (uniform), `last_factor`, `step_up_required`.
- **Tests:** state single use; PKCE and nonce checked; unverified email cannot link; Entra without `xms_edov` cannot email-match; unknown identity gets the uniform failure; identity bound elsewhere → uniform failure.

## IAM-08 `totp-recovery` — TOTP and recovery codes

**HLD:**

- **Purpose:** second factors that work without a passkey, and the lost-factor path.
- **Owns:** `iam.totp`, `iam.totp_enrolments`, `iam.recovery_codes`.
- **Public interface:** `enrolTotp`, `verifyTotp`, `removeTotp`, `regenerateRecoveryCodes`, `verifyRecoveryCode`; routes `POST /auth/totp/enrol`, `/auth/totp/verify`, `DELETE /auth/totp`, `POST /auth/recovery-codes`, `/auth/recovery-codes/verify`.
- **Depends on:** IAM-01, IAM-03, IAM-04, AP-06, base · **Used by:** IAM-09.
- **Requirements:** FR-A2; S5; doc 05 §2 · **Phase:** P3

**LLD:**

- **Files:** `iam/totp-recovery/index.ts`, `service.ts`, `totp.ts`, `recovery.ts`, `purger.ts`, `routes.ts`.

```ts
function enrolTotp(p: Principal): Promise<{ otpauthUri: string }>;       // shown once
function verifyTotp(p: Principal, code: string): Promise<{ confirmedEnrolment: boolean }>;
function regenerateRecoveryCodes(p: Principal): Promise<string[]>;        // ten codes, returned once
function verifyRecoveryCode(p: Principal, code: string): Promise<void>;
```

- **Behaviour:**
  1. TOTP: one row per user; `secret_encrypted` (AP-06); unconfirmed until the first valid code; unconfirmed rows are ignored and purged.
  2. Replay protection: `last_used_counter` must strictly increase; a code for a counter ≤ the stored one is refused. Step size, digits and accepted drift are not stated *(confirm; RFC 6238 defaults assumed: 30 s, 6 digits)*.
  3. Recovery codes: ten per batch, `code_hash` (HMAC), `UNIQUE(user_id, code_hash)`; regenerate deletes unused rows (step-up); one use per code via `UPDATE … WHERE used_at IS NULL RETURNING`; audited `recovery_code_used`.
  4. Lost factor: recovery = a recovery code, another passkey, or an admin-issued invite that forces re-enrolment. For staff and finance (and for a partner once a passkey or TOTP is enrolled *(confirm)*), OTP or magic link alone never restores access.
  5. Removing TOTP needs step-up and is blocked if it is the last usable factor.
  6. Failures are throttled through IAM-03: five attempts at any second factor per user per 30 minutes, cleared by a success *(confirm)*. Factor changes notify the user (`factor_added`, `factor_removed`).
  7. An enrolment waits in `iam.totp_enrolments` for its first code, for one hour *(confirm)*; the enrolled authenticator keeps working until then. Drift is one step either way *(confirm)*.
  8. A first authenticator may be enrolled at level 1. With a factor enrolled, enrolling another needs level 2 and a fresh `factor_change` step-up, so a code to the mobile alone never adds or replaces a factor. A sign-in with a recovery code counts as a fresh step-up, which opens the way to a new authenticator.
  9. Removing the authenticator also deletes the unused recovery codes when no passkey is left. Recovery codes need an enrolled factor.
- **Errors:** `invalid_credentials`, `too_many_attempts`, `last_factor`, `step_up_required`.
- **Tests:** same code twice refused; recovery code single use under concurrency; regenerate invalidates old codes; secret never returned after enrolment.

## IAM-09 `step-up` — second factor and step-up orchestration, the `requireStepUp` guard

**HLD:**

- **Purpose:** lift a session to level 2 and re-authenticate before sensitive actions.
- **Owns:** no tables (writes `iam.sessions.authentication_level`, `step_up_at` through IAM-04).
- **Public interface:** `requireStepUp(action)` guard; routes `POST /auth/step-up/request`, `/auth/step-up/verify`; `StepUpAction` registry (declared).
- **Depends on:** IAM-02, IAM-04, IAM-05, IAM-06, IAM-08 · **Used by:** TAR-01, TAR-02, TAR-03, COM-02, COM-05, IAM-01 (register actions).
- **Requirements:** S14; doc 06 §2 "Sessions and step-up"; doc 04 §6 · **Phase:** P3

**LLD:**

- **Files:** `iam/step-up/index.ts`, `service.ts`, `guard.ts`, `routes.ts`.

```ts
type StepUpActionName = "payout_approve" | "rule_approve" | "rate_card_publish" | "user_admin";
function registerStepUpAction(name: StepUpActionName, owner: string): void;
function requireStepUp(action: StepUpActionName): PreHandler;            // 403 step_up_required {action}
function verifyStepUp(p: Principal, input: { action: StepUpActionName; method: StepUpMethod; challengeId?: string; code?: string; assertion?: unknown }): Promise<{ stepUpUntil: string }>;
```

- **Behaviour:**
  1. Guard: passes iff `step_up_at > now() − step_up_window(action)` (window from the `action` row of IAM-02, 5 min). Otherwise `403 step_up_required` with `{action}`.
  2. Methods: passkey (user verification) and TOTP need no request call; `otp_sms`, `otp_whatsapp`, `magic_link` start with `/auth/step-up/request` (a `step_up` challenge bound to the session). Email OTP is never a step-up method. The action row's `second_factor_methods` decides what is accepted.
  3. Success sets `iam.sessions.step_up_at = now()`, audits `step_up`, returns `step_up_until`. It never extends `absolute_expires_at`.
  4. Second factor after primary login: for roles with MFA required the same verify paths raise `authentication_level` to 2 (passkey with UV, TOTP, or recovery code).
  5. Actions are registered by their owning units at start-up; a route naming an unregistered action fails registration.
  6. Pay (`/payout-batches/{id}/pay`) uses the `payout_approve` action window *(the specs list four actions and say approve and pay both need step-up: confirm the shared action)*.
  7. `factor_change` covers a user's own factors (`DELETE /auth/totp`, `POST /auth/recovery-codes`, replacing an authenticator): 5 minutes, passkey or TOTP, a constant and not a row of `iam.method_policies` *(confirm)*.
  8. Built so far: TOTP and the SMS and WhatsApp codes; no seeded policy accepts the codes. Passkeys come with IAM-06; a magic link as step-up is not built *(confirm)*. `/me` lists the accepted methods as `auth_policy.step_up_methods`.
- **Errors:** `step_up_required`, `second_factor_required`, `invalid_credentials`, `challenge_expired`.
- **Tests:** window expiry; wrong session's challenge refused; level stays 1 until a second factor; each registered action guarded in the route matrix.

## IAM-10 `privacy` — `iam.consents`, data export, anonymisation orchestration

**HLD:**

- **Purpose:** DPDP readiness: consent log, access/export, deletion by anonymisation.
- **Owns:** `iam.consents` (append-only except withdrawal).
- **Public interface:** `recordConsent`, `withdrawConsent`, `exportUserData`, `anonymiseUser`; route `DELETE /me`; ports `Anonymiser`, `DataExporter` (declared); event `UserAnonymised`.
- **Depends on:** IAM-01, IAM-04, AP-16, base (publishes `UserAnonymised`) · **Used by:** PRT-01, PRT-02, POL-01, QUO-02, COM-06 (implement ports).
- **Requirements:** NFR-5; FR-A5; doc 08 §4 · **Phase:** P3

**LLD:**

- **Files:** `iam/privacy/index.ts`, `consents.ts`, `routes.ts`.

```ts
interface Anonymiser { name: string; anonymise(trx: Db, userId: string): Promise<{ retained: string[] /* what statutory retention kept */ }> }
interface DataExporter { name: string; export(userId: string): Promise<Record<string, unknown>> }
function recordConsent(trx: Db, userId: string, purpose: string, noticeVersion: string): Promise<void>;
function anonymiseUser(trx: Db, userId: string): Promise<{ retained: string[] }>;
```

- **Behaviour:**
  1. Consent is captured at registration, tied to `notice_version` (from settings); withdrawal sets `withdrawn_at`; rows are never edited otherwise.
  2. `DELETE /me`: one transaction — call every registered `Anonymiser`; set `users.status = 'anonymised'` and replace identifiers in place (the row is kept); the DB trigger revokes sessions, refresh tokens and passkeys and deletes TOTP, recovery codes, external identities (they hold an email) and open challenges; publish `UserAnonymised`; audit (field names only).
  3. Partners are subject to statutory retention: finance rows, the invoice legal-name snapshot and `audit_log` are untouched; each anonymiser reports what it retained and the response tells the user.
  4. Export: merge of every `DataExporter` (profile, quotes, policyholder data of the partner's own book, statements) as JSON; the delivery format beyond JSON is not specified *(confirm)*.
  5. A grievance or request is answered within the period the published notice states (at most 90 days, doc 08 §4 *(confirm with counsel)*); the unit records the request and its completion in `audit_log`.
- **Errors:** 409 when retention forbids anonymising a record now (reported per module); `step_up_required` for privileged roles *(confirm)*.
- **Tests:** after anonymisation no PII of the user remains outside retained snapshots; sessions dead; consents history intact; export contains only the caller's data.
