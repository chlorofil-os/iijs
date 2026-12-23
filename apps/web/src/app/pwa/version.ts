// WEB-11 pwa (specs/19 "## WEB-11" behaviour 1; doc 07 §5 Bootstrap; OQ-30): the client version
// check. `/app-config` names the oldest client the server still serves (`min_client_version`) and
// can force every client to reload (`force_reload`); a client that fails the check reloads to the
// current build.
import type { AppConfig } from "@calc-v2/domain-types";

// Replaced at build time by vite.config.ts `define`.
declare const __CLIENT_VERSION__: string;
declare const __BUILD_ID__: string;

/** Version of the loaded client: `version` of apps/web/package.json. */
export const CLIENT_VERSION: string = __CLIENT_VERSION__;

/** Id of the loaded build (changes on every build); names the service worker's cache. */
export const BUILD_ID: string = __BUILD_ID__;

/** The numeric parts of a dotted version; a pre-release or build suffix is ignored, a non-number counts as 0. */
function partsOf(version: string): number[] {
  const core = version.trim().replace(/^v/i, "").split(/[-+]/, 1)[0] ?? "";
  return core.split(".").map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) ? n : 0;
  });
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer (dotted numeric versions). */
export function compareVersions(a: string, b: string): number {
  const pa = partsOf(a);
  const pb = partsOf(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * "reload" when `force_reload` is set or `client` is below `min_client_version`; else "ok".
 * Pure: the reload itself (and its loop guard) is `reloadToCurrentBuild` in index.ts.
 * (confirm: versions are dotted numbers compared part by part; the specs do not give a format.)
 */
export function checkClientVersion(
  cfg: Pick<AppConfig, "min_client_version" | "force_reload">,
  client: string = CLIENT_VERSION,
): "ok" | "reload" {
  if (cfg.force_reload) return "reload";
  if (cfg.min_client_version.trim() === "") return "ok";
  return compareVersions(client, cfg.min_client_version) < 0 ? "reload" : "ok";
}
