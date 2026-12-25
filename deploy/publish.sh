#!/usr/bin/env bash
# Publishes the images of a commit: publish.sh [commit]  (OPS-12, doc 20 §9, OQ-93). Run where the private release key
# is, never on the deploy host, after `docker login` to the registry.
# Builds `api` and `api-render` from the commit, pushes them as $REGISTRY/<name>:<full commit SHA>, signs each pushed
# digest with cosign and COSIGN_KEY (a key file or KMS reference; its password in COSIGN_PASSWORD) and attaches the
# image's CycloneDX SBOM (deploy/sbom.mjs, /app/sbom.cdx.json) as an attestation. Nothing goes to the public
# transparency log (--tlog-upload=false). A commit is published once: a tag that is already in the registry is refused.
set -euo pipefail
cd "$(dirname "$0")"
. lib/images.sh
root=$(git rev-parse --show-toplevel)
if [[ -z ${1:-} && -n $(git -C "$root" status --porcelain --untracked-files=no) ]]; then
  echo "refused: uncommitted changes; a release is a commit" >&2; exit 1
fi
commit=$(git -C "$root" rev-parse --verify "${1:-HEAD}^{commit}")
need_registry
[[ -n ${COSIGN_KEY:-} ]] || { echo "refused: COSIGN_KEY must name the private release key (cosign.key) or a KMS key" >&2; exit 1; }
[[ -n ${COSIGN_PASSWORD+set} ]] || { echo "refused: COSIGN_PASSWORD is not set (set it empty for a key without a password)" >&2; exit 1; }
export COSIGN_PASSWORD

for name in $APP_IMAGES; do
  if docker manifest inspect "$REGISTRY/$name:$commit" >/dev/null 2>&1; then
    echo "refused: $REGISTRY/$name:${commit:0:12} is already published; a commit's tag is never replaced" >&2; exit 1
  fi
done

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
for name in $APP_IMAGES; do
  repo="$REGISTRY/$name"; target=${name#calc-v2-}
  git -C "$root" archive "$commit" | docker build -q --target "$target" --build-arg "REVISION=$commit" -t "$repo:$commit" - >/dev/null
  docker push -q "$repo:$commit" >/dev/null
  digest=$(pushed_digest "$repo" "$commit")
  docker run --rm --entrypoint cat "$repo:$commit" /app/sbom.cdx.json > "$work/$name.cdx.json"
  cosign_run sign --yes --key "$COSIGN_KEY" --tlog-upload=false "$repo@$digest"
  cosign_run attest --yes --key "$COSIGN_KEY" --tlog-upload=false --type cyclonedx --predicate "$work/$name.cdx.json" "$repo@$digest"
  echo "published $repo@$digest (${commit:0:12})"
done
