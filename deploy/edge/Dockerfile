# OPS-08 edge (doc 20 §7): Caddy with the request-rate module, and the edge configuration of every
# profile. The profile is the config file the container runs: s.Caddyfile by default; m.Caddyfile or
# l.Caddyfile are chosen by the command of the host that runs it (see README.md).
# (confirm: Caddy and caddy-ratelimit as the edge; the specs name Caddy for S only, and no version pin)
FROM caddy:2-builder-alpine AS build
RUN xcaddy build --with github.com/mholt/caddy-ratelimit

FROM caddy:2-alpine
RUN apk add --no-cache nftables
COPY --from=build /usr/bin/caddy /usr/bin/caddy
COPY rules.caddy s.Caddyfile m.Caddyfile l.Caddyfile /etc/caddy/
COPY --chmod=755 edge-start.sh /usr/local/bin/edge-start.sh
# The per-address connection cap (EDGE_CONN_LIMIT, needs NET_ADMIN), then the command.
ENTRYPOINT ["/usr/local/bin/edge-start.sh"]
CMD ["caddy", "run", "--config", "/etc/caddy/s.Caddyfile", "--adapter", "caddyfile"]
