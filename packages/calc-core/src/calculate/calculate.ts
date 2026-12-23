// CC-10 calculate: the only way to price (specs/15 "## CC-10" behaviour 1 to 5, 8; doc 03 §1; ADR-05).
// Pure and deterministic: no clock, no random, no I/O, no global state.
import { effectiveCapability, getCapability } from "../capability/index.js";
import type { Capability, OptionLists } from "../capability/index.js";
import { compareIsoDate, parseIsoDate } from "../domain/index.js";
import type { IsoDate, Money, Percent, RoundingPolicyCode, VehicleClass } from "../domain/index.js";
import { capabilityView, mergeParameters } from "../guideline/index.js";
import type { InsurerOverrideCard, RegulatoryGuideline } from "../guideline/index.js";
import { buildPipeline, createContext, runPipeline } from "../pipeline/index.js";
import { validateRequest } from "../request/index.js";
import type { FieldError, QuoteRequest, ValidatedRequest } from "../request/index.js";
import type { CalcResult, Meta } from "../result/index.js";
import { getRoundingPolicy } from "../rounding/index.js";
import { MissingTariffError, buildParamBag } from "../tariff/index.js";
import type { ParamBag, RateCard } from "../tariff/index.js";
import { UnsupportedCombinationError, ValidationError } from "./errors.js";
import { optionListsOf } from "./option-lists.js";
import { ENGINE_VERSION } from "./version.js";

/** What `GET /tariff/bundle` serves for one date. */
export interface TariffBundle {
  /** Published card whose validity contains asOf. */
  rateCard: RateCard;
  /** Published guideline for asOf (required: a quote always records one). */
  guideline: RegulatoryGuideline;
  /** Published override of `request.insurer_id` for asOf, if any. */
  insurerOverride?: InsurerOverrideCard;
  /**
   * The card's option lists for the class, as CAT-01 serves them. (confirm) Not in the LLD; when absent they are
   * derived from the card's parameters (`optionListsOf`).
   */
  optionLists?: OptionLists;
  /** Absence (including a bundle cached by an older client) never enables transfer. */
  ncbTransferEnabled?: boolean;
  rateCardRounding?: RoundingPolicyCode;
  insurerRounding?: RoundingPolicyCode;
}

export interface CalcOptions {
  /** IST date YYYY-MM-DD, always supplied by the caller (server: today in IST, or the quote's pricing_on). */
  asOf: IsoDate;
  rounding?: RoundingPolicyCode;
}

const VEHICLE_CLASSES: readonly VehicleClass[] = [
  "two-wheeler",
  "two-wheeler-pcv",
  "private-car",
  "pcv-taxi",
  "pcv-three-wheeler",
  "pcv-bus",
  "gcv-three-wheeler",
  "gcv-four-wheeler",
  "misc-d",
];

/** [validFrom, validTo) contains asOf. */
function inForce(doc: { validFrom: IsoDate; validTo?: IsoDate }, asOf: IsoDate): boolean {
  return compareIsoDate(doc.validFrom, asOf) <= 0 && (doc.validTo === undefined || compareIsoDate(asOf, doc.validTo) < 0);
}

/** Behaviour 1: nothing is priced on a card that is not in force or not the request's. */
function checkBundle(request: QuoteRequest, bundle: TariffBundle, asOf: IsoDate): void {
  const { rateCard, guideline, insurerOverride } = bundle;
  if (!inForce(rateCard, asOf)) {
    throw new MissingTariffError(`rate card ${rateCard.rateCardCode} is not in force on ${asOf}`);
  }
  if (!inForce(guideline, asOf)) {
    throw new MissingTariffError(`guideline ${guideline.guidelineCode} is not in force on ${asOf}`);
  }
  if (insurerOverride === undefined) return;
  if (!inForce(insurerOverride, asOf)) {
    throw new MissingTariffError(`insurer override card ${insurerOverride.overrideCode} is not in force on ${asOf}`);
  }
  if (insurerOverride.insurerId !== request.insurer_id) {
    throw new MissingTariffError(
      `insurer override card ${insurerOverride.overrideCode} belongs to insurer ${insurerOverride.insurerId}, not ${String(request.insurer_id)}`,
    );
  }
  if (insurerOverride.guidelineCode !== guideline.guidelineCode) {
    throw new MissingTariffError(
      `insurer override card ${insurerOverride.overrideCode} references guideline ${insurerOverride.guidelineCode}, not ${guideline.guidelineCode}`,
    );
  }
}

