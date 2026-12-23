#!/usr/bin/env bash
# Builds HEAD and releases it on this host: deploy.sh <env-dir> [commit]
# Order: images, migrate, start, health, smoke. A failed migration stops before anything is replaced; a
# release that does not get healthy is replaced by the one before it. Migrations are forward-only.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); export ENV_DIR
cd "$(dirname "$0")"
root=$(git rev-parse --show-toplevel)
if [[ -z ${2:-} && -n $(git -C "$root" status --porcelain --untracked-files=no) ]]; then
  echo "refused: uncommitted changes; a release is a commit" >&2; exit 1
fi
IMAGE_TAG=$(git -C "$root" rev-parse --verify "${2:-HEAD}^{commit}"); export IMAGE_TAG
set -a; . "$ENV_DIR/stack.env"; set +a
mkdir -p "$BACKUP_DIR/postgres" "$BACKUP_DIR/objects"
compose() { docker compose -f compose.yml "$@"; }
current="$ENV_DIR/release"; before=$(cat "$current" 2>/dev/null || true)

image() { docker image inspect "$1:$IMAGE_TAG" >/dev/null 2>&1 || git -C "$root" archive "$IMAGE_TAG" | docker build -q --target "$2" -t "$1:$IMAGE_TAG" - ; }
image calc-v2-api api; image calc-v2-api-render api-render
compose build -q db edge
if [[ ! -e $ENV_DIR/.backup-owner ]]; then
  docker run --rm -v "$BACKUP_DIR/postgres:/b" --entrypoint chown calc-v2-db:16 postgres:postgres /b && touch "$ENV_DIR/.backup-owner"
fi

compose up -d --wait db
compose exec -T -u postgres db pgbackrest --stanza=calc stanza-create
compose run --rm -T migrate
# The first migration gives the installation its identity; the app refuses to start against another one.
[[ -s $ENV_DIR/placement.env ]] || compose exec -T -u postgres db psql -d calc -XAt -c \
  "select format(E'TENANT_ID=%s\\nPLACEMENT_EPOCH=%s', tenant_id, epoch) from iam.business_placement" > "$ENV_DIR/placement.env"
# The scanner loads its signatures for minutes on a first start; uploads wait in the queue until it answers.
compose up -d clamd
if compose up -d --wait --wait-timeout 90 web worker edge && ./smoke.sh "$ENV_DIR"; then
  echo "$IMAGE_TAG" > "$current"; echo "released ${IMAGE_TAG:0:12}"; exit 0
fi
compose logs --tail 20 web worker >&2 || true
if [[ -n $before && $before != "$IMAGE_TAG" ]]; then
  echo "not healthy: going back to ${before:0:12}" >&2
  IMAGE_TAG=$before compose up -d --wait --wait-timeout 90 web worker
fi
echo "FAILED: ${IMAGE_TAG:0:12} was not released" >&2; exit 1
