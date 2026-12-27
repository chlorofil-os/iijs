# Running calc-v2 on one host

One host runs everything: Caddy at the edge (TLS, cache rules and limits: `edge/README.md`), the web process, the worker and PostgreSQL, with ClamAV and the policy file reader `pdfprep` (POL-04, on an internal network with the worker only) beside them, each in a container. Needs Docker with Compose, git, openssl and curl.

## First installation

```sh
deploy/init-env.sh /etc/calc-v2 https://calc.example.in ops@example.in   # settings and secrets; "internal" instead of the e-mail for a private certificate
# add REGISTRY and COSIGN_PUBLIC_KEY to /etc/calc-v2/stack.env and publish the commit first (Signed images, below)
deploy/deploy.sh /etc/calc-v2
docker compose -p calc-v2 exec web node apps/api/dist/create-admin.mjs --name "Full Name" --mobile +919876543210
```

- Put a real `OTP_DRIVER` and `EMAIL_DRIVER` in `/etc/calc-v2/app.env` before the first sign-in (`apps/api/.env.example` names every key). With `console` nobody receives a code.
- `PDFPREP_ADDRESS=pdfprep:8080` is written for the policy file reader; it is used only once AI-1 is on in the app (OQ-94). An installation from before it adds the line to `app.env` to read policy files.
- Point `BACKUP_DIR` in `/etc/calc-v2/stack.env` at storage on another machine, in India.
- Keep copies of `kek.json`, `db.env` and `objects.pass` apart from the backups. Without `kek.json` no PAN or bank account can be read again; without the other two no backup can be opened.
- ClamAV scans every upload and needs about 1.5 GB of memory. Its first start downloads the signatures and takes a few minutes; documents show "Scanning" until then.

Modules start switched off except the calculator and saved quotes. An administrator switches them on in the Modules card, under Operations.

## Signed images

A release is a pair of standard OCI images, `calc-v2-api` and `calc-v2-api-render`, in a private registry, tagged with the full commit SHA and signed with cosign and a key pair of your own. The deploy host never builds them: it pulls them by the digest cosign verified. The default registry is the container registry built into a self-hosted Gitea (free and private); GitHub's `ghcr.io` works the same way. Signing uses a key pair, not keyless signing, and nothing is written to or read from Sigstore's public transparency log (`--tlog-upload=false`, `--insecure-ignore-tlog=true`): a keyless or logged signature would publish every release.

`deploy/cosign.sh` runs cosign: on first use it fetches the release pinned in the script from the project's GitHub releases, checks its SHA-256 and keeps it in `~/.cache/calc-v2/cosign` (`COSIGN_HOME` moves it). No package manager is used. To move to another version, change `COSIGN_VERSION` and both sums from that release's `cosign_checksums.txt`.

Once, on the machine that publishes (a workstation or a build runner, never the deploy host):

1. The key pair: `deploy/cosign.sh generate-key-pair` writes `cosign.key` (the private key, encrypted with the password it asks for) and `cosign.pub`. Keep `cosign.key` and its password off the deploy host, in the password manager or on the publishing machine only, with a copy kept apart; a KMS key (`COSIGN_KEY=awskms://…`, `gcpkms://…`, `hashivault://…`) works too. Whoever holds it can release.
2. Copy `cosign.pub` to the deploy host, for example `/etc/calc-v2/cosign.pub`. It verifies, it cannot sign.
3. A registry token: in Gitea, *Settings → Applications → Generate New Token*, with the scope *package: Read and Write*, as a user who may write the packages of the user or organisation that owns the images. A package is as visible as its owner: make the organisation private (or limited). The deploy host needs only *package: Read*: give it a second token.
4. Log in where you publish and on the deploy host (Docker keeps the token in `~/.docker/config.json`; it is never in the repository):

   ```sh
   docker login registry.example.internal      # user name, then the token as the password
   ```

   The registry must answer over TLS with a certificate both machines trust.
5. In `/etc/calc-v2/stack.env` on the deploy host:

   ```sh
   REGISTRY=registry.example.internal/calc      # <host>/<owner>: the images are $REGISTRY/calc-v2-api:<commit>
   COSIGN_PUBLIC_KEY=/etc/calc-v2/cosign.pub
   ```

To use `ghcr.io` instead: `REGISTRY=ghcr.io/<owner>`, a GitHub personal access token (classic) with `write:packages` to publish and `read:packages` on the deploy host, `docker login ghcr.io`, and keep the packages private (the default for a new one). Private images count against the free GitHub Packages storage and transfer quota. Nothing else changes.

## A new release

Where the private key is, publish the commit:

```sh
read -rs COSIGN_PASSWORD && export COSIGN_PASSWORD       # the key's password, kept out of the shell history
REGISTRY=registry.example.internal/calc COSIGN_KEY=/path/to/cosign.key deploy/publish.sh   # or publish.sh <commit>
```

It builds both images from the commit (never uncommitted changes), pushes them tagged with the commit SHA, signs each pushed digest and attaches the image's SBOM as a CycloneDX attestation. A commit whose tag is already in the registry is refused: a tag is never replaced. If a run stops after the push, delete that package version in the registry and run it again.

