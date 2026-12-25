#!/usr/bin/env bash
# Releases a published commit on this host: deploy.sh <env-dir> [commit]
# Order (doc 20 §9): the commit's two app images, pulled by digest once cosign has verified their signature and SBOM
# attestation (publish.sh pushed and signed them where the private key is; lib/images.sh), migrate (expand), worker,
# web, smoke. An image that fails verification stops the release before anything runs. A failed migration stops
# before anything is replaced; a release that does not get healthy is replaced by the one before it. Migrations are
# forward-only, so going back to an earlier release is rollback.sh, which runs none.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); export ENV_DIR
cd "$(dirname "$0")"
. lib/releases.sh
. lib/images.sh
. db/lib.sh
root=$(git rev-parse --show-toplevel)
if [[ -z ${2:-} && -n $(git -C "$root" status --porcelain --untracked-files=no) ]]; then
  echo "refused: uncommitted changes; a release is a commit" >&2; exit 1
fi
IMAGE_TAG=$(git -C "$root" rev-parse --verify "${2:-HEAD}^{commit}"); export IMAGE_TAG
set -a; . "$ENV_DIR/stack.env"; [[ ! -e $ENV_DIR/db-topology.env ]] || . "$ENV_DIR/db-topology.env"; set +a
need_registry; need_public_key
digests=$(pull_release "$IMAGE_TAG") || { echo "FAILED: ${IMAGE_TAG:0:12} has no verified image; nothing was changed" >&2; exit 1; }
# The database of the profile (doc 20 §5): compose.yml with its overlay, and the connections budget before any start.
profile=${DB_PROFILE:-s}
mapfile -t cfiles < <(compose_files . "$profile")
check_budget . "$ENV_DIR" "$profile" >/dev/null || { echo "FAILED: the connections budget is broken (deploy/db/budget.sh); nothing was changed" >&2; exit 1; }
mkdir -p "$BACKUP_DIR/postgres" "$BACKUP_DIR/objects"
compose() { docker compose "${cfiles[@]}" "$@"; }
current="$ENV_DIR/release"; before=$(cat "$current" 2>/dev/null || true)
# An installation from before the release history: the running commit is its first entry.
[[ -s $ENV_DIR/releases || -z $before ]] || printf '%s %s %s\n' "$before" "-" "deploy" > "$ENV_DIR/releases"

# The SBOM of the release (doc 20 §9 supply chain), in the verified image and its attestation: kept beside the settings.
mkdir -p "$ENV_DIR/sbom"
docker run --rm --entrypoint cat "calc-v2-api:$IMAGE_TAG" /app/sbom.cdx.json > "$ENV_DIR/sbom/$IMAGE_TAG.cdx.json" \
  || { rm -f "$ENV_DIR/sbom/$IMAGE_TAG.cdx.json"; echo "warning: the image of ${IMAGE_TAG:0:12} holds no SBOM" >&2; }
# The images of the host's own services, built from deploy/ and not signed like the app images *(confirm)*, OQ-95:
# db (and the M and L database services), edge and pdfprep.
compose build -q
if [[ ! -e $ENV_DIR/.backup-owner ]]; then
  docker run --rm -v "$BACKUP_DIR/postgres:/b" --entrypoint chown calc-v2-db:18 postgres:postgres /b && touch "$ENV_DIR/.backup-owner"
fi

compose up -d --wait $(db_services "$ENV_DIR" "$profile")
primary=$(primary_service "$ENV_DIR" "$profile")
compose exec -T -u postgres "$primary" pgbackrest --stanza=calc stanza-create
compose run --rm -T migrate
# The first migration gives the installation its identity; the app refuses to start against another one.
[[ -s $ENV_DIR/placement.env ]] || compose exec -T -u postgres "$primary" psql -d calc -XAt -c \
  "select format(E'TENANT_ID=%s\\nPLACEMENT_EPOCH=%s', tenant_id, epoch) from iam.business_placement" > "$ENV_DIR/placement.env"
# The scanner loads its signatures for minutes on a first start; uploads wait in the queue until it answers.
# pdfprep (POL-04) runs always, like clamd, and idles until AI-1 is switched on in the app *(confirm)*, OQ-95.
compose up -d clamd pdfprep
if compose up -d --wait --wait-timeout 90 worker && compose up -d --wait --wait-timeout 90 web edge && ./smoke.sh "$ENV_DIR"; then
  record_release "$ENV_DIR" "$IMAGE_TAG" deploy $digests; echo "released ${IMAGE_TAG:0:12}"; exit 0
fi
compose logs --tail 20 web worker >&2 || true
if [[ -n $before && $before != "$IMAGE_TAG" ]]; then
  # The release before was verified when it was released; it goes back only while its images are still those digests.
  # One from before signed images has none recorded and is the one that ran a moment ago *(confirm)*.
  if previous=$(release_digests "$ENV_DIR" "$before") && ! release_is_local "$before" $previous; then
    echo "not healthy, and ${before:0:12} is no longer the verified image here: run rollback.sh" >&2
  else
    echo "not healthy: going back to ${before:0:12}" >&2
    IMAGE_TAG=$before compose up -d --wait --wait-timeout 90 worker web
  fi
fi
echo "FAILED: ${IMAGE_TAG:0:12} was not released" >&2; exit 1
