# 20 — Infrastructure

How calc-v2 runs, from one small host to a scaled deployment, **without changing application code**. The application is built once; a deployment chooses a *profile*, and the profile only changes configuration: how many processes, which driver sits behind each adapter, and what surrounds the app (edge, database topology, telemetry). Docs 02 §6, 08 and 13 §7 give the requirements; this document is the design. Tool names are defaults marked *(confirm)*; every one sits behind an interface or a standard protocol and can be replaced.

## 1. Principles

1. **One image, many shapes.** `apps/api` builds one container image. The same image runs as `web`, `worker` or `all` (`APP_ROLE`), so the minimal setup is one process and the scaled setup is many, from identical code.
2. **Full profiles require PostgreSQL.** Jobs, schedules, rate limits, sessions, events and the sync log are all in PostgreSQL (doc 13 C-11). Nothing else must exist for the app to work; everything else is an optional accelerator or an adapter.
3. **Every external thing is an adapter with a driver chosen by configuration** (§4). A profile is a set of driver choices, not a fork.
4. **Stateless app processes in full profiles.** No local disk state, no in-memory session, no sticky sessions. Any process can be killed and replaced.
5. **Configuration by environment; secrets by reference** (§6). No secret in the image, the repo or `config.json`.
6. **Standard protocols at the seams:** S3 API for objects, SMTP or HTTPS for mail, OTLP for telemetry, Prometheus text for metrics, clamd protocol for virus scanning. Moving between a self-hosted and a managed service is a URL change.
7. **Degrade, do not fail.** PDF, mail, scanning and the assistant are queued work: when they are slow or down, quoting and booking still work (doc 08 §5).
8. **India region for every store of record** (doc 08 §4, `OQ-47`).

## 2. Profiles

**Personal — minimal OCI installation (OQ-45, OQ-51).** Run one container serving the PWA, API and in-process worker with one persistent volume for SQLite and local documents. No external database or cluster is required. Use a single writer, enable foreign keys on every connection and keep a separate migration history. Store amounts and percentages as scaled integers (2 and 3 decimal places respectively). Reuse the calculation engine and API contracts for supported features (OQ-55).

Use a transactional SQLite job table with retry and restart recovery in place of pg-boss. Enforce access in the application and check overlapping effective dates within the write transaction. Reject unsupported features explicitly. Test fresh installation, restart with pending work, consistent backup and restore of database and files, and matching calculation vectors on both stores. Before moving to multiple replicas, migrate to PostgreSQL and reconcile IDs, record counts, document checksums and monetary totals.

**Full profiles** use PostgreSQL. The PostgreSQL-specific requirements below and in docs 05, 13 and 16 apply to these profiles. Choose topology by measured load and availability needs. No specific cloud provider is required.

| | **S — small** | **M — standard** | **L — scaled** |
| --- | --- | --- | --- |
| Intended for | pilot, a small intermediary, staging | production default | high volume or strict availability |
| Hosts | 1 | 2–3 | many, or a managed container platform |
| App processes | 1 × `all` | 2 × `web`, 1–2 × `worker` | N × `web` (autoscaled), worker pools per queue group |
| Edge | reverse proxy with automatic TLS on the host | reverse proxy or load balancer, WAF rules | load balancer + WAF + CDN for static assets |
| PostgreSQL | one instance on the host | primary + one standby, connection pooler | primary + synchronous standby + read replica for reports, pooler, automated failover |
| Object storage | filesystem driver on an encrypted volume, or a bucket | S3-compatible bucket, versioned | S3-compatible bucket, versioned, lifecycle rules |
| Field-encryption key | key file from the host secret store | KMS or secret manager | KMS/HSM with a public-key wrap (doc 05 §0) |
| Virus scanning | `clamd` on the host | `clamd` service | `clamd` pool |
| PDF rendering | inside the `all` process | inside `worker` | dedicated `worker` pool (queue group `render`) |
| Telemetry | JSON logs to the host journal, `/metrics`, uptime check | collector → metrics, logs, traces store; alerting | same, with SLO burn alerts, error tracking, on-call |
| Deploy | stop, migrate, start (seconds of downtime) | rolling, one node at a time | rolling or blue-green, automated rollback |
| Backups | nightly base backup + WAL archive to a second location | same, verified nightly | same, cross-zone, restore tested by automation |
| Availability target | best effort (single host) | 99.5% (NFR-3) | 99.9% *(confirm)* |

