#!/usr/bin/env bash
# Restore drill: drill.sh <env-dir> ["YYYY-MM-DD HH:MM:SS+00"]. Restores the newest backup, or the state at that
# instant, into a scratch container and compares it with the live database. It never writes to the live stack.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); IMAGE_TAG=$(cat "$ENV_DIR/release"); export ENV_DIR IMAGE_TAG; at=${2:-}
cd "$(dirname "$0")/.."
set -a; . "$ENV_DIR/stack.env"; set +a
started=$SECONDS name="$STACK_NAME-drill-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm "$name" >/dev/null 2>&1 || true; rm -rf "${files:-/nonexistent}"; }
trap cleanup EXIT
files=$(mktemp -d "$ENV_DIR/drill.XXXXXX")
docker volume create "$name" >/dev/null
target=(); [[ -z $at ]] || target=(--type=time "--target=$at" --target-action=promote)
docker run --rm --env-file "$ENV_DIR/db.env" -v "$name:/var/lib/postgresql/data" -v "$BACKUP_DIR/postgres:/var/lib/pgbackrest:ro" -u postgres \
  --entrypoint pgbackrest calc-v2-db:16 --stanza=calc --lock-path=/tmp "${target[@]}" restore
# The archive is mounted read-only and archiving is off: a drill cannot write into the real backup.
docker run -d --name "$name" --env-file "$ENV_DIR/db.env" -v "$name:/var/lib/postgresql/data" -v "$BACKUP_DIR/postgres:/var/lib/pgbackrest:ro" \
  calc-v2-db:16 postgres -c archive_mode=off -c hot_standby=on >/dev/null
sql() { docker exec -i "$1" psql -U postgres -d calc -XAt -v ON_ERROR_STOP=1; }
for _ in $(seq 120); do [[ $(echo 'select not pg_is_in_recovery()' | sql "$name" 2>/dev/null) == t ]] && break; sleep 1; done
counts="select format('select %L, count(*) from %I.%I', schemaname||'.'||relname, schemaname, relname) from pg_stat_user_tables
  where schemaname in ('iam','catalog','tariff','quotes','partners','policies','commission','platform','workspace') and relname not in ('throttles','oauth_states') order by 1 \\gexec"
live=$(cd . && docker compose -f compose.yml ps -q db)
diff <(sql "$live" <<<"$counts") <(sql "$name" <<<"$counts") > "$files/diff" && same=yes || same=no
echo "tables compared: $(sql "$name" <<<"$counts" | wc -l), same row counts: $same"; sed 's/^/  /' "$files/diff"
echo "newest audit row: live $(sql "$live" <<<'select max(audit_log_id) from platform.audit_log'), restored $(sql "$name" <<<'select max(audit_log_id) from platform.audit_log')"
latest=$(ls "$BACKUP_DIR"/objects/*.enc | tail -1)
openssl enc -d -aes-256-cbc -pbkdf2 -pass "file:$ENV_DIR/objects.pass" -in "$latest" | tar -xzf - -C "$files"
bad=0 n=0
while IFS='|' read -r key sum; do n=$((n+1)); f=$(find "$files" -type f -path "*$key" | head -1)
  [[ -n $f && $(sha256sum "$f" | cut -d' ' -f1) == "$sum" ]] || { bad=$((bad+1)); echo "  file missing or changed: $key"; }
done < <(sql "$name" <<<"select storage_object_key||'|'||content_sha256 from platform.documents")
echo "stored files: $n checked against their checksums, $bad bad"
echo "restore took $((SECONDS-started)) s"
[[ $bad == 0 && ( $same == yes || -n $at ) ]]