Then on the deploy host:

```sh
git pull && deploy/deploy.sh /etc/calc-v2
```

It verifies the signature and the SBOM attestation of both images of the commit with `cosign.pub`, pulls them by that digest, builds the images of `deploy/` on the host (database, edge, `pdfprep`; not signed, OQ-95), migrates, starts the new worker, then the new web process, and runs `smoke.sh`: the app page, `/app-config` and a refused request through the edge, and one calculation of golden vector G1 (doc 10) in the web container (`node apps/api/dist/smoke-calc.mjs`). An image that is unsigned, signed with another key or without its attestation is refused before anything runs. If the new version does not become healthy the previous one is started again and the script fails. Migrations only go forward: the previous version must be able to run on the new schema.

Each release is a line of `/etc/calc-v2/releases` (commit, time, deploy or rollback, and the digests of both images); `/etc/calc-v2/release` holds the one running. The SBOM of each release, CycloneDX, made from the lockfile by `deploy/sbom.mjs` when the image is built, is kept as `/etc/calc-v2/sbom/<commit>.cdx.json` (also `/app/sbom.cdx.json` in the image and its attestation in the registry). It lists the npm packages the image runs and bundles, not the packages of the base image or the Chromium of the worker. The database and edge images are still built on the host.

## Going back to an earlier release

```sh
deploy/rollback.sh /etc/calc-v2              # the release before the one running now
deploy/rollback.sh /etc/calc-v2 <commit>     # a commit released here before
```

It verifies the earlier release's images again, by the digests its line in `releases` recorded, pulls them, starts its worker and web and runs the smoke check, without a migration: the database stays as the newer release left it, which the earlier one can run on. A release from before signed images has no digests: its tag must have been published and signed since, or it is refused. When the earlier release does not come up, the one that was running is started again. A commit that never ran on this host is refused. Do not use `deploy.sh <commit>` to go back: it migrates, and an older commit refuses a database that holds a migration it does not know.

## Watching it

```sh
*/5 * * * *  /path/to/calc-v2/deploy/watch.sh /etc/calc-v2 || true     # cron mails what it prints
```

`watch.sh` prints one line per problem and exits 1: the app or a container down (in M and L the database services of the profile; after a failover in M the new primary, never the fenced node, and a missing standby), no good backup for 26 hours, a disk over 80 %, a job that failed for good in the last day, a certificate about to end. It prints nothing when all is well.

## A new encryption key

```sh
deploy/rotate-key.sh /etc/calc-v2
```

It adds a version to `kek.json`, makes it the active one and restarts the app; when the app does not come up, the former key is active again. Do it once a year and when someone who knew the key leaves. Older versions stay in the file, because what they protect is not written again. Copy `kek.json` to its safe place afterwards.

## Backups

Run every night, for example from a systemd timer or cron, and alert on a non-zero exit:

```sh
deploy/backup/backup.sh /etc/calc-v2
```

- Database: an encrypted full backup, plus every change archived within 10 minutes. 14 full backups are kept. Taken on the primary of the moment; in profiles M and L the repository is in object storage (`PGBACKREST_REPO1_*` of `db.env`).
- Stored files: one encrypted archive a night, kept 14 days (profile S; in M and L they are in the versioned bucket).
- `last-success` in the backup folder holds the time of the last good run.

## Restore drill, every quarter

```sh
deploy/backup/drill.sh /etc/calc-v2                             # the newest state
deploy/backup/drill.sh /etc/calc-v2 "2026-12-22 09:30:00+00"    # the state at a moment
```

It restores into a scratch container, compares the row count of every table with the live database, checks every stored file against its checksum, prints the time it took and removes the scratch copy. It never writes to the live database or the backups. Rate-limit counters are not backed up and start again from zero.

To recover for real on a new host: copy `/etc/calc-v2` and the backup folder there, restore into the `pgdata` volume with the `pgbackrest … restore` line of `drill.sh`, unpack the newest file archive into the `objects` volume, then run `deploy.sh`.

## Profiles S, M and L

`deploy/profiles/{s,m,l}.env.example` hold the driver choices and sizes of the three profiles of doc 20 §2; this host is profile S. A key with a value is the profile's choice; an empty key is a value or secret of the installation. In production the server refuses to start without `CLAMD_ADDRESS`, and with `KEY_DRIVER=file` when others can read the key file (doc 20 §4). The database of each profile is in `deploy/profiles/{s,m,l}.db.env.example` (next section).

## Database

PostgreSQL 18 in every profile, in CI and in the images (`deploy/db/Dockerfile`). Profile S runs one `db`; M and L add the services of `compose.m.yml` or `compose.l.yml`, chosen by `DB_PROFILE` in `stack.env` (Docker Compose 2.24 or later); `deploy.sh` starts the database services of the profile (in M the primary and standby of `db-topology.env`), then migrates. `/readyz` needs the primary only: a failed read path shows as `degraded`. On several hosts, each service runs on its own host with the same settings.