Rules for profiles:

- A deployment **moves up one row at a time** by changing configuration and adding infrastructure; no data migration is needed between profiles except object storage (filesystem → bucket: a copy job, `OPS-05`).
- Profile S is not a toy: every security control of doc 08 is on in every profile (TLS, RLS, encryption, scanning, audit, backups). S gives up redundancy, not safety.
- The dev stack (`dev-stack/ssmd`) is profile S with development drivers (console mail, fake OTP).

## 3. Process model

```mermaid
flowchart LR
  U[Browsers] --> E[Edge: TLS, WAF, static assets]
  E --> W[web processes<br/>domain API + contract surface + SSE]
  W --> PB[(pooler)] --> PG[(PostgreSQL primary)]
  PG -. streaming replication .-> SB[(standby)]
  PG -. replication .-> RR[(read replica: reports)]
  K[worker processes<br/>pg-boss queues + schedules] --> PB
  W & K --> OBJ[(object storage)]
  K --> AV[clamd]
  K --> PP[pdfprep: internal, no egress]
  K --> EXT[SMS / WhatsApp / email / AI provider]
  W & K --> KMS[secret manager / KMS]
  W & K -. OTLP .-> COL[telemetry collector]
```

| Role | Runs | Scales on |
| --- | --- | --- |
| `web` | HTTP for `/api/v1` and the ChloroFilOS contract, SSE streams, serves the built PWA when no CDN is used | CPU and open connections |
| `worker` | pg-boss consumers and schedules; started with `WORKER_QUEUES` naming the queue groups it serves | queue depth and job age |
| `all` | both, in one process | — (profile S) |
| `migrate` | one-shot: runs `db:migrate` as `calc_migrator`, then exits | — |

Queue groups, so worker pools can be split in profile L:

| Group | Jobs | Why separate |
| --- | --- | --- |
| `default` | domain events, notifications, reminders, housekeeping | short, many |
| `render` | quote, invoice and statement PDFs | needs Chromium, memory heavy |
| `bulk` | policy import, exports, rate-card import | long, CPU heavy |
| `scan` | virus scan of uploads | depends on `clamd` |
| `ai` | policy extraction (AI-1) | external latency, cost limits |

Rules: schedules run once across the fleet (pg-boss guarantees it); every job is idempotent and has a retry policy and a dead-letter queue (doc 08 §5); a `web` process never renders a PDF or calls a provider inline.

**SSE at scale.** A stream reads the per-workspace change log in PostgreSQL from its checkpoint; it holds no state another node lacks, so reconnecting to any node is correct and no sticky sessions are needed. Each `web` process caps its open streams (`SSE_MAX_STREAMS`) and reports the count as a metric; the pooler is sized so streams do not hold database connections while idle (a stream polls or is woken, it does not hold a transaction) *(the wake-up mechanism follows the framework contract)*.

## 4. Adapters and drivers

| Concern | Unit | Interface | Drivers by profile |
| --- | --- | --- | --- |
| Object storage | AP-09 | put, get, signed URL, delete, versions | `fs` (S, dev) · `s3` (M, L; any S3-compatible service) |
| Key encryption | AP-06 | wrap, unwrap, key version | `file` (personal, S, dev) · `kms` (M) · `kms-public-key` (L) |
| SMS / WhatsApp OTP | AP-13 | send(template, variables) | `console` (dev) · provider drivers (`OQ-29`) |
| Email | AP-13 | send(template, variables) | `console` (dev) · `smtp` · provider API |
| Virus scan | AP-10 | scan(stream) → clean / infected / error | `clamd` (all) · `none` allowed **only** when `NODE_ENV` is not production |
| PDF | AP-14 | render(template, data) → bytes | in-process Chromium (S) · worker pool (M, L) |
| LLM | AP-19 | turn, extract | `off` (default) · `local` (loopback) · `compatible` (HTTPS) · `claude`. Enabled endpoints use the Messages protocol. |
| Policy file text (AI-1) | AP-10 client, POL-04 | `POST /extract` (PDF, PNG, JPEG) → text per page | `pdfprep` sidecar (`deploy/pdfprep`: poppler-utils and tesseract-ocr as separate processes, never MuPDF) on an internal network with the worker · none: `PDFPREP_ADDRESS` unset, policy extraction off. It never masks or calls a model; POL-04 masks. |
| Telemetry | AP-15 | logs, metrics, traces | stdout + `/metrics` (all) · opt-in OTLP exporter |
| Read side | RPT-01 | reporting connection | primary (S) · read replica via `DATABASE_READONLY_URL` (M, L) |
| Cache | TAR-04 | tariff bundle | process memory (all); no shared cache is needed because the bundle is keyed by checksums. Every process LISTENs for `tariff_change` (migration 0058) on `DATABASE_LISTEN_URL`: unset in S (`DATABASE_URL`), the primary directly in M and L |

