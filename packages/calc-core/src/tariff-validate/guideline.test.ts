// CC-11 tariff-validate: the guideline rules (specs/15 "## CC-11" behaviour — guideline; Tests: "one fixture per
// rule that trips exactly that rule").
import { describe, expect, it } from "vitest";
import { parseGuideline } from "../guideline/index.js";
import type { DisclosureRule, OverrideRule, RegulatoryGuideline } from "../guideline/index.js";
import { validateGuideline } from "./index.js";
import type { ValidationReport } from "./index.js";

const OVERRIDE_RULES = [
  { vehicleClass: "*", targetKind: "third_party_amount", targetKey: "*", mutability: "locked" },
  { vehicleClass: "*", targetKind: "tax_rule", targetKey: "*", mutability: "locked" },
  { vehicleClass: "*", targetKind: "own_damage_rate", targetKey: "*", mutability: "bounded", min: "0.000", max: "100.000" },
  { vehicleClass: "*", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded", min: "0.000", max: "90.000" },
  { vehicleClass: "*", targetKind: "parameter", targetKey: "*", mutability: "overridable" },
  { vehicleClass: "*", targetKind: "capability", targetKey: "zero_dep", mutability: "locked", max: "0.000" },
];

const DISCLOSURE_RULES = [
  { vehicleClass: "*", premiumLineCode: "*", sectionCode: "od", sectionLabel: "A. Own Damage", sortOrder: 1, isMandatory: false, isOptionFormRequired: false },
  { vehicleClass: "*", premiumLineCode: "basic_third_party", sectionCode: "tp", sectionLabel: "B. Liability", sortOrder: 2, isMandatory: true, isOptionFormRequired: false },
  { vehicleClass: "*", premiumLineCode: "cpa", sectionCode: "tp", sectionLabel: "B. Liability", sortOrder: 2, isMandatory: true, isOptionFormRequired: false },
];

function guideline(change: { overrideRules?: unknown[]; disclosureRules?: unknown[] } = {}): RegulatoryGuideline {
  return parseGuideline({
    guidelineCode: "T-GUIDE",
    validFrom: "2022-06-01",
    checksum: "-",
    overrideRules: change.overrideRules ?? OVERRIDE_RULES,
    disclosureRules: change.disclosureRules ?? DISCLOSURE_RULES,
  });
}

function rules(report: ValidationReport): string[] {
  return [...new Set(report.findings.map((f) => f.rule))].sort();
}

function keys(report: ValidationReport): string[] {
  return report.findings.map((f) => `${f.table} ${f.key}`);
}

describe("CC-11 validateGuideline", () => {
  it("a minimal valid guideline passes with zero findings", () => {
    const report = validateGuideline(guideline());
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(Object.isFrozen(report)).toBe(true);
  });

  it("bounded with neither min nor max is an error", () => {
    const report = validateGuideline(
      guideline({ overrideRules: [...OVERRIDE_RULES, { vehicleClass: "*", targetKind: "parameter", targetKey: "addons.zero_dep", mutability: "bounded" }] }),
    );
    expect(rules(report)).toEqual(["bounded_has_bound"]);
    expect(report.findings.every((f) => f.severity === "error")).toBe(true);
    expect(keys(report)).toEqual(["guideline_override_rules */parameter/addons.zero_dep"]);
    expect(report.ok).toBe(false);
  });

  it("bounded with min above max is an error; min equal to max is not", () => {
    const report = validateGuideline(
      guideline({
        overrideRules: [
          ...OVERRIDE_RULES,
          { vehicleClass: "private-car", targetKind: "od_discount_percent", targetKey: "A", mutability: "bounded", min: "50.000", max: "10.000" },
          { vehicleClass: "private-car", targetKind: "od_discount_percent", targetKey: "B", mutability: "bounded", min: "10.000", max: "10.000" },
        ],
      }),
    );
    expect(rules(report)).toEqual(["bounded_has_bound"]);
    expect(keys(report)).toEqual(["guideline_override_rules private-car/od_discount_percent/A"]);
    expect(report.ok).toBe(false);
  });

  it("a bounded rule with only one bound is valid", () => {
    const report = validateGuideline(
      guideline({
        overrideRules: [
          ...OVERRIDE_RULES,
          { vehicleClass: "two-wheeler", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded", max: "50.000" },
          { vehicleClass: "two-wheeler", targetKind: "own_damage_rate", targetKey: "*", mutability: "bounded", min: "1.000" },
        ],
      }),
    );
    expect(report.findings).toEqual([]);
  });

  it("no ('*','*') disclosure rule is an error", () => {
    const report = validateGuideline(
      guideline({ disclosureRules: DISCLOSURE_RULES.filter((r) => r.premiumLineCode !== "*") }),
    );
    expect(rules(report)).toEqual(["disclosure_default"]);
    expect(report.findings.every((f) => f.severity === "error")).toBe(true);
    expect(report.ok).toBe(false);
  });

  it("disclosure rules of one section code that disagree on label, sort order or a flag are an error", () => {
    const variants: Array<Partial<DisclosureRule>> = [
      { sectionLabel: "B. Third Party" },
      { sortOrder: 3 },
      { isMandatory: false },
      { isOptionFormRequired: true },
    ];
    for (const change of variants) {
      const report = validateGuideline(
        guideline({
          disclosureRules: [
            ...DISCLOSURE_RULES,
            { vehicleClass: "*", premiumLineCode: "imt46", sectionCode: "tp", sectionLabel: "B. Liability", sortOrder: 2, isMandatory: true, isOptionFormRequired: false, ...change },
          ],
        }),
      );
      expect(rules(report)).toEqual(["disclosure_section_consistent"]);
      expect(report.findings.every((f) => f.severity === "error")).toBe(true);
      expect(report.ok).toBe(false);
    }
  });

  it("a capability rule naming a capability key CC-05 does not define is an error", () => {
    const report = validateGuideline(
      guideline({ overrideRules: [...OVERRIDE_RULES, { vehicleClass: "*", targetKind: "capability", targetKey: "t_unknown", mutability: "locked", max: "0.000" }] }),
    );
    expect(rules(report)).toEqual(["capability_known"]);
    expect(keys(report)).toEqual(["guideline_override_rules */capability/t_unknown"]);
    expect(report.ok).toBe(false);
  });

  it("third_party_amount or tax_rule not locked is a warning, not an error", () => {
    const loosened: OverrideRule[] = guideline().overrideRules.map((r): OverrideRule =>
      r.targetKind === "third_party_amount"
        ? { ...r, mutability: "overridable" }
        : r.targetKind === "tax_rule"
          ? { ...r, mutability: "bounded", min: "0.000", max: "28.000" }
          : r,
    );
    const report = validateGuideline({ ...guideline(), overrideRules: loosened });
    expect(rules(report)).toEqual(["statutory_locked"]);
    expect(report.findings.every((f) => f.severity === "warning")).toBe(true);
    expect(keys(report).sort()).toEqual([
      "guideline_override_rules */tax_rule/*",
      "guideline_override_rules */third_party_amount/*",
    ]);
    expect(report.ok).toBe(true);
  });
});
