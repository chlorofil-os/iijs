// CC-11 tariff-validate: the insurer override rules (specs/15 "## CC-11" behaviour — insurer override; Tests:
// "override card targeting TP is an error; out-of-bounds OD discount is an error"; doc 03 §7A validation gate).
import { describe, expect, it } from "vitest";
import { Percent } from "../domain/index.js";
import type { Zone } from "../domain/index.js";
import { parseGuideline, parseInsurerOverride } from "../guideline/index.js";
import type { InsurerOverrideCard, RegulatoryGuideline } from "../guideline/index.js";
import type { OwnDamageRate, RateCard } from "../tariff/index.js";
import { validateInsurerOverride } from "./index.js";
import type { ValidationReport } from "./index.js";

function odRow(zone: Zone, ageSlab: string, bandCode: string, rate: string): OwnDamageRate {
  return { vehicleClass: "private-car", zone, powertrain: "-", subclass: "-", ageSlab, bandCode, rate: Percent.of(rate), isReviewRequired: false };
}

/** The base card as far as the override rules read it: its OD cells. */
const BASE: RateCard = Object.freeze({
  rateCardCode: "T-BASE",
  validFrom: "2022-06-01",
  checksum: "-",
  bands: [],
  ownDamageRates: [
    odRow("A", "upto5", "1", "3.127"),
    odRow("A", "upto5", "2", "3.283"),
    odRow("B", "upto5", "1", "3.039"),
    odRow("B", "upto5", "2", "3.191"),
  ],
  thirdPartyAmounts: [],
  parameters: [],
  taxRules: [],
});

