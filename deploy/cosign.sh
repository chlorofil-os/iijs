#!/usr/bin/env bash
# The pinned cosign of the release path (OPS-12, OQ-93): deploy/cosign.sh <cosign arguments>.
# Fetches the release named here from the project's GitHub releases once, checks it against the SHA-256 pinned here,
# keeps it in $COSIGN_HOME (default ~/.cache/calc-v2/cosign) and runs it. No package manager and no npm dependency; a
# cached file is checked again on every run, and a download that does not match is deleted, never run.
# Another version: change COSIGN_VERSION and both sums, from that release's cosign_checksums.txt. Version 2 keeps the
# signatures as `.sig`/`.att` tags, which every OCI registry stores *(confirm)*.
set -euo pipefail
COSIGN_VERSION=2.6.6
case $(uname -s)/$(uname -m) in
  Linux/x86_64 | Linux/amd64) arch=amd64 sum=5fa3aa8eb78b8bdb29f129ee080a7581b411fa2240e270174f8b0ce18ef78905 ;;
  Linux/aarch64 | Linux/arm64) arch=arm64 sum=542d347f063b024a68bdf6f84927f5093b9684c843021a04b0ecdf2fef9e39d7 ;;
  *) echo "cosign.sh: no pinned cosign for $(uname -s)/$(uname -m)" >&2; exit 1 ;;
esac
dir=${COSIGN_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/calc-v2/cosign}/v$COSIGN_VERSION
bin=$dir/cosign-linux-$arch
matches() { [[ -f $1 ]] && printf '%s  %s\n' "$sum" "$1" | sha256sum -c --status -; }

if ! matches "$bin"; then
  mkdir -p "$dir"
  rm -f "$bin"
  tmp=$(mktemp "$dir/.download.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  curl --fail --silent --show-error --location -o "$tmp" \
    "https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/cosign-linux-${arch}"
  matches "$tmp" || { echo "cosign.sh: the download of cosign v$COSIGN_VERSION does not match its pinned SHA-256; it was deleted" >&2; exit 1; }
  chmod 0755 "$tmp"
  mv -f "$tmp" "$bin"
  trap - EXIT
fi
exec "$bin" "$@"
