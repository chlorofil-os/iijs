// WEB-11 pwa (specs/19 "## WEB-11"; NFR-8, FR-R3, doc 07 §5, OQ-30, doc 13 §2): the public
// interface of the installable, offline-capable client. The host supplies what the framework does
// not: the service worker (sw.ts), the manifest link, the theme colour and the version check.
// (confirm: the framework 0.4.0 ships no service worker or offline shell of its own that the host
// could reuse (specs/19 behaviour 6), so the whole offline shell is the host's.)
import type { AppConfig } from "@calc-v2/domain-types";
import { api } from "../api-client";
import { BUILD_ID, checkClientVersion } from "./version";

export { BUILD_ID, checkClientVersion, CLIENT_VERSION, compareVersions } from "./version";
export type { AppConfig } from "@calc-v2/domain-types";

/** Where the built service worker is served (vite.config.ts names its entry `sw.js`). */
const SW_URL = `${import.meta.env.BASE_URL}sw.js`;
/** The dynamic manifest, served by the backend from `platform.settings` (AP-11). (confirm: path) */
const MANIFEST_URL = `${import.meta.env.BASE_URL}manifest.webmanifest`;
/** Prefix of the service worker's caches (sw.ts CACHE_PREFIX). */
const CACHE_PREFIX = "calc-v2-shell-";
/** sessionStorage key that stops a reload loop: the build that already reloaded for a given config. */
const RELOAD_GUARD_KEY = "calc-v2.pwa.reloaded";
/** How long the start waits for `/app-config` before it goes on without it. (confirm: no spec value) */
const APP_CONFIG_TIMEOUT_MS = 8000;

/**
 * Fetches `/app-config` (behaviour 1). Undefined when it cannot be had (offline, server down, no
 * answer within APP_CONFIG_TIMEOUT_MS):
 * the app then starts on what it has, so an offline start still renders the shell.
 */
export async function loadAppConfig(): Promise<AppConfig | undefined> {
  try {
    return (await api.get("/app-config", { signal: AbortSignal.timeout(APP_CONFIG_TIMEOUT_MS) })).data;
  } catch (error) {
    console.warn("calc-v2: /app-config could not be loaded; starting without the version check.", error);
    return undefined;
  }
}

/** The `<meta name=…>` or `<link rel=…>` of the document head, created when missing. */
function headElement<K extends "meta" | "link">(tag: K, attr: "name" | "rel", value: string): HTMLElementTagNameMap[K] {
  const found = document.head.querySelector<HTMLElementTagNameMap[K]>(`${tag}[${attr}="${value}"]`);
  if (found !== null) return found;
  const el = document.createElement(tag);
  el.setAttribute(attr, value);
  document.head.append(el);
  return el;
}

/**
 * Applies the brand settings to the page: the theme colour, the title and, in a production build,
 * the link to the dynamic manifest (behaviour 2). The dev server has no manifest route, so the
 * link is left out there.
 */
export function applyBranding(cfg: AppConfig): void {
  if (cfg.theme_color !== "") headElement("meta", "name", "theme-color").content = cfg.theme_color;
  if (cfg.site_name !== "") document.title = cfg.site_name;
  if (import.meta.env.PROD) headElement("link", "rel", "manifest").href = MANIFEST_URL;
}

/** Deletes the service worker's caches and unregisters it, so the next load comes from the network. */
async function dropServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map((r) => r.unregister()));
  if ("caches" in globalThis) {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX)).map((n) => caches.delete(n)));
  }
}

/**
 * Reloads to the current build: drops the cached shell, unregisters the service worker and
 * reloads from the network. Returns false (and does not reload) when this build already reloaded
 * for the same configuration in this tab, so `force_reload` or a server that still names a newer
 * minimum than the deployed build cannot loop.
 */
export async function reloadToCurrentBuild(cfg: Pick<AppConfig, "min_client_version" | "force_reload">): Promise<boolean> {
  const mark = `${BUILD_ID}|${cfg.min_client_version}|${String(cfg.force_reload)}`;
  try {
    if (sessionStorage.getItem(RELOAD_GUARD_KEY) === mark) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, mark);
  } catch {
    // No sessionStorage (private mode limits): reload at most this once anyway.
  }
  try {
    await dropServiceWorker();
  } catch (error) {
    console.warn("calc-v2: the service worker could not be removed before the reload.", error);
  }
  window.location.reload();
  return true;
}

/**
 * Registers the service worker in a production build (behaviours 3, 4). On the dev server it
 * instead removes one left by a production build on the same origin, so Vite's modules are never
 * served from a cache. A failure leaves an online-only app (Errors).
 */
export async function registerServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  try {
    if (!import.meta.env.PROD) {
      await dropServiceWorker();
      return;
    }
    await navigator.serviceWorker.register(SW_URL, { scope: import.meta.env.BASE_URL });
  } catch (error) {
    console.warn("calc-v2: service worker not available; the app works online only.", error);
  }
}

/**
 * The start-up step of WEB-11, run before the shell mounts: fetch `/app-config`, apply the
 * branding and check the client version. "reload" means the page is reloading to the current
 * build and nothing should be mounted.
 */
export async function startPwa(): Promise<"ok" | "reload"> {
  const cfg = await loadAppConfig();
  if (cfg === undefined) return "ok";
  applyBranding(cfg);
  if (checkClientVersion(cfg) === "reload" && (await reloadToCurrentBuild(cfg))) return "reload";
  return "ok";
}
