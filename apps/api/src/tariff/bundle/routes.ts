// TAR-04 `GET /tariff/bundle?on=` (doc 06 §3; specs/17 "## TAR-04" behaviours 7 and 8).
import { z } from "zod";
import { accessFor, actorOf, requireModule } from "../../platform/authz/index.js";
import type { Database } from "../../platform/db/index.js";
import { etag, isoDate, route, type Route } from "../../platform/http/index.js";
import { bundleDate, type BundleCache } from "./cache.js";

/**
 * Any signed-in user (behaviour 8: published tariff data only). `ETag` is the bundle tag; a matching
 * `If-None-Match` answers 304, else the whole document with decimal strings, `Cache-Control: private, no-cache`.
 */
export function bundleRoutes(db: Database, cache: BundleCache): Route[] {
  return [route({
    method: "GET", path: "/tariff/bundle", query: z.object({ on: isoDate.optional() }),
    access: accessFor("GET", "/tariff/bundle"),
    handler: async ({ request, reply, query }) => {
      // A disabled `calculator` module answers `module_unavailable` (403) even while the bundle is cached.
      await db.withTransaction(actorOf(request), tx => requireModule(tx, "calculator"));
      const built = await cache.get(bundleDate(query.on));
      void reply.header("Cache-Control", "private, no-cache");
      if (etag(request, reply, built.resolved.etag)) return undefined;
      return built.document;
    },
  })];
}
