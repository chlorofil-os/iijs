FROM postgres:16
RUN apt-get update && apt-get install -y --no-install-recommends pgbackrest && rm -rf /var/lib/apt/lists/* \
  && install -d -o postgres -g postgres /var/log/pgbackrest /var/spool/pgbackrest
COPY pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
# Every WAL segment is archived as it fills and at least every 10 minutes (NFR-3: at most 15 minutes lost).
CMD ["postgres", "-c", "archive_mode=on", "-c", "archive_command=pgbackrest --stanza=calc archive-push %p", \
     "-c", "archive_timeout=600", "-c", "wal_level=replica", "-c", "password_encryption=scram-sha-256"]
