#!/usr/bin/env bash
# One node of profile L (doc 20 §5): Patroni runs PostgreSQL 18 and holds the leader key in etcd. Writes patroni.yml
# from the environment and runs Patroni; `patroni-start.sh --print` prints it instead (deploy/db/db.test.mjs).
#   PATRONI_NAME            this node (its service name)          PATRONI_ETCD_HOSTS  etcd1:2379,etcd2:2379,etcd3:2379
#   PATRONI_NOSYNC/NOFAILOVER  "true" on the read replica of the reports: never synchronous, never the leader
#   POSTGRES_PASSWORD, REPLICATION_PASSWORD, POSTGRES_MAX_CONNECTIONS
# Synchronous and strict: a commit returns only once the synchronous standby has it, so a failover loses none; with no
# synchronous standby left, writes wait rather than go unprotected.
set -euo pipefail
: "${PATRONI_NAME:?}" "${PATRONI_ETCD_HOSTS:?}" "${POSTGRES_PASSWORD:?}" "${REPLICATION_PASSWORD:?}"
lib=/usr/local/lib/calc-db
[[ ${1:-} == --print ]] || { . "$lib/lib.sh"; check_layout /var/lib/postgresql; }
yaml() {
  cat <<YAML
scope: calc
name: $PATRONI_NAME
restapi:
  listen: 0.0.0.0:8008
  connect_address: $PATRONI_NAME:8008
etcd3:
  hosts: $PATRONI_ETCD_HOSTS
bootstrap:
  dcs:
    ttl: 30
    loop_wait: 10
    retry_timeout: 10
    maximum_lag_on_failover: 1048576
    synchronous_mode: true
    synchronous_mode_strict: true
    synchronous_node_count: 1
    postgresql:
      use_pg_rewind: true
      use_slots: true
      parameters:
        wal_level: replica
        hot_standby: "on"
        wal_log_hints: "on"
        max_connections: ${POSTGRES_MAX_CONNECTIONS:-100}
        max_wal_senders: 10
        max_replication_slots: 10
        max_slot_wal_keep_size: ${MAX_SLOT_WAL_KEEP_SIZE:-20GB}
        archive_mode: "on"
        archive_timeout: 600
        archive_command: pgbackrest --stanza=calc archive-push %p
        password_encryption: scram-sha-256
      recovery_conf:
        restore_command: pgbackrest --stanza=calc archive-get %f "%p"
  initdb:
    - encoding: UTF8
    - data-checksums
  post_bootstrap: $lib/patroni-post-bootstrap.sh
postgresql:
  listen: 0.0.0.0:5432
  connect_address: $PATRONI_NAME:5432
  data_dir: /var/lib/postgresql/18/docker
  bin_dir: /usr/lib/postgresql/18/bin
  pgpass: /tmp/pgpass
  authentication:
    superuser:
      username: postgres
      password: "$POSTGRES_PASSWORD"
    replication:
      username: replicator
      password: "$REPLICATION_PASSWORD"
    rewind:
      username: postgres
      password: "$POSTGRES_PASSWORD"
  pg_hba:
    - local all all trust
    - host replication replicator all scram-sha-256
    - host all all all scram-sha-256
tags:
  nofailover: ${PATRONI_NOFAILOVER:-false}
  nosync: ${PATRONI_NOSYNC:-false}
  noloadbalance: false
  clonefrom: false
YAML
}
if [[ ${1:-} == --print ]]; then yaml; exit 0; fi
umask 077
yaml > /tmp/patroni.yml
exec patroni /tmp/patroni.yml
