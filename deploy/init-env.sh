#!/usr/bin/env bash
# Writes the settings and secrets of one installation: init-env.sh <env-dir> <https://host> [acme e-mail | internal]
# Refuses to touch a folder that already has any of them: a lost key cannot be replaced.
set -euo pipefail
dir=${1:?env dir} origin=${2:?public origin} tls=${3:-internal}
[[ $origin =~ ^https://[a-z0-9.-]+(:[0-9]+)?$ ]] || { echo "the origin must be https://host" >&2; exit 2; }
mkdir -p "$dir"; chmod 700 "$dir"; dir=$(cd "$dir" && pwd)
for f in app db migrate edge stack; do [[ ! -e $dir/$f.env ]] || { echo "refused: $dir/$f.env exists" >&2; exit 1; }; done
[[ ! -e $dir/kek.json ]] || { echo "refused: $dir/kek.json exists" >&2; exit 1; }
umask 077
secret() { openssl rand -hex 24; }
super=$(secret) app=$(secret) readonly_=$(secret) subnet=${SUBNET:-172.31.250}
cat > "$dir/stack.env" <<EOF
STACK_NAME=${STACK_NAME:-calc-v2}
SUBNET=$subnet
HTTP_PORT=${HTTP_PORT:-80}
HTTPS_PORT=${HTTPS_PORT:-443}
BACKUP_DIR=${BACKUP_DIR:-$dir/backup}
EOF
cat > "$dir/db.env" <<EOF
POSTGRES_PASSWORD=$super
POSTGRES_DB=calc
PGBACKREST_REPO1_CIPHER_PASS=$(secret)
EOF
cat > "$dir/migrate.env" <<EOF
MIGRATE_DATABASE_URL=postgresql://postgres:$super@db:5432/calc
CALC_APP_PASSWORD=$app
CALC_READONLY_PASSWORD=$readonly_
EOF
cat > "$dir/edge.env" <<EOF
SITE_ADDRESS=$(sed -E 's#^https://##; s#:[0-9]+$##' <<<"$origin")
SITE_TLS=$tls
EOF
cat > "$dir/app.env" <<EOF
PUBLIC_ORIGIN=$origin
TRUSTED_PROXIES=$subnet.10
DATABASE_URL=postgresql://calc_app:$app@db:5432/calc
DATABASE_READONLY_URL=postgresql://calc_readonly:$readonly_@db:5432/calc
DATABASE_POOL_MAX=10
CRYPTO_PEPPER=$(secret)
KEY_DRIVER=file
KEY_REF=/run/keys/kek.json
KEY_ACTIVE_VERSION=1
STORAGE_DRIVER=fs
STORAGE_FS_ROOT=/data/storage
CLAMD_ADDRESS=clamd:3310
OTP_DRIVER=console
EMAIL_DRIVER=console
LLM_DRIVER=off
PDFPREP_ADDRESS=pdfprep:8080
EOF
printf '{"1":"%s"}\n' "$(openssl rand -base64 32)" > "$dir/kek.json"
openssl rand -hex 32 > "$dir/objects.pass"
# The app reads the key as uid 1000; the folder itself stays closed to everyone else.
chmod 400 "$dir/kek.json"; [[ $(id -u) != 0 ]] || chown 1000:1000 "$dir/kek.json"
echo "wrote $dir. Copy kek.json, db.env and objects.pass to a safe place apart from the backups."
echo "OTP_DRIVER and EMAIL_DRIVER are 'console': nobody can sign in until a real provider is set in app.env."
