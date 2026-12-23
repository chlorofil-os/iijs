# 22 — Storage adapters and migration (OQ-45, OQ-55)

## DB-01 Persistence boundary

Select `sqlite` for personal or `postgres` for full installations at bootstrap. Refuse SQLite with shared tenancy, multiple processes or remote database volumes. The application never picks a driver from a request. A repository belongs to its domain unit in doc 14. Each command runs inside one transaction bound to the resolved business and actor. Pass the same transaction to other units through their ports. Persist events and enqueue jobs before commit. Deliver notifications after commit. A retry must reuse the business key.

Each adapter implements the same domain methods, error codes, stable cursor ordering and authorization tests. The wire format stays doc 06. Domain services never receive driver-native numeric types. SQL examples in docs 05 and 16 target PostgreSQL. SQLite has independent migrations, including workspace data.

| PostgreSQL construct | SQLite equivalent | Required check |
| --- | --- | --- |
| schema.table | schema__table in one database per installation | reject cross-business imports |
| UUID, timestamptz, date | canonical text, UTC millisecond instants and IST dates | compare normalized values only |
| numeric money and rates | integer paise and thousandths of a percent | check scale and bounds before conversion, no float coercion |
| daterange exclusion | start_on and nullable end_on, indexed by natural key | insert and update triggers reject empty or overlapping half-open intervals inside a write transaction |
| RLS and grants | authenticated scoped repositories and one business per file | deny unscoped calls, test role matrix including exports and jobs |
| arrays and JSON | validated JSON text or child rows with foreign keys | version each snapshot, preserve order |
| pg_trgm | normalized indexed name and policy number | exact and escaped prefix search, stable ID tie-break |
| pg-boss and NOTIFY | DB-02 and sequence-based polling | restart recovery, no missed committed sync rows |

## DB-02 Personal jobs

Store job_id, queue, dedupe_key, payload_version, payload_json, available_at, lease_token, lease_until, attempts, last_error_code and state. Enforce unique (queue, dedupe_key). Use an indexed claim on state and available_at. Claim a due or expired job in a short immediate transaction, increment attempts and issue a fresh lease. Commit before I/O. Heartbeats, acknowledgement and retries match the current lease token. A stale worker cannot finish a reclaimed job. Use AP-08 retry budgets and dead-letter handling. Scheduled work uses the intended fire instant in the dedupe key. Recheck permissions and capability at execution. External delivery requires an idempotent provider key or reconciliation before retry.

## DB-03 Operations

Mount one persistent volume for documents and SQLite, keep keys separate. Enable foreign keys per connection, serialize writers, bound lock waits and return retryable busy errors. Never auto-create an empty database when a configured installation disappears. Apply ordered migrations with checksums on startup under exclusive ownership. Block readiness on mismatch or failed integrity checks.

The operator backup command pauses writes, drains workers, takes a consistent database snapshot and immutable file manifest, verifies checksums and resumes. Restore to a new location with matching key versions. Promotion to PostgreSQL uses a maintenance window. Import into an empty destination in dependency order, retaining IDs, event order, leases reset to pending after reconciliation, and audit timestamps. Compare foreign keys, row counts, document hashes, pending job keys, balances per partner and golden quote outputs. Switch routing only after all checks pass. Keep the source read-only. Roll back before target writes by restoring routing. After target writes require reconciliation before rollback. No public database conversion endpoint.

Exit requires doc 10 §10 on both stores plus crash during claim, overlapping dates, denied cross-user reads, expired leases, rejected duplicate events, interrupted promotion and a restore drill.
