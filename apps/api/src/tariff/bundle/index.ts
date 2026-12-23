// TAR-04 bundle (specs/17 "## TAR-04"): as-of resolution of the published rate card, guideline and insurer overrides
// on an IST date, a per-process cache, and `GET /tariff/bundle`. Owns no tables.
import type { Route } from "../../platform/http/index.js";
import { createBundleService, type BundleDeps, type BundleService } from "./cache.js";
import { bundleRoutes } from "./routes.js";

export { BUNDLE_DATES, BUNDLE_MAX_AGE_MS, publishedTags, TAG_MAX_AGE_MS, today } from "./cache.js";
export type { BundleDeps, BundleService, ResolvedBundle } from "./cache.js";
export { isTariffMissing, publishedBundle, publishedTag } from "./resolver.js";
export type { PublishedBundle } from "./resolver.js";

export interface Bundle extends BundleService {
  /** `GET /tariff/bundle`, served from this service's cache. */
  routes: Route[];
}

/**
 * The service of one process: `getBundle`, `bundleFor`, `bundleEtag`, `invalidate`, and its route. With `events`,
 * `RateCardPublished`, `GuidelinePublished` and `InsurerOverridePublished` call `invalidate()`.
 */
export function createBundle(deps: BundleDeps): Bundle {
  const { service, cache } = createBundleService(deps);
  return { ...service, routes: bundleRoutes(deps.db, cache) };
}
