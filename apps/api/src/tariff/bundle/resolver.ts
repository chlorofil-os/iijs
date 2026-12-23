// TAR-04 resolver (specs/17 "## TAR-04" behaviours 2 to 4 and 7): which published rate card, guideline and insurer
// overrides are in force on an IST date, read through TAR-01 to TAR-03 and loaded as calc-core documents.
import { parseGuideline, parseInsurerOverride, parseRateCard, type InsurerOverrideCard, type RateCard,
  type RegulatoryGuideline, type RoundingPolicyCode } from "@calc-v2/calc-core";
import { sql } from "kysely";
import { requireModule } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";
import { etagOf, problem, ProblemError } from "../../platform/http/index.js";
import { logger, type Logger } from "../../platform/observability/index.js";
import { headers, timeline, type Header } from "../card-lifecycle/index.js";
import { guidelineDocument, publishedGuideline } from "../guidelines/index.js";
import { applicableOverrides, overrideDocument } from "../insurer-overrides/index.js";
import { publishedRate, rateDocument } from "../rate-cards/index.js";

/** Behaviour 3: a missing rate card and a missing guideline are both the misconfiguration `no_active_rate_card` (503). */
async function inForce<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ProblemError && error.code === "no_active_guideline") throw problem("no_active_rate_card", { status: 503 });
    throw error;
  }
}

/** The rows a bundle is built from and its tag; header reads only, no card content. */
async function publishedHeaders(tx: Db, on: string) {
  const card = await inForce(() => publishedRate(tx, on));
  const guide = await inForce(() => publishedGuideline(tx, on));
  // Behaviour 4: published, valid on `on`, an active insurer and the guideline resolved for `on` (TAR-03).
  const overrides = await applicableOverrides(tx, on, guide.id);
  const ncb_transfer_enabled = card.ncb_transfer_enabled === true;
  const rate_card_rounding = card.rounding_policy ?? "LINE_HALF_UP";
  // Behaviour 7 names the three checksum sets. (confirm) The tag also covers the date, each `valid_to` and the
  // flags served beside the documents: closing an open date range or changing a rounding policy changes the served
  // document while every content checksum stays the same, and a stale 304 would keep the old one on the device.
  const tag = etagOf(JSON.stringify([on, card.checksum, card.valid_to, guide.checksum, guide.valid_to, ncb_transfer_enabled,
    rate_card_rounding, overrides.map(o => [o.insurer_id, o.checksum, o.valid_to, o.rounding_policy])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))]));
  return { card, guide, overrides, ncb_transfer_enabled, rate_card_rounding, tag };
}

/**
 * Behaviour 4: the published overrides valid on `on` that reference a guideline other than `guidelineId`. They are
 * left out of the bundle; that insurer prices from the base tariff *(confirm, see TAR-02 rule 8)*.
 */
export function supersededOverrides(candidates: readonly Header[], guidelineId: string): Header[] {
  return candidates.filter(row => row.guideline_id !== guidelineId);
}

/** The bundle of `on` as served (`body`, decimal strings) and as calc-core takes it (`parsed`). */
export async function publishedBundle(tx: Db, on: string) {
  await requireModule(tx, "calculator");
  await timeline(tx);
  const { card, guide, overrides, ncb_transfer_enabled, rate_card_rounding, tag } = await publishedHeaders(tx, on);
  const rate_card = await rateDocument(tx, card);
  const guideline = await guidelineDocument(tx, guide);
  const rateCard: RateCard = parseRateCard(rate_card);
  const parsedGuideline: RegulatoryGuideline = parseGuideline(guideline);
  const insurer_overrides: Record<string, unknown> = {};
  const insurerOverrides: Record<string, InsurerOverrideCard> = {};
  const insurer_rounding: Record<string, RoundingPolicyCode> = {};
  for (const row of overrides) {
    const doc = await overrideDocument(tx, row, guide.code);
    insurerOverrides[row.insurer_id] = parseInsurerOverride(doc);
    insurer_overrides[row.insurer_id] = doc;
    if (row.rounding_policy) insurer_rounding[row.insurer_id] = row.rounding_policy;
  }
  return {
    body: { on, rate_card, guideline, insurer_overrides, ncb_transfer_enabled, rate_card_rounding, insurer_rounding },
    parsed: { rateCard, guideline: parsedGuideline, insurerOverrides },
    tag, rateCardId: card.id, guidelineId: guide.id,
    overrideIds: new Map(overrides.map(row => [row.insurer_id, row.id])),
  };
}

export type PublishedBundle = Awaited<ReturnType<typeof publishedBundle>>;

/**
 * Behaviour 2: the bundle the process cache keeps, built once per entry; each skipped override (behaviour 4) is
 * logged as a warning here (AP-15), once per build rather than once per request.
 */
export async function resolveBundle(tx: Db, on: string, log: Logger = logger): Promise<PublishedBundle> {
  const bundle = await publishedBundle(tx, on);
  const candidates = await headers(tx, "insurer_override", sql`status = 'published' and valid_during @> ${on}::date
    and guideline_id <> ${bundle.guidelineId}::uuid`);
  for (const row of supersededOverrides(candidates, bundle.guidelineId)) {
    log.warn("insurer override skipped: it references another guideline", {
      on, insurer_override_id: row.id, override_code: row.code, insurer_id: row.insurer_id ?? null,
      guideline_id: row.guideline_id ?? null, resolved_guideline_id: bundle.guidelineId,
    });
  }
  return bundle;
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
