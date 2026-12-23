// WEB-11 pwa (specs/19 "## WEB-11" behaviours 3 and 4; NFR-8): the service worker, hand-written.
// Built by vite.config.ts as its own entry to `/sw.js` (scope `/`), production builds only; the dev
// server never registers it. It imports nothing, so the emitted file is a plain script.
//
// What it caches, and nothing else:
// - the app shell: index.html, config.json (no secret, doc 20 §6) and the hashed files under
//   `assets/` that index.html names, fetched at install; later chunks as they are loaded;
// - every other same-origin static GET (public/ files), network first.
// What it never touches: `/api/` (both surfaces of the backend: the domain API and the ChloroFilOS
// contract), the dynamic manifest, other origins and non-GET requests. They go to the network as
// if there were no service worker, so no authenticated response, personal data, signed URL or PDF
// is ever in its cache.
// (confirm: specs/19 behaviour 3 also lists class schemas, the insurer list and the tariff bundle;
// they are `/api/v1` responses and are left to the network here; the tariff bundle is kept by
// WEB-03 in IndexedDB, which is what the offline preview reads (behaviour 4).)

// The DOM lib types `self` as a Window; the few service-worker members used are declared here
// rather than pulling the WebWorker lib into the app's program (the two libs conflict).
interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}
interface ServiceWorkerScopeLike {
  readonly registration: ServiceWorkerRegistration;
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEventLike) => void): void;
}

declare const __BUILD_ID__: string;

const sw = self as unknown as ServiceWorkerScopeLike;

/** Prefix of every cache this app owns; index.ts deletes them on a forced reload. */
const CACHE_PREFIX = "calc-v2-shell-";
const CACHE = `${CACHE_PREFIX}${__BUILD_ID__}`;

/** The app's base path (`/` or a sub-path), from the registration scope. */
const BASE = new URL(sw.registration.scope).pathname;
const INDEX = `${BASE}index.html`;
const CONFIG = `${BASE}config.json`;

/** Paths that always go to the network untouched. */
const BYPASS = [`${BASE}api/`, "/api/", `${BASE}manifest.webmanifest`, `${BASE}sw.js`];

/** The same-origin `/assets/…` files index.html references (script, modulepreload, stylesheet). */
function assetsOf(html: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const url = match[1];
    if (url === undefined) continue;
    const path = new URL(url, self.location.href);
    if (path.origin === self.location.origin && path.pathname.startsWith(`${BASE}assets/`)) found.add(path.pathname);
  }
  return [...found];
}

/** Caches the shell of the current build. One file that fails does not fail the install. */
async function precache(): Promise<void> {
  const cache = await caches.open(CACHE);
  const index = await fetch(INDEX, { cache: "reload" });
  if (!index.ok) throw new Error(`sw: ${INDEX} answered ${String(index.status)}`);
  const html = await index.clone().text();
  await cache.put(INDEX, index);
  await Promise.allSettled(
    [CONFIG, ...assetsOf(html)].map(async (path) => {
      const response = await fetch(path, { cache: "reload" });
      if (response.ok) await cache.put(path, response);
    }),
  );
}

/** Deletes the caches of older builds. */
async function dropOldCaches(): Promise<void> {
  const names = await caches.keys();
  await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE).map((n) => caches.delete(n)));
}

const cacheable = (response: Response): boolean => response.ok && response.type === "basic";

/** Hashed assets never change: cache first, then the network (and keep the copy). */
async function cacheFirst(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit !== undefined) return hit;
  const response = await fetch(request);
  if (cacheable(response)) await cache.put(request, response.clone());
  return response;
}

/** Network first (fresh when online), the cached copy when offline. */
async function networkFirst(request: Request, key: string = request.url): Promise<Response> {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (cacheable(response)) await cache.put(key, response.clone());
    return response;
  } catch (error) {
    const hit = await cache.match(key);
    if (hit !== undefined) return hit;
    throw error;
  }
}

/** Navigations: the network, else the cached index.html (the offline shell; the router is client-side). */
async function navigate(request: Request): Promise<Response> {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(INDEX);
    if (hit !== undefined) return hit;
    throw error;
  }
}

sw.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => sw.skipWaiting()));
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(dropOldCaches().then(() => sw.clients.claim()));
});

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS.some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix))) return;
  if (request.mode === "navigate") {
    // A navigation to /api/… was bypassed above; any other is an app route.
    event.respondWith(navigate(request));
    return;
  }
  if (url.pathname.startsWith(`${BASE}assets/`)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  // config.json and public/ files; the query string is not part of the key of config.json.
  event.respondWith(networkFirst(request, url.pathname === CONFIG ? CONFIG : request.url));
});