| Profile | Database | Pooler | Failover |
| --- | --- | --- | --- |
| S | one PostgreSQL | none | restore from backup |
| M | `db` and `db2`: primary and one streaming standby over a replication slot | PgBouncer 1.26, transaction mode | manual, `deploy/db/failover.sh` |
| L | Patroni on `patroni1`–`patroni3` with etcd (3 members): a synchronous standby (no committed transaction lost) and an asynchronous read replica for reports; HAProxy is the app's `db` | PgBouncer 1.26 on each node | automatic (Patroni) |

### Moving to profile M or L

```sh
deploy/db/profile-setup.sh /etc/calc-v2 m     # or l
```

It adds the database keys of the profile to `stack.env`, `db.env` and the new `pooler.env`, makes the replication password, writes `db-topology.env` (M: `db` primary, `db2` standby), points `DATABASE_URL` and `DATABASE_READONLY_URL` of `app.env` at the pooler (M `pgbouncer:6432`, L `db:6432` and `db:6433`) and checks the connections budget. Fill in the object storage keys it lists (pgBackRest's repository moves to the bucket). The migrator stays on `db:5432`, direct: it takes a session lock, which a transaction pooler cannot hold. For the same reason it adds `DATABASE_LISTEN_URL` (`calc_app` on `db:5432`): each web and worker process LISTENs there for tariff changes (TAR-04), and a transaction pooler does not deliver NOTIFY. An existing primary also needs `deploy/db/replication-role.sh /etc/calc-v2` and a restart; a new cluster makes the role itself. The standby clones the primary at its first start and streams from then on.

### The connections budget

```sh
deploy/db/budget.sh /etc/calc-v2/{app,stack,db,pooler}.env
```

`DATABASE_POOL_MAX` × processes (as `calc_app`, plus pg-boss's 4 each) must fit the pooler limit `PGBOUNCER_APP_POOL`, the `calc_readonly` connections `PGBOUNCER_READONLY_POOL`, and both limits with `DIRECT_CONNECTIONS` must stay under `POSTGRES_MAX_CONNECTIONS` (doc 20 §5). It exits 1 and names each broken rule. `deploy.sh` and `rollback.sh` run it too, with the profile's defaults under the installation's settings, and change nothing when it fails. Run it after any change of processes or pool sizes.

### Failover in profile M

When the primary is lost, or for planned maintenance:

```sh
deploy/db/failover.sh /etc/calc-v2 --dry-run   # the steps, nothing changed
deploy/db/failover.sh /etc/calc-v2 --yes
```

1. It refuses unless the standby is a running standby, and prints how far behind it is.
2. It fences the primary: stopped, and marked `FENCED` in its volume so it refuses to start again. Only then does it promote the standby, so two primaries never take writes.
3. It writes `db-topology.env` (the old standby is the primary, no standby), points `MIGRATE_DATABASE_URL` and `DATABASE_LISTEN_URL` at it and restarts PgBouncer on it; web and worker reconnect through PgBouncer, and are restarted when `DATABASE_LISTEN_URL` moved, since they read it at boot.

Rate-limit counters restart and a Google or Microsoft sign-in in progress is repeated (doc 20 §5). What the old primary wrote after the standby's last replay stays on it; with the primary lost, that is at most the replay lag printed in step 1.

Then rebuild the old primary as the new standby: `docker compose -f compose.yml -f compose.m.yml rm -sf db`, `docker volume rm calc-v2_pgdata`, set `DB_STANDBY=db` in `db-topology.env`, `docker compose … up -d db`: it clones the new primary over its own slot. Take a full backup (`deploy/backup/backup.sh`). To make `db` the primary again later, run `failover.sh` once more when convenient.

### Failover in profile L

Automatic: when the leader is lost, Patroni promotes the synchronous standby within about 30 seconds and HAProxy follows its REST API (`/primary`). `docker compose -f compose.yml -f compose.l.yml exec patroni1 patronictl -c /tmp/patroni.yml list` shows the members; `patronictl … switchover` moves the leader for maintenance. With no synchronous standby left, writes wait rather than run unprotected (strict synchronous mode). Reports read the replica `patroni3` through `db:6433`, with the synchronous standby standing in; they may lag the primary by seconds.

### From PostgreSQL 16

The 18 image refuses a volume that still holds a 16 cluster. Before the first release on 18, a profile S installation runs:

```sh
deploy/db/upgrade-major.sh /etc/calc-v2 --dry-run   # the steps
deploy/db/upgrade-major.sh /etc/calc-v2
```

It stops the app, dumps the 16 cluster, moves it aside to `16-old/` inside the volume, loads the dump into 18, compares the row count of every table, moves the pgBackRest stanza to 18 and takes a full backup. Then run `deploy.sh` and a restore drill, and remove `16-old/` and the dump file afterwards.

## Monitoring

Run `deploy/telemetry/s-checks.sh /etc/calc-v2` every 5 minutes: uptime through the edge, backup age and disk use, sent to the channel in `ALERT_WEBHOOK_URL` of `stack.env` or as a non-zero exit. Larger installations use the collector, alert rules and dashboard of `deploy/telemetry/` (its README); every alert names its runbook in `deploy/telemetry/runbooks/`.
