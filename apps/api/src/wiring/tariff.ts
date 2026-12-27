import { guidelineRoutes } from "../tariff/guidelines/index.js";
import { overrideRoutes } from "../tariff/insurer-overrides/index.js";
import { rateCardRoutes } from "../tariff/rate-cards/index.js";
import { calculationRoutes } from "../quotes/calculation/index.js";
import { findUserIds, userNames } from "../iam/users/index.js";
import { quoteValidityDays } from "../platform/settings/index.js";
import { createQuoteDocuments, shareLinksPurger, type QuoteDocuments } from "../quotes/quote-documents/index.js";
import { quoteRoutes, quoteSubjectsPurger } from "../quotes/quotes/index.js";
import type { Throttles } from "../iam/throttles/index.js";
import { createBundle, isTariffMissing, publishedBundle, publishedTags, today, type Bundle } from "../tariff/bundle/index.js";
import { parseGuideline, parseRateCard, type TariffBundle } from "@calc-v2/calc-core";
// AP-00 wiring: catalog and tariff (CAT-01, TAR-01 to TAR-04). Builds the units in dependency
// order (doc 14 §8) and hands them their ports; kept apart from `server.ts` and `routes.ts` so
// the composition root only calls `buildTariff` and `tariffRoutes`.
import { catalogRoutes } from "../catalog/catalog/index.js";
import type { Database } from "../platform/db/index.js";
import type { Route } from "../platform/http/index.js";
import type { PlatformUnits } from "./platform.js";

export interface TariffUnits {
  platform: PlatformUnits;
  quoteDocuments: QuoteDocuments;
  bundle: Bundle;
}

/** Public quote checks per address: enough for a counter scanning PDFs, too few to probe with. */
const VERIFY_LIMIT = { limit: 30, windowSeconds: 60 };

/** Constructs the units (no I/O). Called in both process roles, before `jobs.start()`. */
export function buildTariff(platform: PlatformUnits, options: { publicOrigin: string; throttles: Throttles }): TariffUnits {
  platform.housekeeping.registerPurger(quoteSubjectsPurger(platform.db));
  platform.housekeeping.registerPurger(shareLinksPurger(platform.db));
  const quoteDocuments = createQuoteDocuments({
    ...platform,
    publicOrigin: options.publicOrigin,
    limitVerify: async (ip) => {
      const hit = await platform.db.withTransaction({ kind: "system" }, (tx) =>
        options.throttles.hit(tx, "quote_verify", ip, VERIFY_LIMIT.limit, VERIFY_LIMIT.windowSeconds));
      return hit.allowed ? undefined : hit.retryAfter;
    },
  });
  // TAR-04: one bundle cache per process; NOTIFY tariff_change (migration 0058) and the publish events drop it.
  const bundle = createBundle({ db: platform.db, events: platform.events });
  return { platform, quoteDocuments, bundle };
}

/** TAR-04's bundle on an IST date (today when absent) as calc-core takes it, with its tag. */
async function parsedBundle(db: Database, on: string | undefined): Promise<{ tag: string; bundle: TariffBundle }> {
  return db.withTransaction({ kind: "system" }, async tx => {
    const { body, tag } = await publishedBundle(tx, on ?? today());
    return { tag, bundle: { rateCard: parseRateCard(body.rate_card), guideline: parseGuideline(body.guideline),
      ncbTransferEnabled: body.ncb_transfer_enabled, rateCardRounding: body.rate_card_rounding } };
  });
}

/** The `/api/v1` routes of CAT-01 and the tariff units (web role). */
export function tariffRoutes(units: TariffUnits): Route[] {
  const { platform } = units;
  const tags = publishedTags(platform.db);
  return [...rateCardRoutes(platform), ...guidelineRoutes(platform), ...overrideRoutes(platform),
    ...calculationRoutes(platform.db), ...quoteRoutes(platform.db, { events: platform.events, quoteDocuments: units.quoteDocuments,
      owners: { idsOf: findUserIds, namesOf: userNames }, validityDays: () => platform.settings.getSetting(quoteValidityDays) }), ...units.quoteDocuments.routes, ...units.bundle.routes, ...catalogRoutes({
    db: platform.db, storage: platform.storage, documents: platform.documents,
    bundleOn: async (on) => (await parsedBundle(platform.db, on)).bundle,
    publishedOptions: {
      tagOn: (on) => tags(on ?? today()),
      bundleOn: async (on) => {
        try {
          return await parsedBundle(platform.db, on);
        } catch (error) {
          if (isTariffMissing(error)) return undefined;
          throw error;
        }
      },
    },
  })];
}
