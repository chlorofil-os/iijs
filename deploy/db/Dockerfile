# OPS-11 database images (doc 20 §5, §10), one major version everywhere: PostgreSQL 18.
#   db        PostgreSQL + pgBackRest; profile S's database, the primary and the standby of profile M
#   pgbouncer PgBouncer 1.26 in transaction mode (profiles M and L)
#   patroni   PostgreSQL + pgBackRest + Patroni, one per node of profile L
# PostgreSQL's own apt repository (configured in the base image) provides pgBackRest, PgBouncer and Patroni.
FROM postgres:18-trixie AS db
RUN apt-get update && apt-get install -y --no-install-recommends pgbackrest && rm -rf /var/lib/apt/lists/* \
  && install -d -o postgres -g postgres /var/log/pgbackrest /var/spool/pgbackrest
COPY pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
COPY lib.sh db-start.sh /usr/local/lib/calc-db/
COPY initdb-replication.sh /docker-entrypoint-initdb.d/10-replication.sh
ENTRYPOINT ["/usr/local/lib/calc-db/db-start.sh"]
CMD []

FROM postgres:18-trixie AS pgbouncer
RUN apt-get update && apt-get install -y --no-install-recommends 'pgbouncer=1.26.*' && rm -rf /var/lib/apt/lists/* \
  && install -d -o postgres -g postgres /etc/pgbouncer /var/run/pgbouncer
COPY pgbouncer-start.sh /usr/local/lib/calc-db/
USER postgres
HEALTHCHECK --interval=5s --timeout=3s --retries=5 CMD ["pg_isready", "-h", "127.0.0.1", "-p", "6432"]
ENTRYPOINT ["/usr/local/lib/calc-db/pgbouncer-start.sh"]

FROM db AS patroni
RUN apt-get update && apt-get install -y --no-install-recommends patroni && rm -rf /var/lib/apt/lists/*
COPY patroni-start.sh patroni-post-bootstrap.sh /usr/local/lib/calc-db/
USER postgres
HEALTHCHECK --interval=5s --timeout=3s --retries=5 CMD ["sh", "-c", "pg_isready -h 127.0.0.1 -p 5432"]
ENTRYPOINT ["/usr/local/lib/calc-db/patroni-start.sh"]