const BASE_RULES = [
  { vehicleClass: "*", targetKind: "third_party_amount", targetKey: "*", mutability: "locked" },
  { vehicleClass: "*", targetKind: "tax_rule", targetKey: "*", mutability: "locked" },
  { vehicleClass: "*", targetKind: "own_damage_rate", targetKey: "*", mutability: "bounded", min: "0.000", max: "100.000" },
  { vehicleClass: "*", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded", min: "0.000", max: "90.000" },
  // A TP item priced from a parameter is locked like the TP table it belongs to.
  { vehicleClass: "*", targetKind: "parameter", targetKey: "cng_third_party", mutability: "locked" },
  { vehicleClass: "*", targetKind: "parameter", targetKey: "*", mutability: "overridable" },
];

const GUIDELINE: RegulatoryGuideline = parseGuideline({
  guidelineCode: "T-GUIDE",
  validFrom: "2022-06-01",
  checksum: "-",
  overrideRules: BASE_RULES,
  disclosureRules: [
    { vehicleClass: "*", premiumLineCode: "*", sectionCode: "od", sectionLabel: "A. Own Damage", sortOrder: 1, isMandatory: false, isOptionFormRequired: false },
  ],
});

const VALID_OD = [
  { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "1", mode: "discount_percent", value: "10" },
  { vehicleClass: "private-car", zone: "B", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "2.500" },
];
const VALID_PARAMS = [{ vehicleClass: "*", parameterKey: "accessories_percent", value: "3", unit: "percent" }];

function card(change: { guidelineCode?: string; od?: unknown[]; params?: unknown[] } = {}): InsurerOverrideCard {
  return parseInsurerOverride({
    overrideCode: "T-OVR",
    insurerId: "t-insurer",
    guidelineCode: change.guidelineCode ?? GUIDELINE.guidelineCode,
    validFrom: "2022-06-01",
    checksum: "-",
    ownDamageOverrides: change.od ?? VALID_OD,
    parameterOverrides: change.params ?? VALID_PARAMS,
  });
}

function rules(report: ValidationReport): string[] {
  return [...new Set(report.findings.map((f) => f.rule))].sort();
}

describe("CC-11 validateInsurerOverride", () => {
  it("a minimal valid override card passes with zero findings", () => {
    const report = validateInsurerOverride(card(), GUIDELINE, BASE);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("a card that references another guideline is an error", () => {
    const report = validateInsurerOverride(card({ guidelineCode: "T-OTHER" }), GUIDELINE, BASE);
    expect(rules(report)).toEqual(["guideline_reference"]);
    expect(report.findings.map((f) => `${f.severity} ${f.table} ${f.key}`)).toEqual(["error insurer_override_cards T-OVR"]);
    expect(report.ok).toBe(false);
  });

  it("an override card targeting TP is an error", () => {
    // (confirm) An override card has no TP table (doc 05 §4); a TP item reaches it only as a parameter row.
    const report = validateInsurerOverride(
      card({ params: [{ vehicleClass: "*", parameterKey: "cng_third_party", value: "50", unit: "rupees" }] }),
      GUIDELINE,
      BASE,
    );
    expect(rules(report)).toEqual(["guideline_check"]);
    expect(report.findings.map((f) => `${f.severity} ${f.table} ${f.key}`)).toEqual([
      "error insurer_parameter_overrides */cng_third_party",
    ]);
    expect(report.ok).toBe(false);
  });

  it("a row with no guideline rule fails closed (locked) and is an error", () => {
    const strict = parseGuideline({ ...GUIDELINE, overrideRules: BASE_RULES.filter((r) => r.targetKind !== "parameter") });
    const report = validateInsurerOverride(card(), strict, BASE);
    expect(rules(report)).toEqual(["guideline_check"]);
    expect(report.findings.map((f) => f.key)).toEqual(["*/accessories_percent"]);
    expect(report.ok).toBe(false);
  });

  it("an out-of-bounds OD discount is an error; the bound itself is accepted", () => {
    const at = (value: string) => [
      { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "1", mode: "discount_percent", value },
    ];
    const above = validateInsurerOverride(card({ od: at("90.001") }), GUIDELINE, BASE);
    expect(rules(above)).toEqual(["guideline_check"]);
    expect(above.findings.map((f) => `${f.severity} ${f.table} ${f.key}`)).toEqual([
      "error insurer_own_damage_overrides private-car/A",
    ]);
    expect(above.ok).toBe(false);
    expect(validateInsurerOverride(card({ od: at("90") }), GUIDELINE, BASE).findings).toEqual([]);
    expect(validateInsurerOverride(card({ od: at("0") }), GUIDELINE, BASE).findings).toEqual([]);
  });

  it("an OD rate outside the own_damage_rate bounds is an error", () => {
    const report = validateInsurerOverride(
      card({ od: [{ vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "100.001" }] }),
      GUIDELINE,
      BASE,
    );
    expect(rules(report)).toEqual(["guideline_check"]);
    expect(report.ok).toBe(false);
  });

  it("an OD row that matches no cell of the base card is an error", () => {
    const report = validateInsurerOverride(
      card({ od: [{ vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "above10", bandCode: "-", mode: "rate_percent", value: "2" }] }),
      GUIDELINE,
      BASE,
    );
    expect(rules(report)).toEqual(["od_row_matches"]);
    expect(report.findings.map((f) => `${f.severity} ${f.table} ${f.key}`)).toEqual([
      "error insurer_own_damage_overrides private-car/A/-/-/above10/-",
    ]);
    expect(report.ok).toBe(false);
  });

  it("two wildcard rows that match the same cell with equal specificity are an error", () => {
    const report = validateInsurerOverride(
      card({
        od: [
          { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "2" },
          { vehicleClass: "private-car", zone: "-", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "1", mode: "rate_percent", value: "3" },
        ],
      }),
      GUIDELINE,
      BASE,
    );
    expect(rules(report)).toEqual(["od_row_tie"]);
    expect(report.findings.every((f) => f.severity === "error")).toBe(true);
    // Only the zone A band 1 cell is matched by both rows.
    expect(report.findings.every((f) => f.key.startsWith("private-car/A/") && f.key.endsWith("/upto5/1"))).toBe(true);
    expect(report.ok).toBe(false);
  });

  it("a more specific row over a wildcard row is not a tie", () => {
    const report = validateInsurerOverride(
      card({
        od: [
          { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "2" },
          { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "1", mode: "rate_percent", value: "3" },
        ],
      }),
      GUIDELINE,
      BASE,
    );
    expect(report.findings).toEqual([]);
  });

  it("a parameter key the engine never reads is a warning, not an error", () => {
    const report = validateInsurerOverride(
      card({ params: [{ vehicleClass: "*", parameterKey: "t_unread", value: "1", unit: "count" }] }),
      GUIDELINE,
      BASE,
    );
    expect(rules(report)).toEqual(["parameter_read"]);
    expect(report.findings.map((f) => `${f.severity} ${f.table} ${f.key}`)).toEqual([
      "warning insurer_parameter_overrides */t_unread",
    ]);
    expect(report.ok).toBe(true);
  });
});
