# OPS-12 signed images (doc 20 §9, OQ-93), sourced by publish.sh, deploy.sh and rollback.sh.
# The app images live in $REGISTRY (<host>[:port]/<owner>, any OCI registry; the operator's `docker login` holds the
# credentials) as $REGISTRY/<name>:<full commit SHA>. publish.sh pushes them and signs each pushed digest with cosign
# and a key pair; deploy.sh and rollback.sh verify the signature and the CycloneDX SBOM attestation against
# COSIGN_PUBLIC_KEY, then pull by that digest, never by a tag. The public transparency log is never written or read:
# a private release stays private. cosign is deploy/cosign.sh (a pinned release) unless COSIGN names another command.
# deploy/release.test.mjs runs these functions with a stub cosign and docker.

APP_IMAGES="calc-v2-api calc-v2-api-render"
DEPLOY_DIR=${DEPLOY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}

cosign_run() { "${COSIGN:-$DEPLOY_DIR/cosign.sh}" "$@"; }

# need_registry: REGISTRY is a registry and a namespace in it, without a scheme, tag or digest.
need_registry() {
  [[ ${REGISTRY:-} =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?(/[a-z0-9]+([._-][a-z0-9]+)*)+$ ]] && return 0
  echo "refused: REGISTRY must be <host>/<owner>, for example registry.example.internal/calc; it is '${REGISTRY:-}'" >&2
  return 1
}

# need_public_key: COSIGN_PUBLIC_KEY is a readable key file or a KMS reference (<scheme>://…).
need_public_key() {
  [[ ${COSIGN_PUBLIC_KEY:-} == *://* || ( -n ${COSIGN_PUBLIC_KEY:-} && -r ${COSIGN_PUBLIC_KEY:-} ) ]] && return 0
  echo "refused: COSIGN_PUBLIC_KEY must name the release public key (cosign.pub) or a KMS key; it is '${COSIGN_PUBLIC_KEY:-}'" >&2
  return 1
}

# signed_digest: the one image digest named by the signatures in `cosign verify` output (stdin); fails on none or two.
signed_digest() {
  local found
  found=$(grep -o '"docker-manifest-digest": *"sha256:[0-9a-f]*"' | grep -o 'sha256:[0-9a-f]*' | sort -u)
  [[ $found =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  printf '%s\n' "$found"
}

# verify_image <repo> <commit|digest>: cosign checks the signature of <repo>:<commit> (or <repo>@<digest>) and the
# CycloneDX attestation of the signed digest with COSIGN_PUBLIC_KEY; prints the digest. Given a digest, a signature for
# another one is refused.
verify_image() {
  local ref out digest
  if [[ $2 == sha256:* ]]; then ref="$1@$2"; else ref="$1:$2"; fi
  out=$(cosign_run verify --key "$COSIGN_PUBLIC_KEY" --insecure-ignore-tlog=true "$ref") \
    || { echo "refused: $ref has no valid signature for the release key" >&2; return 1; }
  digest=$(signed_digest <<<"$out") || { echo "refused: the signatures of $ref name no single image digest" >&2; return 1; }
  [[ $2 != sha256:* || $2 == "$digest" ]] || { echo "refused: $ref is signed as $digest" >&2; return 1; }
  cosign_run verify-attestation --key "$COSIGN_PUBLIC_KEY" --insecure-ignore-tlog=true --type cyclonedx "$1@$digest" >/dev/null \
    || { echo "refused: $1@$digest has no valid CycloneDX SBOM attestation for the release key" >&2; return 1; }
  printf '%s\n' "$digest"
}

# is_local <name> <commit> <digest>: the image compose starts as <name>:<commit> is $REGISTRY/<name>@<digest>.
is_local() {
  local want have
  want=$(docker image inspect --format '{{.Id}}' "$REGISTRY/$1@$3" 2>/dev/null) || return 1
  have=$(docker image inspect --format '{{.Id}}' "$1:$2" 2>/dev/null) || return 1
  [[ -n $want && $want == "$have" ]]
}

# pull_verified <name> <commit> [digest]: verifies, pulls $REGISTRY/<name>@<digest> and names it <name>:<commit>, the
# name compose.yml starts; prints the digest. Without a digest, the one the commit's tag is signed for.
pull_verified() {
  local repo="$REGISTRY/$1" digest
  digest=$(verify_image "$repo" "${3:-$2}") || return 1
  docker pull -q "$repo@$digest" >/dev/null || { echo "refused: $repo@$digest could not be pulled" >&2; return 1; }
  docker tag "$repo@$digest" "$1:$2" && is_local "$1" "$2" "$digest" \
    || { echo "refused: $1:${2:0:12} is not the image verified as $digest" >&2; return 1; }
  printf '%s\n' "$digest"
}

# pull_release <commit> [<api digest> <api-render digest>]: pull_verified for both app images; prints both digests.
pull_release() {
  local commit=$1 name digest digests=()
  shift
  for name in $APP_IMAGES; do
    digest=$(pull_verified "$name" "$commit" "${1:-}") || return 1
    digests+=("$digest")
    [[ $# -eq 0 ]] || shift
  done
  printf '%s\n' "${digests[*]}"
}

# release_is_local <commit> <api digest> <api-render digest>: both images of the commit are still the verified ones.
release_is_local() {
  is_local calc-v2-api "$1" "$2" && is_local calc-v2-api-render "$1" "$3"
}

# pushed_digest <repo> <tag>: the registry digest of the local image <repo>:<tag> after `docker push`.
pushed_digest() {
  local found
  found=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$1:$2" | sed -n "s#^$1@\(sha256:[0-9a-f]*\)\$#\1#p" | sort -u)
  [[ $found =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "publish: no single registry digest for $1:$2" >&2; return 1; }
  printf '%s\n' "$found"
}
