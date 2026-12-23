// TAR-04: use only published immutable tariff rows. Dates are IST calendar dates.
import { parseGuideline, parseInsurerOverride, parseRateCard, type RoundingPolicyCode } from "@calc-v2/calc-core";
import { z } from "zod";
import { accessFor, actorOf, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { etag, etagOf, isoDate, ProblemError, route } from "../../platform/http/index.js";
import { timeline, todayIst as today } from "../card-lifecycle/index.js";
import { guidelineDocument, publishedGuideline } from "../guidelines/index.js";
import { applicableOverrides, overrideDocument } from "../insurer-overrides/index.js";
import { publishedRate, rateDocument } from "../rate-cards/index.js";

export { today };

/** The rows a bundle is built from and its tag; header reads only, no card content (TAR-04 behaviour 7). */
async function publishedHeaders(tx: Db, on: string) {
  const card = await publishedRate(tx, on);
  const guide = await publishedGuideline(tx, on);
  const overrides = await applicableOverrides(tx, on, guide.id);
  const ncb_transfer_enabled = card.ncb_transfer_enabled === true;
  const rate_card_rounding = card.rounding_policy ?? "LINE_HALF_UP";
  // Closing a previously open date range changes the served document, even when its content checksum is unchanged.
  const tag = etagOf(JSON.stringify([on, card.checksum, card.valid_to, guide.checksum, guide.valid_to, ncb_transfer_enabled,
    rate_card_rounding, overrides.map(o => [o.insurer_id, o.checksum, o.valid_to, o.rounding_policy])]));
  return { card, guide, overrides, ncb_transfer_enabled, rate_card_rounding, tag };
}

export async function publishedBundle(tx: Db, on: string) {
  await requireModule(tx, "calculator");
  await timeline(tx);
  const { card, guide, overrides, ncb_transfer_enabled, rate_card_rounding, tag } = await publishedHeaders(tx, on);
  const rate_card = await rateDocument(tx, card);
  const guideline = await guidelineDocument(tx, guide);
  parseRateCard(rate_card);
  parseGuideline(guideline);
  const insurer_overrides: Record<string, unknown> = {};
  const insurer_rounding: Record<string, RoundingPolicyCode> = {};
  for (const row of overrides) {
    const doc = await overrideDocument(tx, row, guide.code);
    parseInsurerOverride(doc);
    insurer_overrides[row.insurer_id] = doc;
    if (row.rounding_policy) insurer_rounding[row.insurer_id] = row.rounding_policy;
  }
  return {
    body: { on, rate_card, guideline, insurer_overrides, ncb_transfer_enabled, rate_card_rounding, insurer_rounding },
    tag, rateCardId: card.id, guidelineId: guide.id,
    overrideIds: new Map(overrides.map(row => [row.insurer_id, row.id])),
  };
}

/** TAR-04 behaviour 3: no published rate card or guideline on the date. */
export function isTariffMissing(error: unknown): boolean {
  return error instanceof ProblemError && (error.code === "no_active_rate_card" || error.code === "no_active_guideline");
}

/**
 * The tag `publishedBundle` would return on `on`, from the card headers only (no rate rows are read
 * or parsed); `undefined` when no rate card or guideline is in force on the date.
 */
export async function publishedTag(tx: Db, on: string): Promise<string | undefined> {
  try {
    await requireModule(tx, "calculator");
    await timeline(tx);
    return (await publishedHeaders(tx, on)).tag;
  } catch (error) {
    if (isTariffMissing(error)) return undefined;
    throw error;
  }
}

/** How long a node trusts a tag it read before re-reading the published checksums (behaviour 6). */
export const TAG_MAX_AGE_MS = 3000;
const TAG_DATES = 16;

/**
 * A per-process memo of `publishedTag` by date: each date's headers are re-read at most every
 * `maxAgeMs`, and concurrent callers share one read. A failed read is not kept.
 */
export function publishedTags(db: Database, maxAgeMs = TAG_MAX_AGE_MS, now: () => number = Date.now) {
  const entries = new Map<string, { at: number; tag: Promise<string | undefined> }>();
  return (on: string): Promise<string | undefined> => {
    const at = now();
    const hit = entries.get(on);
    if (hit !== undefined && at - hit.at < maxAgeMs) return hit.tag;
    const tag = db.withTransaction({ kind: "system" }, tx => publishedTag(tx, on));
    entries.delete(on);
    entries.set(on, { at, tag });
    while (entries.size > TAG_DATES) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    void tag.catch(() => { if (entries.get(on)?.tag === tag) entries.delete(on); });
    return tag;
  };
}

export function bundleRoute(db: Database) {
  return route({
    method: "GET", path: "/tariff/bundle", query: z.object({ on: isoDate.optional() }),
    access: accessFor("GET", "/tariff/bundle"),
    handler: async ({ request, reply, query }) => {
      const bundle = await db.withTransaction(actorOf(request), tx => publishedBundle(tx, query.on ?? today()));
      void reply.header("Cache-Control", "private, no-cache");
      if (etag(request, reply, bundle.tag)) return undefined;
      return bundle.body;
    },
  });
}
