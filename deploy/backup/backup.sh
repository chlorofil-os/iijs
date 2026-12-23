#!/usr/bin/env bash
# Nightly: backup.sh <env-dir>. An encrypted full backup of the database (WAL is archived all day), an encrypted
# copy of the stored files, and a check that the archive has no gap. Any failure exits non-zero for the timer to alert.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); IMAGE_TAG=$(cat "$ENV_DIR/release"); export ENV_DIR IMAGE_TAG
cd "$(dirname "$0")/.."
set -a; . "$ENV_DIR/stack.env"; set +a
compose() { docker compose -f compose.yml "$@"; }
compose exec -T -u postgres db pgbackrest --stanza=calc --type=full backup
compose exec -T -u postgres db pgbackrest --stanza=calc check
out="$BACKUP_DIR/objects/$(date -u +%Y%m%dT%H%M%SZ).tar.gz.enc"
compose run --rm -T --no-deps --entrypoint tar web -C /data/storage -czf - . | openssl enc -aes-256-cbc -pbkdf2 -salt -pass "file:$ENV_DIR/objects.pass" -out "$out.part"
mv "$out.part" "$out"
find "$BACKUP_DIR/objects" -name '*.tar.gz.enc' -mtime +14 -delete
date -u +%s > "$BACKUP_DIR/last-success"
echo "backup ok: $(basename "$out")"
