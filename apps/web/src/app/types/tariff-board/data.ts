// WEB-09 tariff-board (specs/19 "## WEB-09"; doc 13 §5 "Tariff board"): the type ids and data
// shapes of the four tariff types. Pure: the views import this file, the definitions import the
// views lazily, so this file imports neither.
import type { RefData } from "./ref";

export const TARIFF_ROOT_TYPE = "tariff-root";
export const RATE_CARD_TYPE = "rate-card";
export const GUIDELINE_TYPE = "guideline";
export const INSURER_OVERRIDE_TYPE = "insurer-override";

/** The root holds no data of its own. */
export type TariffRootData = Readonly<Record<string, never>>;

/** specs/19 WEB-09 LLD `RateCardData` (doc 13 §5 calls `validFrom` `effectiveFrom`). */
export type RateCardData = RefData<"rateCardId">;

/** doc 13 §5 `{ guidelineId, cached: { code, status, effectiveFrom } }`. */
export type GuidelineData = RefData<"guidelineId">;

/** doc 13 §5 `{ insurerOverrideId, cached: { insurer, code, status, effectiveFrom } }`. */
export type InsurerOverrideData = RefData<"insurerOverrideId">;
