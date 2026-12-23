# Runbook: disk over 80%

Alert: `CalcDiskUsageHigh` (M and L), or the disk check of `s-checks.sh` (profile S).

## Check

1. Which filesystem: `df -h`. The usual ones: the Docker data root (images, container logs), the PostgreSQL volume, the backup folder.
2. `docker system df`; container logs are capped at 10 × 20 MB per container (deploy/compose.yml).
3. PostgreSQL: WAL piling up because archiving fails (`pgbackrest check`), or table bloat on the append-heavy tables (doc 20 §5).

## Act

- Old images: `docker image prune` (keep the current and the previous release, the rollback needs it).
- WAL archive failing: fix the archive target first; never delete WAL by hand.
- Data growth: extend the volume. Backups: pgBackRest keeps 14 full backups and stored-file archives 14 days (deploy/README.md).

## Close

Under 80% with room for a month of growth at the current rate.