A driver is selected by one environment variable per concern (`STORAGE_DRIVER`, `KEY_DRIVER`, …). `AP-01` validates the combination at boot and refuses to start on an unsafe one (for example `SCAN_DRIVER=none` or `KEY_DRIVER=file` with a world-readable key in production).

## 5. Database

- **Version:** PostgreSQL 18 (decided, OQ-92); the same major version in every environment: the images of `deploy/db`, CI (both workflow files) and the dev stack. A move to the next major is one change for all of them; an installation on 16 moves with `deploy/db/upgrade-major.sh`.
- **Roles:** `calc_migrator` (migrations only), `calc_app` (the server), `calc_readonly` (reports), `calc_definer` (doc 05 §11.2). Each has its own credential; the server never holds the migrator's.
- **Pooling:** PgBouncer 1.26 in transaction mode with `max_prepared_statements` on, in M and L (decided, OQ-92; `deploy/db/pgbouncer-start.sh`). It is safe because the actor settings are transaction-local (`set_config(…, true)`, doc 05 §11.2) and no code relies on session state. pg-boss goes through the pooler: it takes transaction-scoped locks only and does not LISTEN. The one LISTEN connection of each web and worker process (TAR-04 `tariff_change`, AP-02 `listen`) cannot go through it: `DATABASE_LISTEN_URL` names the primary directly as `calc_app`, and failover repoints it with the migrator. The migrator, which holds a session advisory lock, connects to the primary directly (M `db:5432`, L HAProxy `db:5432`).
- **Connections budget:** `web` pool size × web processes + `worker` pool size × workers ≤ pooler limit < PostgreSQL `max_connections`; the numbers are per profile in the runtime config (`deploy/profiles/*.db.env.example`), not in code. `deploy/db/budget.sh` checks it: each process holds `DATABASE_POOL_MAX` as `calc_app` plus pg-boss's 4, and `DATABASE_POOL_MAX` as `calc_readonly`; the two pooler limits and the direct connections stay under `max_connections`, because after a failover in M, or with the read replica down in L, both reach one node.
- **Replication:** M has one streaming standby over a physical replication slot (`compose.m.yml`), falling back to the pgBackRest archive. L runs Patroni with etcd (3 members) and HAProxy in front of PgBouncer (`compose.l.yml`): a synchronous standby in strict synchronous mode (no committed transaction lost on failover; with no synchronous standby, writes wait) and an asynchronous read replica for reports through `DATABASE_READONLY_URL`. Report queries tolerate replica lag and show "as of" time *(open: the reports read the primary today, OQ-92)*.
- **Failover:** manual and documented in M (`deploy/db/failover.sh`: fence the primary, promote the standby, repoint PgBouncer and the migrator; `deploy/README.md`); automatic in L by Patroni (decided, OQ-92), or by the managed service. On Kubernetes, CloudNativePG would take the place of Patroni, etcd and HAProxy; nothing is built for it. After a failover the UNLOGGED tables (`iam.throttles`, `iam.oauth_states`) are empty: rate-limit counters restart and in-flight OAuth sign-ins must be repeated (doc 05 §2). This is accepted.
- **Migrations without downtime (M, L):** expand → deploy → contract. A release may add (tables, nullable columns, indexes built concurrently); a later release removes. The old and the new app version must both run against the schema during a rolling deploy. Before first release migrations are edited in place (CLAUDE.md); this rule starts at first release.
- **Housekeeping:** autovacuum tuned for the append-heavy tables (`audit_log`, `commission.entries`, the sync log); partitioning of `platform.audit_log` by month is prepared when it passes about 50 million rows *(confirm)*, not before.
- **Search (OQ-53):** Use PostgreSQL `pg_trgm` indexes for advanced name and policy-number search. SQLite supports exact and prefix matching on indexed normalized values. Apply tenant and user visibility before ranking or counting matches. Both stores must support direct lookup without an external service.

