# Edge (OPS-08, doc 20 §7)

The edge is the only public part of an installation. One image, `calc-v2-edge` (Caddy with the request-rate module, built from this folder), carries the configuration of every profile. `rules.caddy` holds what is the same everywhere; a profile file only says where TLS ends and whose client address is believed.

| Profile | File | TLS | In front of it | Client address |
| --- | --- | --- | --- | --- |
| S | `s.Caddyfile` (the default command) | here, automatic certificates (`SITE_TLS`) | nothing | the connection's own address |
| M | `m.Caddyfile` | here, automatic certificates (`SITE_TLS`) | nothing | the connection's own address |
| L | `l.Caddyfile` | at the managed load balancer | load balancer with WAF, CDN for static assets | `X-Forwarded-For`, believed only from `LB_ADDRESSES` |

## What every profile does (`rules.caddy`)

- **TLS** 1.2 or 1.3 (S, M here; L at the load balancer), `Strict-Transport-Security: max-age=31536000` on every answer, sent once, no `Server` banner. Plain HTTP only redirects (S, M).
- **Cache rules.** `/assets/*` (fingerprinted by the build) carries `CDN-Cache-Control: public, max-age=31536000, immutable` when the app answers it with `200` (or `304` on revalidation); any other answer under `/assets/` (the `404` of a node that does not have a new file yet during a rolling update, a `5xx`) carries `no-store`, so the CDN never keeps a broken asset. Every other path carries `CDN-Cache-Control: no-store`, so `index.html` and the page paths, `manifest.webmanifest`, `sw.js`, `config.json`, `/api/v1` (with `app-config` and the tariff bundle, which the browser revalidates by ETag at the origin) and `/api/chlorofil` are never stored at the edge. The browser follows the `Cache-Control` of the app. The edge itself stores nothing; the header is what the CDN of profile L must honour.
- **Limits.** Bodies above `EDGE_MAX_BODY` (default 6MB) are refused; each client address may send `EDGE_RATE_EVENTS` requests a minute (default 1200) before `429`, and hold at most `EDGE_CONN_LIMIT` open connections to ports 80 and 443 (S and M, default 128 in `compose.yml`), past which a new connection is reset. The connection cap is set by the image's entrypoint (`edge-start.sh`) with nftables in the edge container's network namespace, so the container needs `NET_ADMIN`; without it the edge refuses to start (`EDGE_CONN_LIMIT=0` turns the cap off). In L the cap is the load balancer's, since the origin edge sees only its addresses. Over HTTP/2 one connection carries many requests, so the cap bounds connections, not streams; `SSE_MAX_STREAMS` in each web process stays the bound on open streams. Answers the edge makes itself (`413`, `429`, `502`) carry HSTS and `CDN-Cache-Control: no-store` too. The precise caps stay in the app: JSON 256 KB, uploads 5 MB (doc 06 §11), sign-in and OTP limits in `iam.throttles`.
- **Trusted proxies.** The edge sends the app exactly one `X-Forwarded-For` value, the client as the edge determined it. The app believes it only from the edge's addresses: `TRUSTED_PROXIES` in `app.env` lists the edge (S: its fixed address on the app network, written by `init-env.sh`; M, L: the edge hosts).
- **Streams.** The contract's SSE paths (`/api/chlorofil/workspaces/{ws}/sync/stream`, `…/assistant/turns`, `/api/chlorofil/me/stream`) are proxied without buffering and with a 75 s upstream read timeout, above the 25 s heartbeat. No sticky sessions: any web process serves any stream.
- **Upstreams** are checked on `/readyz` every 5 seconds; a request waits up to 20 seconds for a healthy one (a release restarts the web process).

## Running a profile

S runs from `deploy/compose.yml` with the settings in `edge.env` (`SITE_ADDRESS`, `SITE_TLS`); nothing else to do.

M and L run the same image on the edge hosts, with the profile file as the command:

```sh
docker run -d --name calc-v2-edge --restart unless-stopped -p 80:80 -p 443:443 -v caddy:/data \
  --cap-add NET_ADMIN -e EDGE_CONN_LIMIT=128 -e SITE_ADDRESS=calc.example.in -e SITE_TLS=ops@example.in -e WEB_UPSTREAMS="10.0.1.11:3000 10.0.1.12:3000" \
  calc-v2-edge:2 caddy run --config /etc/caddy/m.Caddyfile --adapter caddyfile

docker run -d --name calc-v2-edge --restart unless-stopped -p 8080:8080 \
  -e LB_ADDRESSES="10.0.0.0/24" -e WEB_UPSTREAMS="10.0.1.11:3000 10.0.1.12:3000" \
  calc-v2-edge:2 caddy run --config /etc/caddy/l.Caddyfile --adapter caddyfile
```

For L, the load balancer terminates TLS 1.2 or later with automatic renewal, forwards to the origin edges on `EDGE_PORT` (default 8080) with `X-Forwarded-For` appended, and caches nothing; the CDN caches by `CDN-Cache-Control` and nothing else. Its WAF rules are the provider's.

## Checking an edge

After a release, from any machine with Node:

```sh
EDGE_ORIGIN=https://calc.example.in node e2e/edge.mjs
EDGE_ORIGIN=https://calc.example.in EDGE_CONNECT=127.0.0.1:443 EDGE_HTTP_PORT=80 EDGE_PRIVATE_CA=1 node e2e/edge.mjs   # on the host, private certificate
```

It only reads: it checks TLS, HSTS, the cache rules of the pages, service worker, manifest, `app-config`, API answers and assets (with ETag revalidation through the edge), that a missing asset is never stored, the body cap and, with `EDGE_HTTP_PORT`, the redirect from plain HTTP. With `EDGE_CONN_LIMIT` (the edge's value, S and M) it also holds that many connections plus a few and expects the extra ones to be refused; run that one from a machine other than the host, since connections from the host itself may reach the edge from Docker's own address.
