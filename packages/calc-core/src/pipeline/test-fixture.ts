// CC-09 pipeline: the test fixture of the unit tests (specs/15 "## CC-09" Tests). Not exported by index.ts.
//
// A small rate card and guideline built in memory, so each step is tested on figures worked out by hand. The
// parameter values are the ones doc 03 §4 and §9 name (and the 2022-23 seed holds): accessories 4%, CNG TP 60,
// CNG OD 4%, inbuilt kit 5%, IMT 23 15%, IMT 34 / 44 25%, IMT 47 0.5%, IMT 46 115 / 60, GVW above 12,000 kg at
// 27 per 100 kg, pillion 70, LL 50, geo 500 / 100, paid driver 50, car PA 50 / 100, the voluntary deductible
// table and the bus loading 350 / 450 / 550 / 680. OD rates and TP amounts are round test figures.
import { parseIsoDate } from "../domain/index.js";
import type { RoundingPolicyCode, VehicleClass } from "../domain/index.js";
import { getCapability } from "../capability/index.js";
import type { Capability } from "../capability/index.js";
import { mergeParameters, parseGuideline, parseInsurerOverride } from "../guideline/index.js";
import type { InsurerOverrideCard, RegulatoryGuideline } from "../guideline/index.js";
import type { QuoteInputs, QuoteRequest, ValidatedRequest } from "../request/index.js";
import type { Line } from "../result/index.js";
import { getRoundingPolicy } from "../rounding/index.js";
import { buildParamBag, parseRateCard } from "../tariff/index.js";
import type { RateCard } from "../tariff/index.js";
import { buildPipeline, runPipeline } from "./build.js";
import { createContext } from "./context.js";
import type { Context } from "./context.js";
import type { Step } from "./step.js";

