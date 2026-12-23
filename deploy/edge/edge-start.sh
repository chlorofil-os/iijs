#!/bin/sh
# OPS-08 edge entrypoint (doc 20 §7, "per-IP connection limits"): before Caddy starts, caps the open TCP
# connections of each client address to the edge's ports 80 and 443 at EDGE_CONN_LIMIT, with nftables in
# the edge container's own network namespace (Docker keeps the client's address on published ports).
# Caddy counts requests, not connections, so a client holding many slow requests or streams would pass
# its rate limit; past the cap a new connection is reset. 0 or unset: no cap (profile L, where the
# origin edge sees only the load balancer's addresses and the load balancer caps clients).
# Needs NET_ADMIN on the container; without it, or without nftables in the host kernel, the edge refuses
# to start rather than run without the cap.
# (confirm: nftables in the edge's namespace as the carrier, and 128 connections per address for S and M)
set -eu
limit="${EDGE_CONN_LIMIT:-0}"
case $limit in
  '' | *[!0-9]*) echo "edge: EDGE_CONN_LIMIT must be a whole number, got '$limit'" >&2; exit 1 ;;
esac
if [ "$limit" -gt 0 ]; then
  nft -f - <<NFT || { echo "edge: cannot set the connection cap (NET_ADMIN, nftables); set EDGE_CONN_LIMIT=0 to run without it" >&2; exit 1; }
table inet calc_edge
delete table inet calc_edge
table inet calc_edge {
	set clients_v4 { type ipv4_addr; flags dynamic; size 65536; }
	set clients_v6 { type ipv6_addr; flags dynamic; size 65536; }
	chain input {
		type filter hook input priority filter; policy accept;
		tcp dport { 80, 443 } ct state new add @clients_v4 { ip saddr ct count over $limit } reject with tcp reset
		tcp dport { 80, 443 } ct state new add @clients_v6 { ip6 saddr ct count over $limit } reject with tcp reset
	}
}
NFT
  echo "edge: at most $limit connections per client address"
fi
exec "$@"
