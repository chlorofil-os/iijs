# Running calc-v2 on one host

One host runs everything: Caddy at the edge (TLS, cache rules and limits: `edge/README.md`), the web process, the worker and PostgreSQL, with ClamAV beside them, each in a container. Needs Docker with Compose, git, openssl and curl.

## First installation

```sh
deploy/init-env.sh /etc/calc-v2 https://calc.example.in ops@example.in   # settings and secrets; "internal" instead of the e-mail for a private certificate
deploy/deploy.sh /etc/calc-v2
docker compose -p calc-v2 exec web node apps/api/dist/create-admin.mjs --name "Full Name" --mobile +919876543210
```

- Put a real `OTP_DRIVER` and `EMAIL_DRIVER` in `/etc/calc-v2/app.env` before the first sign-in (`apps/api/.env.example` names every key). With `console` nobody receives a code.
- Point `BACKUP_DIR` in `/etc/calc-v2/stack.env` at storage on another machine, in India.
- Keep copies of `kek.json`, `db.env` and `objects.pass` apart from the backups. Without `kek.json` no PAN or bank account can be read again; without the other two no backup can be opened.
- ClamAV scans every upload and needs about 1.5 GB of memory. Its first start downloads the signatures and takes a few minutes; documents show "Scanning" until then.

Modules start switched off except the calculator and saved quotes. An administrator switches them on in the Modules card, under Operations.

## A new release

```sh
git pull && deploy/deploy.sh /etc/calc-v2
```

It builds the commit (never uncommitted changes), migrates, starts the new worker, then the new web process, and runs `smoke.sh`: the app page, `/app-config` and a refused request through the edge, and one calculation of golden vector G1 (doc 10) in the web container (`node apps/api/dist/smoke-calc.mjs`). If the new version does not become healthy the previous one is started again and the script fails. Migrations only go forward: the previous version must be able to run on the new schema.

Each release is a line of `/etc/calc-v2/releases` (commit, time, deploy or rollback); `/etc/calc-v2/release` holds the one running. The SBOM of each release, CycloneDX, made from the lockfile by `deploy/sbom.mjs` when the image is built, is kept as `/etc/calc-v2/sbom/<commit>.cdx.json` (also `/app/sbom.cdx.json` in the image). It lists the npm packages the image runs and bundles, not the packages of the base image or the Chromium of the worker.

## Going back to an earlier release

```sh
deploy/rollback.sh /etc/calc-v2              # the release before the one running now
deploy/rollback.sh /etc/calc-v2 <commit>     # a commit released here before
```

It starts the earlier commit's worker and web and runs the smoke check, without a migration: the database stays as the newer release left it, which the earlier one can run on. When the earlier release does not come up, the one that was running is started again. A commit that never ran on this host is refused. Do not use `deploy.sh <commit>` to go back: it migrates, and an older commit refuses a database that holds a migration it does not know.

## Watching it

```sh
*/5 * * * *  /path/to/calc-v2/deploy/watch.sh /etc/calc-v2 || true     # cron mails what it prints
```

`watch.sh` prints one line per problem and exits 1: the app or a container down, no good backup for 26 hours, a disk over 80 %, a job that failed for good in the last day, a certificate about to end. It prints nothing when all is well.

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

- Database: an encrypted full backup, plus every change archived within 10 minutes. 14 full backups are kept.
- Stored files: one encrypted archive a night, kept 14 days.
- `last-success` in the backup folder holds the time of the last good run.

## Restore drill, every quarter

```sh
deploy/backup/drill.sh /etc/calc-v2                             # the newest state
deploy/backup/drill.sh /etc/calc-v2 "2026-12-22 09:30:00+00"    # the state at a moment
```

It restores into a scratch container, compares the row count of every table with the live database, checks every stored file against its checksum, prints the time it took and removes the scratch copy. It never writes to the live database or the backups. Rate-limit counters are not backed up and start again from zero.

To recover for real on a new host: copy `/etc/calc-v2` and the backup folder there, restore into the `pgdata` volume with the `pgbackrest … restore` line of `drill.sh`, unpack the newest file archive into the `objects` volume, then run `deploy.sh`.

## Profiles S, M and L

`deploy/profiles/{s,m,l}.env.example` hold the driver choices and sizes of the three profiles of doc 20 §2; this host is profile S. A key with a value is the profile's choice; an empty key is a value or secret of the installation. In production the server refuses to start without `CLAMD_ADDRESS`, and with `KEY_DRIVER=file` when others can read the key file (doc 20 §4).

## Monitoring

Run `deploy/telemetry/s-checks.sh /etc/calc-v2` every 5 minutes: uptime through the edge, backup age and disk use, sent to the channel in `ALERT_WEBHOOK_URL` of `stack.env` or as a non-zero exit. Larger installations use the collector, alert rules and dashboard of `deploy/telemetry/` (its README); every alert names its runbook in `deploy/telemetry/runbooks/`.
