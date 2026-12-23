# Runbook: backup older than 26 hours

Alerts: `CalcBackupStale`, `CalcBackupMarkerMissing` (M and L), or the backup-age check of `s-checks.sh` (profile S). `backup.sh` writes `last-success` in the backup folder after a good run (deploy/README.md). RPO ≤ 15 min, RTO ≤ 4 h (NFR-3).

## Check

1. Did the nightly run happen? The timer or cron log of `deploy/backup/backup.sh <env-dir>`; it exits non-zero on any failure.
2. Run it by hand and read the error: `deploy/backup/backup.sh <env-dir>`.
3. `docker compose -p calc-v2 exec -u postgres db pgbackrest --stanza=calc check`: WAL archiving, the repository, the cipher pass.
4. Free space in `BACKUP_DIR` (`disk-usage.md`); the mount to the second location is present.

## Act

- Fix the cause and run `backup.sh` until it succeeds; confirm `last-success` is new.
- WAL archiving broken means the RPO is broken too: treat it as urgent even if the nightly full backup ran.

## Close

A successful run, a fresh `last-success`, and `pgbackrest check` clean.