/** The capability of the request's class, or a ValidationError for an unknown class. */
function capabilityOf(request: unknown, guideline: RegulatoryGuideline): Capability {
  const cls =
    typeof request === "object" && request !== null ? (request as Record<string, unknown>)["vehicle_class"] : undefined;
  if (typeof cls !== "string" || !VEHICLE_CLASSES.includes(cls as VehicleClass)) {
    throw new ValidationError([{ field: "vehicle_class", code: "invalid", message: "is not a vehicle class" }]);
  }
  getCapability(cls as VehicleClass);
  return effectiveCapability(cls as VehicleClass, capabilityView(guideline));
}

function raise(errors: FieldError[]): never {
  if (errors.some((e) => e.code === "unsupported_combination")) throw new UnsupportedCombinationError(errors);
  throw new ValidationError(errors);
}

/** Use the same option lists to draw a form and validate its answers. */
export function optionsFor(bundle: TariffBundle, cls: VehicleClass,
  overrides = mergeParameters(bundle.guideline, cls, bundle.insurerOverride)): OptionLists {
  const lists = bundle.optionLists ?? optionListsOf(bundle.rateCard, cls, overrides);
  return { ...lists, ncbTransferEnabled: bundle.ncbTransferEnabled ?? lists.ncbTransferEnabled ?? false };
}

/** A ParamBag that records the keys read, so `pricing_source` can tell whether an insurer parameter was used. */
function tracking(bag: ParamBag, read: Set<string>): ParamBag {
  return Object.freeze({
    money(key: string): Money {
      read.add(key);
      return bag.money(key);
    },
    percent(key: string): Percent {
      read.add(key);
      return bag.percent(key);
    },
    int(key: string): number {
      read.add(key);
      return bag.int(key);
    },
    has: (key: string) => bag.has(key),
  });
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/**
 * Prices one request on one bundle: check the bundle against `asOf`; narrow the capability by the guideline;
 * validate (ValidationError / UnsupportedCombinationError); build the ParamBag (base + permitted insurer
 * parameters), the rounding policy, the context and the pipeline; run it; fill Meta. Throws only the CalcError
 * family; anything else is a bug.
 */
export function calculate(
  request: QuoteRequest,
  bundle: TariffBundle,
  options: CalcOptions,
): CalcResult<ValidatedRequest> {
  const asOf = parseIsoDate(options.asOf);
  const policy = getRoundingPolicy(resolveRounding(options.rounding, bundle));
  checkBundle(request, bundle, asOf);

  const { rateCard: card, guideline, insurerOverride } = bundle;
  const capability = capabilityOf(request, guideline);
  const cls = capability.cls;

  const overrideParameters = mergeParameters(guideline, cls, insurerOverride);
  const lists = optionsFor(bundle, cls, overrideParameters);
  const validated = validateRequest(request, capability, lists);
  if (!validated.ok) raise(validated.errors);

  const read = new Set<string>();
  const params = tracking(buildParamBag(card, cls, overrideParameters), read);
  const context = createContext({
    request: validated.value,
    capability,
    card,
    guideline,
    ...(insurerOverride !== undefined ? { override: insurerOverride } : {}),
    params,
    policy,
    asOf,
  });
  runPipeline(buildPipeline(getCapability(cls)), context);
  if (context.totals === undefined) throw new Error(`calculate: the pipeline of ${cls} produced no totals`);

  const overrideKeys = new Set(overrideParameters.map((p) => p.parameterKey));
  const usedOverride = context.usedOverride || [...read].some((key) => overrideKeys.has(key));
  const meta: Meta = {
    engine: ENGINE_VERSION,
    rate_card: card.rateCardCode,
    rate_card_checksum: card.checksum,
    guideline: guideline.guidelineCode,
    guideline_checksum: guideline.checksum,
    insurer_id: validated.value.insurer_id ?? null,
    insurer_override: insurerOverride?.overrideCode ?? null,
    insurer_override_checksum: insurerOverride?.checksum ?? null,
    pricing_source: usedOverride ? "insurer_override" : "base_tariff",
    as_of: asOf,
    rounding: policy.code,
    currency: "INR",
  };
  return deepFreeze({
    meta,
    inputs: validated.value,
    lines: context.lines,
    totals: context.totals,
    warnings: context.warnings,
  });
}

// The caller selects the applicable, published insurer override before invoking the engine.
export function resolveRounding(explicit: RoundingPolicyCode | undefined, bundle: Pick<TariffBundle,
  "insurerOverride" | "insurerRounding" | "rateCardRounding">): RoundingPolicyCode {
  const insurer = bundle.insurerOverride ? bundle.insurerRounding : undefined;
  return explicit ?? insurer ?? bundle.rateCardRounding ?? "LINE_HALF_UP";
}
