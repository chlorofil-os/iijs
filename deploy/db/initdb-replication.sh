#!/usr/bin/env bash
# First start of a new cluster (docker-entrypoint-initdb.d): the replication role of the standbys and its pg_hba line.
set -euo pipefail
[[ -n ${REPLICATION_PASSWORD:-} ]] || exit 0
psql -v ON_ERROR_STOP=1 -U postgres -d postgres -v pw="$REPLICATION_PASSWORD" <<'SQL'
create role replicator with replication login password :'pw';
SQL
grep -q '^host replication replicator ' "$PGDATA/pg_hba.conf" || echo 'host replication replicator all scram-sha-256' >> "$PGDATA/pg_hba.conf"
