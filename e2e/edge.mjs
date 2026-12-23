// OPS-08 edge (doc 20 §7): the headers and cache rules a deployed edge must answer with. Read-only,
// without a session, so it runs against any installation after a release:
//   EDGE_ORIGIN=https://calc.example.in node e2e/edge.mjs
// EDGE_CONNECT=127.0.0.1:443 reaches the edge at another address than the name (as smoke.sh does);
// EDGE_PRIVATE_CA=1 accepts the private certificate of SITE_TLS=internal.
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const origin = new URL(process.env.EDGE_ORIGIN ?? "");
assert.equal(origin.protocol, "https:", "EDGE_ORIGIN must be the public https origin");
const [connectHost, connectPort] = (process.env.EDGE_CONNECT ?? "").split(":");
const insecure = process.env.EDGE_PRIVATE_CA === "1";
const YEAR = 31536000;

/** One request to the edge; resolves with the status, headers (lists kept) and the body text. */
function call(path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = https.request({
      host: connectHost || origin.hostname,
      port: Number(connectPort || origin.port || 443),
      servername: origin.hostname,
      rejectUnauthorized: !insecure,
      method,
      path,
      headers: { host: origin.host, ...headers },
      agent: false,
    }, (res) => {
      answered = true;
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        raw: res.rawHeaders,
        tls: res.socket.getProtocol?.() ?? null,
        text: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    // A capped body may be refused before it is sent in full; only the answer counts then.
    req.on("error", (err) => { if (!answered) reject(err); });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** The values of one response header, every occurrence (a header sent twice is a defect). */
function values(response, name) {
  const found = [];
  for (let i = 0; i < response.raw.length; i += 2) {
    if (response.raw[i].toLowerCase() === name) found.push(response.raw[i + 1]);
  }
  return found;
}

/** Headers every answer of the edge carries: TLS 1.2 or later, one HSTS of a year, no Server banner. */
function assertEdgeHeaders(response, label) {
  assert.ok(["TLSv1.2", "TLSv1.3"].includes(response.tls), `${label}: TLS ${response.tls}`);
  const hsts = values(response, "strict-transport-security");
  assert.equal(hsts.length, 1, `${label}: one Strict-Transport-Security, got ${JSON.stringify(hsts)}`);
  const maxAge = Number(/max-age=(\d+)/.exec(hsts[0])?.[1]);
  assert.ok(maxAge >= YEAR, `${label}: HSTS max-age ${maxAge}`);
  assert.equal(values(response, "server").length, 0, `${label}: Server header`);
}

/** Never stored by the edge, and not stored by the browser without asking the origin. */
function assertNeverCached(response, label) {
  assertEdgeHeaders(response, label);
  assert.deepEqual(values(response, "cdn-cache-control"), ["no-store"], `${label}: CDN-Cache-Control`);
  const cacheControl = values(response, "cache-control").join(", ");
  assert.doesNotMatch(cacheControl, /\b(public|immutable)\b|max-age=[1-9]/, `${label}: Cache-Control ${cacheControl}`);
}

// The app shell and every page path: index.html, never cached by the edge.
const index = await call("/");
assert.equal(index.status, 200);
assert.match(index.text, /id="root"/);
assertNeverCached(index, "/");
for (const page of ["/sign-in", "/quotes/verify"]) {
  const response = await call(page);
  assert.equal(response.status, 200, page);
  assertNeverCached(response, page);
}

// The service worker, the manifest and the runtime settings: never cached by the edge.
for (const path of ["/sw.js", "/manifest.webmanifest", "/api/v1/app-config"]) {
  const response = await call(path);
  assert.equal(response.status, 200, path);
  assertNeverCached(response, path);
}

// API answers are never stored at the edge, refusals included.
for (const path of ["/api/v1/quotes", "/api/chlorofil/workspaces"]) {
  const response = await call(path);
  assert.equal(response.status, 401, path);
  assertNeverCached(response, path);
}

// Fingerprinted assets: a year, immutable, for the browser and the edge; ETag revalidation passes through.
const assets = [...index.text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
assert.ok(assets.length > 0, "index.html names no /assets/ file");
for (const path of assets) {
  const response = await call(path);
  assert.equal(response.status, 200, path);
  assertEdgeHeaders(response, path);
  for (const name of ["cache-control", "cdn-cache-control"]) {
    const value = values(response, name).join(", ");
    assert.match(value, new RegExp(`max-age=${YEAR}\\b`), `${path}: ${name} ${value}`);
    assert.match(value, /\bimmutable\b/, `${path}: ${name} ${value}`);
  }
  const tag = response.headers.etag;
  assert.ok(tag, `${path}: no ETag`);
  const revalidated = await call(path, { headers: { "if-none-match": tag } });
  assert.equal(revalidated.status, 304, `${path}: If-None-Match`);
}

// A missing asset (what a node that is not updated yet answers during a rolling update) is never stored:
// only a 200 under /assets/ may be kept for a year.
const missing = await call(`/assets/edge-check-missing-${Date.now()}.js`);
assert.equal(missing.status, 404, "a missing asset");
assertNeverCached(missing, "a missing asset");

// Request size caps: a body above the edge's cap (and every cap of the app) is refused, whichever of the
// two answers first.
const oversize = await call("/api/v1/quotes", {
  method: "POST",
  headers: { "content-type": "application/json", origin: origin.origin },
  body: Buffer.alloc(7 * 1024 * 1024, 0x20),
});
assert.equal(oversize.status, 413, "a 7 MB body");
assertNeverCached(oversize, "a 7 MB body");

// Plain HTTP only redirects to the https origin (when the edge listens on 80 itself, profiles S and M).
if (process.env.EDGE_HTTP_PORT) {
  const redirect = await new Promise((resolve, reject) => {
    http.get({ host: connectHost || origin.hostname, port: Number(process.env.EDGE_HTTP_PORT), path: "/sign-in",
      headers: { host: origin.hostname }, agent: false }, (res) => { res.resume(); resolve(res); }).on("error", reject);
  });
  assert.ok([301, 308].includes(redirect.statusCode), `http: ${redirect.statusCode}`);
  assert.match(redirect.headers.location ?? "", new RegExp(`^https://${origin.hostname.replaceAll(".", "\\.")}(:\\d+)?/sign-in$`));
}

// Per-address connection cap (S and M, EDGE_CONN_LIMIT of the edge): past the cap a new connection from
// the same address is refused. Opt-in, from a machine other than the edge host.
if (process.env.EDGE_CONN_LIMIT) {
  const limit = Number(process.env.EDGE_CONN_LIMIT);
  assert.ok(Number.isInteger(limit) && limit > 0, "EDGE_CONN_LIMIT must be a positive whole number");
  const open = (attempt) => new Promise((resolve) => {
    const socket = net.connect({ host: connectHost || origin.hostname, port: Number(connectPort || origin.port || 443) });
    socket.setTimeout(10000);
    socket.once("connect", () => {
      // A connection the edge resets right after the handshake counts as refused.
      setTimeout(() => resolve({ socket, ok: !socket.destroyed && socket.readyState === "open" }), 500);
    });
    socket.once("error", () => resolve({ socket, ok: false }));
    socket.once("timeout", () => { socket.destroy(); resolve({ socket, ok: false, attempt }); });
  });
  const held = [];
  for (let i = 0; i < limit; i += 1) held.push(open(i));
  const first = await Promise.all(held);
  const extra = await Promise.all(Array.from({ length: 4 }, (_, i) => open(limit + i)));
  for (const { socket } of [...first, ...extra]) socket.destroy();
  assert.ok(first.filter((c) => c.ok).length >= limit - 2, `${limit} connections: only ${first.filter((c) => c.ok).length} opened`);
  assert.equal(extra.filter((c) => c.ok).length, 0, "connections past EDGE_CONN_LIMIT were accepted");
}

console.log(`edge: ok (${assets.length} assets)`);
