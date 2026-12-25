#!/usr/bin/env bash
# Starts PostgreSQL 18 as the primary or a streaming standby (doc 20 §5): DB_NODE is this node's service name,
# DB_PRIMARY the primary's (db-topology.env, rewritten by failover.sh). Profile S sets neither: one primary.
# A standby with an empty data folder clones the primary with pg_basebackup over its own replication slot and falls
# back to the pgBackRest archive when the primary's WAL is gone. Every node archives once it is primary.
set -euo pipefail
. /usr/local/lib/calc-db/lib.sh
check_layout /var/lib/postgresql
node=${DB_NODE:-db} primary=${DB_PRIMARY:-${DB_NODE:-db}}
role=$(db_role "$node" "$primary")
args=(-c wal_level=replica -c archive_mode=on -c "archive_command=pgbackrest --stanza=calc archive-push %p" -c archive_timeout=600
  -c password_encryption=scram-sha-256 -c "max_connections=${POSTGRES_MAX_CONNECTIONS:-100}" -c max_wal_senders=10
  -c max_replication_slots=10 -c "max_slot_wal_keep_size=${MAX_SLOT_WAL_KEEP_SIZE:-20GB}" -c hot_standby=on -c hot_standby_feedback=on)
as_postgres() { if [[ $(id -u) == 0 ]]; then gosu postgres "$@"; else "$@"; fi; }
if [[ -s $PGDATA/pg_hba.conf ]] && ! grep -q '^host replication replicator ' "$PGDATA/pg_hba.conf"; then
  echo 'host replication replicator all scram-sha-256' >> "$PGDATA/pg_hba.conf"
fi
if [[ $role == standby && ! -s $PGDATA/PG_VERSION ]]; then
  : "${REPLICATION_PASSWORD:?a standby needs REPLICATION_PASSWORD}"
  install -d -o postgres -g postgres -m 700 "$PGDATA"
  export PGPASSWORD=$REPLICATION_PASSWORD
  until pg_isready -q -h "$primary" -p 5432; do echo "waiting for the primary $primary"; sleep 2; done
  slot=$(slot_name "$node"); create=(-C)
  [[ $(psql -h "$primary" -U replicator -d postgres -XAtc "select count(*) from pg_replication_slots where slot_name = '$slot'") == 0 ]] || create=()
  as_postgres env PGPASSWORD="$PGPASSWORD" pg_basebackup -h "$primary" -U replicator -D "$PGDATA" -X stream -R -S "$slot" "${create[@]}" -c fast
  echo "restore_command = 'pgbackrest --stanza=calc archive-get %f \"%p\"'" | as_postgres tee -a "$PGDATA/postgresql.auto.conf" >/dev/null
  unset PGPASSWORD
fi
if [[ $role == standby && ! -e $PGDATA/standby.signal ]]; then
  echo "refused: $node is a standby of $primary in db-topology.env but its data is a primary's; rebuild it (deploy/README.md)" >&2; exit 1
fi
exec docker-entrypoint.sh postgres "${args[@]}" "$@"
