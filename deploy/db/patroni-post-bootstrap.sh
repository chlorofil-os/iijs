#!/usr/bin/env bash
# Patroni post_bootstrap (profile L): the application database, once, on the first leader. Roles come from the migrations.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -d postgres -XAtc "select 1 from pg_database where datname = 'calc'" | grep -q 1 || createdb calc