## 6. Configuration, secrets and keys

For minimal deployments, mount a versioned, read-only key file from a host secret store accessible only to the service account. Keep it outside the image, data volume and database backups. Back up keys separately and test recovery after rotation. If the configured key is unavailable, refuse operations requiring it. Never generate a replacement silently.

| Kind | Where | Examples |
| --- | --- | --- |
| Build-time | image | code, engine version |
| Runtime, non-secret | environment variables; `config.json` for the client | role, drivers, pool sizes, URLs, feature defaults |
| Business settings | `platform.settings` (audited) | branding, toggles, quote validity, reminder cadence |
| Secrets | secret store, injected as environment or mounted files | database passwords, pepper, provider keys, OAuth client secrets, AI provider key |
| Keys | KMS or key file | field-encryption key-encryption keys (versioned), signing key for QR and share tokens |

- **S:** secrets in a root-only file loaded by the service manager (systemd credentials *(confirm)*). **M, L:** a secret manager; the app reads at start and on a reload signal.
- **Rotation runbooks** (one each): database passwords; the HMAC pepper (dual-pepper window: verify with old and new, write with new); field-encryption keys (new key version for writes, background re-wrap of data keys, old version kept until done); session signing; provider keys.
- `AP-01` prints a redacted configuration summary at boot and fails fast on a missing or malformed value.

## 7. Edge and network

- **TLS** 1.2 or later, HSTS, automatic certificate renewal. In S the reverse proxy on the host does it (Caddy *(confirm)*); in M and L the load balancer.
- **One origin** for the PWA, `/api/v1` and the contract surface (cookies and CSRF depend on it, doc 06 §1). Static assets are fingerprinted and cached for a year; `index.html`, `manifest.webmanifest`, the service worker and `/app-config` are never cached by the edge.
- **CDN (L):** static assets only. API responses are not cached at the edge; the tariff bundle uses ETag revalidation to the origin.
- **WAF and limits:** request size caps (doc 06 §11), per-IP connection limits and a coarse request rate at the edge; the precise auth limits stay in the app (`iam.throttles`). The edge sets the client IP header and the app trusts it only from the edge's addresses (`TRUSTED_PROXIES`).
- **SSE:** proxy buffering off and idle timeout above the stream heartbeat for the stream path.
- **Network zones:** only the edge is public. App, database, pooler, `clamd` and object storage are on a private network; `pdfprep` is on an internal network of its own that only the worker joins, with no route out; the database accepts connections only from app hosts and the backup host. Outbound access from the app is limited to the configured providers.
- **Webhooks in** (provider delivery receipts, connector callbacks): verified by signature, on their own path with their own limits.

## 8. Observability

Keep local diagnostics available. External telemetry and error-reporting export is off by default in every profile. Operators may select a self-hosted or managed receiver. Require explicit enablement, an approved destination and redaction before export. The table describes available signals when configured.

| Signal | Every profile | M and L add |
| --- | --- | --- |
| Logs | structured JSON to stdout: request id, actor kind, route, status, duration; mobile, PAN and tokens masked (doc 08) | shipped by the collector, 1 year retention in India for security logs (doc 05 §11.1) |
| Metrics | `/metrics` (Prometheus text) on a private port | scraped, dashboards, alert rules |
| Traces | off | OTLP, sampled; trace id in logs and in problem responses (`request_id`) |
| Health | `/healthz` (process up), `/readyz` (the primary reachable, migrations at the expected version, required drivers reachable; the read path is reported, `degraded` when it fails, OQ-92) | used by the load balancer and the deploy |
| Errors | logged with stack and request id | error tracker with release tagging |

Metrics every deployment exports: request rate, errors and latency per route group; `calculate` latency; queue depth and oldest job age per queue group; job failures and dead letters; OTP sent, failed and throttled; open SSE streams; database pool in use and wait time; replication lag; PDF render time; provider latency and error rate; payout batches per state; days since the last successful backup and since the last restore test.

Alerts (M, L), each with a runbook: error rate or latency over the SLO (doc 08 §5); queue age over 5 minutes for `default` or 15 for `render`; dead letters above zero; replication lag over 60 seconds; pool exhaustion; disk over 80%; certificate expiry under 14 days; backup older than 26 hours; a spike in `login_failure`, `refresh_reuse_detected` or `passkey_clone_suspected`. Profile S has the uptime check, the backup-age check and the disk check, sent to one channel.

