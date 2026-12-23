#!/usr/bin/env bash
# Integration tests only. Start a fresh loopback PostgreSQL cluster and independent
# development identities. No connection or user from the working database is used.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
pgbin=$(pg_config --bindir)
scratch=$(mktemp -d /tmp/calc-v2-e2e.XXXXXXXX)
pids=()
cleanup() {
  local rc=$?
  trap - EXIT
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  if [[ -f "$scratch/pg/postmaster.pid" ]]; then
    "$pgbin/pg_ctl" -s -D "$scratch/pg" -m fast -w stop
  fi
  rm -rf -- "$scratch"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export NODE_ENV=development
export PGHOST="$scratch" PGPORT=55447 PGUSER=dev PGDATABASE=postgres
unset DATABASE_READONLY_URL TENANT_ID DEV_SIGN_IN_ROLES DEV_SIGN_IN_EMAIL CALC_MIGRATOR_PASSWORD
"$pgbin/initdb" --no-locale -E UTF8 --auth-host=scram-sha-256 --auth-local=trust -U dev -D "$scratch/pg" > /dev/null
"$pgbin/pg_ctl" -s -D "$scratch/pg" -l "$scratch/pg.log" -o "-p $PGPORT -k $scratch -h 127.0.0.1" -w start
"$pgbin/createdb" calc_test
export DATABASE_URL="postgresql://dev@127.0.0.1:$PGPORT/calc_test"
export MIGRATE_DATABASE_URL="$DATABASE_URL?host=$scratch"
export CALC_APP_PASSWORD CALC_READONLY_PASSWORD CRYPTO_PEPPER
CALC_APP_PASSWORD=$(openssl rand -hex 24)
CALC_READONLY_PASSWORD=$(openssl rand -hex 24)
CRYPTO_PEPPER=$(openssl rand -hex 24)
export KEY_DRIVER=file KEY_REF="$scratch/keys.json" STORAGE_DRIVER=fs STORAGE_FS_ROOT="$scratch/storage"
printf '{"1":"%s"}\n' "$(openssl rand -base64 32)" > "$KEY_REF"
mkdir "$STORAGE_FS_ROOT"
npm run migrate > "$scratch/migrate.log"
npm run db:seed -w apps/api > "$scratch/seed.log"
npm run db:check-comments -w apps/api > "$scratch/comments.log"

start_api() {
  local port=$1 name=$2 roles=$3
  local url="http://127.0.0.1:$port"
  DEV_WORKER=0 DEV_SIGN_IN_ROLES="$roles" DEV_SIGN_IN_EMAIL="$name@calc-v2.test" \
    HTTP_HOST=127.0.0.1 HTTP_PORT="$port" PUBLIC_ORIGIN="$url" \
    node apps/api/scripts/dev.mjs > "$scratch/$name.log" 2>&1 &
  local pid=$!
  pids+=("$pid")
  for _ in $(seq 1 100); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if curl -fsS "$url/readyz" >/dev/null 2>&1; then return 0; fi
    sleep 0.2
  done
  echo "Could not start $name development API" >&2
  grep -Ei 'error|failed|refused' "$scratch/$name.log" | tail -4 | cut -c1-180 >&2 || true
  return 1
}

start_api 31401 maker tariff_admin
start_api 31402 checker tariff_admin
start_api 31403 member customer
export CALC_ISOLATED_TEST=1
node e2e/tariff.mjs
node e2e/workspaces.mjs
