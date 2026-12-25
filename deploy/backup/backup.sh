#!/usr/bin/env bash
# Nightly: backup.sh <env-dir>. An encrypted full backup of the database (WAL is archived all day), an encrypted
# copy of the stored files, and a check that the archive has no gap. Any failure exits non-zero for the timer to alert.
# The database is backed up on its primary now (doc 20 §10): db in S, DB_PRIMARY of db-topology.env in M, the Patroni
# leader in L. In M and L the repository is in object storage (deploy/db/pgbackrest.conf); the stored files are in the
# bucket there, which is versioned, so only S copies them.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); IMAGE_TAG=$(cat "$ENV_DIR/release"); export ENV_DIR IMAGE_TAG
cd "$(dirname "$0")/.."
. db/lib.sh
set -a; . "$ENV_DIR/stack.env"; [[ ! -e $ENV_DIR/db-topology.env ]] || . "$ENV_DIR/db-topology.env"; set +a
mapfile -t files < <(compose_files . "${DB_PROFILE:-s}")
compose() { docker compose "${files[@]}" "$@"; }
primary=$(primary_service "$ENV_DIR" "${DB_PROFILE:-s}")
compose exec -T -u postgres "$primary" pgbackrest --stanza=calc stanza-create
compose exec -T -u postgres "$primary" pgbackrest --stanza=calc --type=full backup
compose exec -T -u postgres "$primary" pgbackrest --stanza=calc check
if [[ ${DB_PROFILE:-s} == s ]]; then
  out="$BACKUP_DIR/objects/$(date -u +%Y%m%dT%H%M%SZ).tar.gz.enc"
  compose run --rm -T --no-deps --entrypoint tar web -C /data/storage -czf - . | openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:$ENV_DIR/objects.pass" -out "$out.part"
  mv "$out.part" "$out"
  find "$BACKUP_DIR/objects" -name '*.tar.gz.enc' -mtime +14 -delete
fi
date -u +%s > "$BACKUP_DIR/last-success"
echo "backup ok: database on $primary${out:+, files $(basename "$out")}"