## 9. Build, release and environments

- **CI** (Gitea Actions on the lab runners *(confirm)*): install → `npm run check` (lint, types, unit and golden tests, boundary and cycle check, comment and catalog checks) → build images → contract tests against the built image with an ephemeral PostgreSQL → e2e suite of the phase → publish the image tagged by commit SHA.
- **Supply chain:** lockfile install only; dependency and secret scanning; image scan; an SBOM per image; images signed and the signature checked at deploy (doc 12 §1). A deploy refuses a dirty tree or an unsigned image.
- **Registry and signing (OQ-93):** the images are standard OCI images in a private registry named by `REGISTRY` (`<host>/<owner>`; by default a self-hosted Gitea's built-in container registry, `ghcr.io` the alternative), tagged with the full commit SHA, which is never replaced. `deploy/publish.sh` builds, pushes and signs each pushed digest with cosign and a key pair (`COSIGN_KEY`, password in `COSIGN_PASSWORD`; a KMS reference works too) and attaches the CycloneDX SBOM as an attestation; it runs where the private key is, never on the deploy host. No signature goes to Sigstore's public transparency log, which would publish private releases. `deploy.sh` and `rollback.sh` verify the signature and the attestation with the public key (`COSIGN_PUBLIC_KEY`) and pull by the verified digest, never by a tag; the release history records both digests, and a rollback verifies the recorded ones again. cosign is a pinned release fetched and checked against its SHA-256 by `deploy/cosign.sh`. Registry credentials are the operator's `docker login`, never in the repository.
- **Images:** `api` (Node; also serves the built PWA) and `api-render` (the same plus Chromium and fonts) so `web` nodes stay small. Profile S uses `api-render` for its single process.
- **Environments:**

| Environment | Profile | Data | Providers |
| --- | --- | --- | --- |
| dev (`dev-stack/ssmd`) | S | synthetic | console drivers |
| CI | S, ephemeral | seed + fixtures | console drivers |
| staging | S or M | synthetic or masked only (doc 08 §4) | sandbox accounts |
| production | S, M or L | real | live |

- **Release steps:** run `migrate` (expand) → roll `worker` → roll `web` → smoke check (`/readyz`, one calculation against a golden vector, one sign-in in staging) → a later release contracts. Rollback is redeploying the previous SHA; an expand migration is never rolled back in place.
- **Client updates:** the service worker picks up the new build; `/app-config` `min_client_version` forces a reload when an API change needs it (doc 07 §5).

## 10. Backup, recovery and continuity

| Item | Design |
| --- | --- |
| Database | continuous WAL archive + nightly base backup (pgBackRest, decided, OQ-92; `deploy/backup/backup.sh` on the primary of the moment), encrypted, to a second location in India (S: `BACKUP_DIR` on other storage; M and L: object storage); point-in-time recovery (`deploy/backup/drill.sh` with a target time); RPO ≤ 15 min, RTO ≤ 4 h (NFR-3) |
| Objects | bucket versioning and a daily copy to a second location (S with the `fs` driver: volume snapshot + nightly sync) |
| Keys and secrets | escrowed separately from the data backups; a restore without the key-encryption key cannot read PAN or bank data, so the escrow is tested in every drill |
| Restore drill | quarterly (doc 02 §7): restore to a scratch host, run the catalog checks, recompute the golden vectors and one stored quote from its snapshot, open one encrypted field |
| Provider outage | OTP falls back to the second channel; mail and PDFs queue; the assistant and extraction switch off without affecting quoting |
| Loss of the single host (S) | rebuild from image + restore; the runbook is the same as the drill |

## 11. When to move up a profile

| Signal | Action |
| --- | --- |
| Any need for uptime during deploys or host maintenance | S → M |
| `calculate` p95 over 150 ms or CPU over 70% sustained on `web` | add a `web` process |
| Queue age over the alert threshold at normal load | add a `worker`; split the `render` or `bulk` group |
| Report queries slowing writes | point `DATABASE_READONLY_URL` at a replica |
| Pool wait time above zero at peak | add the pooler (S → M) or raise its limits |
| More than about 200 concurrent SSE streams per `web` process *(confirm by load test)* | add `web` processes |
| Contractual availability above 99.5% | M → L (synchronous standby, automated failover) |

Sizing is settled by the k6 tests of doc 10 §7 on staging, not by estimate; the starting point is doc 02 §8 (one app node and one database carry about 100,000 policies).

## 12. Tenancy

Support one business with its own partners, independent dedicated installations and multiple businesses on a shared SaaS cluster. A partner belongs to a business and is never the tenant boundary. Personal SQLite installations serve one business only.

**SaaS isolation (OQ-54).** A deployment or subscription tier selects a dedicated PostgreSQL database per business or a shared PostgreSQL database. Store placement in a trusted tenant registry. A plan change must never silently redirect a tenant to an empty or different database. Resolve the business from a trusted deployment mapping and verify membership before access. Bind sessions, job dispatch, caches, files, keys, workspace sync, settings and backups to that business. Reject missing or conflicting context. Existing partner and user policies alone cannot isolate businesses in shared tables.

For shared databases, extend the full schema in doc 05 with a mandatory tenant key on business-owned rows. Scope business uniqueness and foreign keys by tenant. Enforce tenant isolation through forced row-level security alongside partner and user policies. Set context within each transaction and fail closed when absent. Explicitly catalogue shared reference data. Require tenant-aware migrations, policies and restore procedures before admitting a second business.

Before enabling SaaS, test two businesses with identical local identifiers. Verify independent access, exports, queued work, sync and restore, including denial of cross-business requests. Load-test each target topology against doc 08 and publish measured capacity and bottlenecks.

## 13. Delivery units

Added to the catalogue of doc 14 §3.8; their HLD is the sections above.

| Id | Unit | Responsibility | LLD (deliverables) | Depends on | Phase |
| --- | --- | --- | --- | --- | --- |
| OPS-07 | `profiles` | The three profiles as checked-in configuration sets and the boot-time validation of driver combinations | `deploy/profiles/{s,m,l}.env.example`, the validation table in `AP-01`, a test that each example boots in CI | AP-01, OPS-05 | P0–P3 |
| OPS-08 | `edge` | Reverse proxy or load balancer configuration, TLS, cache rules, limits, trusted proxies | `deploy/edge/` configs per profile; a header and cache-rule test in the e2e suite | OPS-05 | P3 |
| OPS-09 | `telemetry` | Collector configuration, dashboards, alert rules, runbook links | `deploy/telemetry/` (collector config, dashboards as code, alert rules); each alert names its runbook | AP-15 | P3 |
| OPS-10 | `secrets-keys` | Secret injection per profile and the rotation runbooks | `deploy/secrets/README.md` (no values), rotation scripts, a rotation rehearsal in staging | AP-01, AP-06 | P3 |
| OPS-11 | `database-ops` | Pooler, replication, failover, backup configuration, the `migrate` one-shot | `deploy/db/` (images, pooler and Patroni config, budget check, failover, upgrade from 16), `deploy/compose.{m,l}.yml`, `deploy/backup/`, runbook in `deploy/README.md` (OQ-92) | AP-03, OPS-06 | P3 |
| OPS-12 | `release` | The CI pipeline, image signing, SBOM, deploy and rollback scripts, smoke checks | `.gitea/workflows/`, `deploy/publish.sh`, `deploy/deploy.sh`, `deploy/rollback.sh`, `deploy/smoke.sh`, `deploy/cosign.sh`, `deploy/lib/releases.sh`, `deploy/lib/images.sh` (OQ-90, OQ-93) | OPS-02, OPS-03, OPS-04 | P0–P3 |

## 14. Deployment decisions and open choices

| ID | Question | Default taken |
| --- | --- | --- |
| OQ-50 | Tenancy | All three deployment models (§12), decided |
| OQ-51 | Hosting | Provider-independent OCI, personal to clustered (§2), decided |
| OQ-52 | Telemetry | Self-hosted or managed, external export opt-in (§8), decided |
| OQ-53 | Search | PostgreSQL trigram indexes and SQLite native lookup (§5), decided |
| OQ-92 | Production database | PostgreSQL 18 everywhere; PgBouncer 1.26 in transaction mode (M, L); M: primary + one streaming standby, pgBackRest to object storage, manual failover; L: Patroni + etcd + HAProxy, a synchronous standby and a read replica; CloudNativePG only if on Kubernetes (§5, §10), decided |