const CLASSES: readonly VehicleClass[] = [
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

const ageBands = CLASSES.flatMap((vehicleClass) => [
  { vehicleClass, bandKind: "age", bandCode: "upto5", lower: "0", upper: "6" },
  { vehicleClass, bandKind: "age", bandCode: "6to10", lower: "6", upper: "11" },
  { vehicleClass, bandKind: "age", bandCode: "over10", lower: "11" },
]);

const od = (vehicleClass: VehicleClass, powertrain: string, subclass: string, ageSlab: string, bandCode: string, rate: string) =>
  ({ vehicleClass, zone: "A", powertrain, subclass, ageSlab, bandCode, rate, isReviewRequired: false });

const tp = (
  vehicleClass: VehicleClass,
  component: string,
  subclass: string,
  bandCode: string,
  tenureYears: number,
  amount: string,
  isReviewRequired = false,
) => ({ vehicleClass, component, powertrain: "-", subclass, bandCode, tenureYears, amount, isReviewRequired });

const param = (vehicleClass: VehicleClass | "*", parameterKey: string, value: string, unit: string) =>
  ({ vehicleClass, parameterKey, value, unit });

export const CARD: RateCard = parseRateCard({
  rateCardCode: "RC-TEST",
  validFrom: "2024-01-01",
  checksum: "test",
  bands: [
    ...ageBands,
    { vehicleClass: "gcv-four-wheeler", bandKind: "gross_vehicle_weight", bandCode: "gvw1", lower: "0", upper: "7500" },
    { vehicleClass: "gcv-four-wheeler", bandKind: "gross_vehicle_weight", bandCode: "gvw2", lower: "7500", upper: "12000" },
    { vehicleClass: "gcv-four-wheeler", bandKind: "gross_vehicle_weight", bandCode: "gvw3", lower: "12000", upper: "20000" },
    { vehicleClass: "gcv-four-wheeler", bandKind: "gross_vehicle_weight", bandCode: "gvw4", lower: "20000" },
    { vehicleClass: "pcv-bus", bandKind: "seating_capacity", bandCode: "upto18", lower: "0", upper: "19" },
    { vehicleClass: "pcv-bus", bandKind: "seating_capacity", bandCode: "19to36", lower: "19", upper: "37" },
    { vehicleClass: "pcv-bus", bandKind: "seating_capacity", bandCode: "37to60", lower: "37", upper: "61" },
    { vehicleClass: "pcv-bus", bandKind: "seating_capacity", bandCode: "over60", lower: "61" },
  ],
  ownDamageRates: [
    od("two-wheeler", "-", "-", "upto5", "1", "2.000"),
    od("two-wheeler-pcv", "-", "-", "upto5", "1", "2.000"),
    od("private-car", "non_electric", "-", "upto5", "1", "3.000"),
    od("private-car", "non_electric", "-", "over10", "1", "3.000"),
    od("private-car", "electric", "-", "upto5", "1", "2.500"),
    od("pcv-bus", "-", "-", "upto5", "-", "1.000"),
    od("misc-d", "-", "-", "upto5", "-", "1.000"),
    od("gcv-four-wheeler", "-", "public", "upto5", "-", "2.000"),
  ],
  thirdPartyAmounts: [
    tp("two-wheeler", "basic", "-", "1", 1, "538.00"),
    tp("two-wheeler", "basic", "-", "1", 5, "1366.00"),
    tp("two-wheeler-pcv", "basic", "-", "1", 1, "714.00"),
    tp("two-wheeler-pcv", "per_passenger", "-", "1", 1, "580.00"),
    tp("private-car", "basic", "-", "1", 1, "2094.00"),
    tp("private-car", "basic", "-", "1", 3, "6521.00"),
    tp("pcv-taxi", "basic", "-", "1", 1, "6040.00"),
    tp("pcv-bus", "basic", "public", "-", 1, "14343.00"),
    tp("pcv-bus", "per_passenger", "public", "-", 1, "1134.00", true),
    tp("misc-d", "basic", "tractor", "-", 1, "910.00"),
    tp("misc-d", "basic", "trailer", "-", 1, "2485.00"),
    tp("misc-d", "basic", "hearse", "-", 1, "1500.00"),
    tp("misc-d", "basic", "ambulance", "-", 1, "1500.00"),
    tp("misc-d", "basic", "construction_equipment", "-", 1, "1600.00"),
    tp("gcv-four-wheeler", "basic", "public", "gvw2", 1, "16049.00"),
    tp("gcv-four-wheeler", "basic", "public", "gvw3", 1, "27186.00"),
  ],
  parameters: [
    param("two-wheeler", "voluntary_deductible_percent.500", "5", "percent"),
    param("two-wheeler", "voluntary_deductible_percent.750", "10", "percent"),
    param("two-wheeler", "voluntary_deductible_percent.1000", "15", "percent"),
    param("two-wheeler", "voluntary_deductible_percent.1500", "20", "percent"),
    param("two-wheeler", "voluntary_deductible_percent.3000", "25", "percent"),
    param("two-wheeler", "voluntary_deductible_cap.5", "50", "rupees"),
    param("two-wheeler", "voluntary_deductible_cap.10", "75", "rupees"),
    param("two-wheeler", "voluntary_deductible_cap.15", "125", "rupees"),
    param("two-wheeler", "voluntary_deductible_cap.20", "200", "rupees"),
    param("two-wheeler", "voluntary_deductible_cap.25", "250", "rupees"),
    param("two-wheeler", "pillion_personal_accident", "70", "rupees"),
    param("*", "accessories_percent", "4", "percent"),
    param("*", "cng_third_party", "60", "rupees"),
    param("*", "cng_own_damage_percent", "4", "percent"),
    param("*", "cng_inbuilt_own_damage_percent", "5", "percent"),
    param("*", "legal_liability_per_employee", "50", "rupees"),
    param("*", "geo_extension_comprehensive", "500", "rupees"),
    param("*", "geo_extension_liability", "100", "rupees"),
    param("*", "paid_driver", "50", "rupees"),
    param("*", "imt23_percent", "15", "percent"),
    param("misc-d", "imt34_percent", "25", "percent"),
    param("misc-d", "imt44_percent", "25", "percent"),
    param("misc-d", "imt47_percent", "0.5", "percent"),
    param("misc-d", "imt46_hearse", "115", "rupees"),
    param("misc-d", "imt46_ambulance", "60", "rupees"),
    param("gcv-four-wheeler", "gross_vehicle_weight_surcharge_above_kg", "12000", "kg"),
    param("gcv-four-wheeler", "gross_vehicle_weight_surcharge_per_100kg", "27", "rupees"),
    param("private-car", "personal_accident_per_passenger.100000", "50", "rupees"),
    param("private-car", "personal_accident_per_passenger.200000", "100", "rupees"),
    param("private-car", "addons.zero_dep.pct_of_idv", "0.4", "percent"),
    param("pcv-bus", "own_damage_passenger_load.upto18", "350", "rupees"),
    param("pcv-bus", "own_damage_passenger_load.19to36", "450", "rupees"),
    param("pcv-bus", "own_damage_passenger_load.37to60", "550", "rupees"),
    param("pcv-bus", "own_damage_passenger_load.over60", "680", "rupees"),
  ],
  taxRules: [
    { vehicleClass: "*", premiumLineCode: "*", taxGroupCode: "STD", rate: "18" },
    { vehicleClass: "gcv-four-wheeler", premiumLineCode: "basic_third_party", taxGroupCode: "GOODS_TP", rate: "12" },
  ],
});

export const GUIDELINE: RegulatoryGuideline = parseGuideline({
  guidelineCode: "GL-TEST",
  validFrom: "2024-01-01",
  checksum: "test",
  overrideRules: [
    { vehicleClass: "private-car", targetKind: "own_damage_rate", targetKey: "A", mutability: "bounded", min: "2", max: "4" },
  ],
  disclosureRules: [
    { vehicleClass: "*", premiumLineCode: "*", sectionCode: "premium", sectionLabel: "Premium", sortOrder: 1,
      isMandatory: true, isOptionFormRequired: false },
  ],
});

/** An insurer card that sets the private-car zone A OD rate. */
export function overrideCard(rate: string): InsurerOverrideCard {
  return parseInsurerOverride({
    overrideCode: "IO-TEST",
    insurerId: "insurer-1",
    guidelineCode: "GL-TEST",
    validFrom: "2024-01-01",
    checksum: "test",
    ownDamageOverrides: [
      { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-",
        mode: "rate_percent", value: rate },
    ],
    parameterOverrides: [],
  });
}

/** A request as `validateRequest` would pass it (the steps trust a validated request). */
export function request(cls: VehicleClass, variant: QuoteRequest["policy_variant"], inputs: QuoteInputs): ValidatedRequest {
  return { vehicle_class: cls, policy_variant: variant, inputs } as unknown as ValidatedRequest;
}

/** A fresh context on the test card for a request. */
export function contextOf(
  req: ValidatedRequest,
  options: { override?: InsurerOverrideCard; rounding?: RoundingPolicyCode; capability?: Capability } = {},
): Context {
  const cls = req.vehicle_class;
  return createContext({
    request: req,
    capability: options.capability ?? getCapability(cls),
    card: CARD,
    guideline: GUIDELINE,
    ...(options.override !== undefined ? { override: options.override } : {}),
    params: buildParamBag(CARD, cls, mergeParameters(GUIDELINE, cls, options.override)),
    policy: getRoundingPolicy(options.rounding ?? "LINE_HALF_UP"),
    asOf: parseIsoDate("2024-06-01"),
  });
}

/** Runs the given steps, each only when it applies, in the order given. */
export function runSteps(c: Context, ...steps: Step[]): Context {
  runPipeline(steps, c);
  return c;
}

/** Runs the class's whole pipeline. */
export function price(req: ValidatedRequest, options: Parameters<typeof contextOf>[1] = {}): Context {
  const c = contextOf(req, options);
  runPipeline(buildPipeline(getCapability(req.vehicle_class)), c);
  return c;
}

/** `[code, amount]` of every line, in order. */
export function amounts(lines: readonly Line[]): Array<[string, string]> {
  return lines.map((l) => [l.code, l.amount.toString()]);
}

/** The line of a code; fails the test when there is none. */
export function lineOf(c: Context, code: string): Line {
  const line = c.lines.find((l) => l.code === code);
  if (line === undefined) throw new Error(`no ${code} line among ${c.lines.map((l) => l.code).join(", ")}`);
  return line;
}
