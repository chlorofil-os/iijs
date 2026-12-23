// CC-04 guideline: unit tests of the LLD "Tests" list (specs/15 "## CC-04"): each mutability, bound edges
// inclusive, lookup order, wildcard OD row precedence, base fallback sets `base_tariff`, capability switched off
// by a guideline. The seeded disclosure mappings by date are in test/guideline-disclosure.test.ts (they read the
// seed file, which needs node APIs this folder's tsconfig does not load).
import { describe, expect, it } from "vitest";
import { Percent } from "../domain/index.js";
import { MissingTariffError, TariffFormatError } from "../tariff/index.js";
import {
  GuidelineViolationError,
  checkOverride,
  checkOverrideCard,
  findOverrideRule,
  isCapabilityAllowed,
  mergeParameters,
  parseGuideline,
  parseInsurerOverride,
  resolveDisclosureSection,
  resolveOwnDamageRate,
} from "./index.js";
import type { OdCellKey } from "./index.js";

const disclosure = (vehicleClass: string, premiumLineCode: string, sectionCode: string, sortOrder: number) => ({
  vehicleClass,
  premiumLineCode,
  sectionCode,
  sectionLabel: `label ${sectionCode}`,
  sortOrder,
  isMandatory: false,
  isOptionFormRequired: false,
});

const GUIDELINE_DOC = {
  guidelineCode: "T-GUIDE",
  validFrom: "2026-01-01",
  validTo: null,
  checksum: "-",
  overrideRules: [
    { vehicleClass: "*", targetKind: "third_party_amount", targetKey: "*", mutability: "locked" },
    { vehicleClass: "*", targetKind: "tax_rule", targetKey: "*", mutability: "locked" },
    { vehicleClass: "*", targetKind: "parameter", targetKey: "cpa_amount", mutability: "locked" },
    { vehicleClass: "*", targetKind: "parameter", targetKey: "*", mutability: "overridable" },
    { vehicleClass: "*", targetKind: "parameter", targetKey: "ncb_slab", mutability: "bounded", min: "0", max: "50" },
    { vehicleClass: "private-car", targetKind: "parameter", targetKey: "*", mutability: "bounded", min: "1", max: "2" },
    {
      vehicleClass: "private-car",
      targetKind: "parameter",
      targetKey: "zero_dep_percent",
      mutability: "bounded",
      min: "10",
      max: "20",
    },
    { vehicleClass: "*", targetKind: "own_damage_rate", targetKey: "*", mutability: "bounded", min: "0", max: "100" },
    { vehicleClass: "private-car", targetKind: "own_damage_rate", targetKey: "A", mutability: "bounded", min: "2.5", max: "4" },
    { vehicleClass: "*", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded", min: "0", max: "60" },
    { vehicleClass: "*", targetKind: "capability", targetKey: "imt23", mutability: "locked", max: "0" },
    { vehicleClass: "private-car", targetKind: "capability", targetKey: "ll_employees", mutability: "bounded", min: "0", max: "2" },
    { vehicleClass: "*", targetKind: "capability", targetKey: "geo_extension", mutability: "locked" },
  ],
  disclosureRules: [
    disclosure("*", "*", "any-any", 1),
    disclosure("*", "basic_third_party", "any-line", 2),
    disclosure("private-car", "*", "class-any", 3),
    disclosure("private-car", "basic_third_party", "class-line", 4),
  ],
};

const g = parseGuideline(GUIDELINE_DOC);

const cardDoc = (ownDamageOverrides: unknown[], parameterOverrides: unknown[] = []) => ({
  overrideCode: "T-CARD",
  insurerId: "insurer-1",
  guidelineCode: "T-GUIDE",
  validFrom: "2026-01-01",
  checksum: "-",
  ownDamageOverrides,
  parameterOverrides,
});

const odRow = (dims: Partial<Record<"zone" | "powertrain" | "subclass" | "ageSlab" | "bandCode", string>>, mode: string, value: string) => ({
  vehicleClass: "private-car",
  zone: "-",
  powertrain: "-",
  subclass: "-",
  ageSlab: "-",
  bandCode: "-",
  ...dims,
  mode,
  value,
});

const CELL: OdCellKey = {
  cls: "private-car",
  zone: "A",
  powertrain: "non_electric",
  subclass: "-",
  ageSlab: "0-5",
  band: "1",
};

describe("findOverrideRule lookup order", () => {
  it("prefers (class, key), then (class, '*'), then ('*', key), then ('*', '*') within the kind", () => {
    expect(findOverrideRule(g, "private-car", "parameter", "zero_dep_percent")).toMatchObject({
      vehicleClass: "private-car",
      targetKey: "zero_dep_percent",
    });
    // (class, '*') wins over ('*', key) and ('*', '*').
    expect(findOverrideRule(g, "private-car", "parameter", "ncb_slab")).toMatchObject({
      vehicleClass: "private-car",
      targetKey: "*",
    });
    // ('*', key) wins over ('*', '*') for a class with no rule of its own.
    expect(findOverrideRule(g, "two-wheeler", "parameter", "ncb_slab")).toMatchObject({
      vehicleClass: "*",
      targetKey: "ncb_slab",
      mutability: "bounded",
    });
    expect(findOverrideRule(g, "two-wheeler", "parameter", "imt23_percent")).toMatchObject({
      vehicleClass: "*",
      targetKey: "*",
      mutability: "overridable",
    });
  });

  it("stays within the kind", () => {
    // A ('*','*') parameter rule is overridable; it does not apply to a tax rule.
    expect(findOverrideRule(g, "private-car", "tax_rule", "gst").mutability).toBe("locked");
  });

  it("fails closed: no rule found means locked", () => {
    const empty = parseGuideline({ ...GUIDELINE_DOC, overrideRules: [] });
    expect(findOverrideRule(empty, "private-car", "parameter", "anything").mutability).toBe("locked");
    expect(checkOverride(empty, "private-car", "parameter", "anything", "1.000")).not.toBeNull();
  });
});

describe("checkOverride mutability", () => {
  it("locked: any override is a violation", () => {
    const violation = checkOverride(g, "private-car", "third_party_amount", "*", "0.000");
    expect(violation).toMatchObject({ targetKind: "third_party_amount", mutability: "locked" });
    expect(checkOverride(g, "two-wheeler", "tax_rule", "gst_18", "18.000")).not.toBeNull();
    expect(checkOverride(g, "two-wheeler", "parameter", "cpa_amount", "375.000")).not.toBeNull();
  });

  it("bounded: inside and both edges pass (inclusive), outside fails with the bound", () => {
    expect(checkOverride(g, "two-wheeler", "parameter", "ncb_slab", "0")).toBeNull();
    expect(checkOverride(g, "two-wheeler", "parameter", "ncb_slab", "25")).toBeNull();
    expect(checkOverride(g, "two-wheeler", "parameter", "ncb_slab", "50.000")).toBeNull();
    expect(checkOverride(g, "two-wheeler", "parameter", "ncb_slab", "50.001")).toMatchObject({
      mutability: "bounded",
      min: "0.000",
      max: "50.000",
    });
    expect(checkOverride(g, "two-wheeler", "parameter", "ncb_slab", "-0.001")).not.toBeNull();
    expect(checkOverride(g, "private-car", "own_damage_rate", "A", "2.500")).toBeNull();
    expect(checkOverride(g, "private-car", "own_damage_rate", "A", "4")).toBeNull();
    expect(checkOverride(g, "private-car", "own_damage_rate", "A", "2.499")).not.toBeNull();
    expect(checkOverride(g, "private-car", "own_damage_rate", "A", "4.001")).not.toBeNull();
  });

  it("bounded: a missing bound is open", () => {
    const open = parseGuideline({
      ...GUIDELINE_DOC,
      overrideRules: [
        { vehicleClass: "*", targetKind: "parameter", targetKey: "low", mutability: "bounded", min: "5" },
        { vehicleClass: "*", targetKind: "parameter", targetKey: "high", mutability: "bounded", max: "5" },
      ],
    });
    expect(checkOverride(open, "private-car", "parameter", "low", "999999")).toBeNull();
    expect(checkOverride(open, "private-car", "parameter", "low", "4.999")).not.toBeNull();
    expect(checkOverride(open, "private-car", "parameter", "high", "-999999")).toBeNull();
    expect(checkOverride(open, "private-car", "parameter", "high", "5.001")).not.toBeNull();
  });

  it("overridable: accepted", () => {
    expect(checkOverride(g, "two-wheeler", "parameter", "imt23_percent", "999.000")).toBeNull();
  });
});

describe("checkOverrideCard", () => {
  it("returns every OD and parameter row that breaks the guideline, empty when all pass", () => {
    const ok = parseInsurerOverride(
      cardDoc([odRow({ zone: "A" }, "rate_percent", "3.000")], [
        { vehicleClass: "two-wheeler", parameterKey: "ncb_slab", value: "20", unit: "percent" },
      ]),
    );
    expect(checkOverrideCard(g, ok)).toEqual([]);

    const bad = parseInsurerOverride(
      cardDoc(
        [odRow({ zone: "A" }, "rate_percent", "5.000"), odRow({ zone: "B" }, "discount_percent", "61")],
        [{ vehicleClass: "two-wheeler", parameterKey: "cpa_amount", value: "100", unit: "rupees" }],
      ),
    );
    const violations = checkOverrideCard(g, bad);
    expect(violations.map((v) => [v.targetKind, v.targetKey])).toEqual([
      ["own_damage_rate", "A"],
      ["od_discount_percent", "B"],
      ["parameter", "cpa_amount"],
    ]);
  });
});

describe("resolveOwnDamageRate", () => {
  const base = Percent.of("3.283");

  it("no card, or no matching row, gives the base rate with source base_tariff", () => {
    expect(resolveOwnDamageRate(base, CELL, g)).toEqual({ rate: base, source: "base_tariff" });
    const other = parseInsurerOverride(cardDoc([odRow({ zone: "B" }, "rate_percent", "3.000")]));
    const result = resolveOwnDamageRate(base, CELL, g, other);
    expect(result.source).toBe("base_tariff");
    expect(result.rate.toString()).toBe("3.283");
  });

  it("rate_percent replaces the base rate", () => {
    const card = parseInsurerOverride(cardDoc([odRow({ zone: "A", ageSlab: "0-5" }, "rate_percent", "3.100")]));
    const result = resolveOwnDamageRate(base, CELL, g, card);
    expect(result.source).toBe("insurer_override");
    expect(result.rate.toString()).toBe("3.100");
  });

  it("discount_percent gives base x (1 - d/100) at 3 dp HALF_UP", () => {
    // 3.283 x 0.9 = 2.9547 -> 2.955
    const card = parseInsurerOverride(cardDoc([odRow({}, "discount_percent", "10")]));
    expect(resolveOwnDamageRate(base, CELL, g, card).rate.toString()).toBe("2.955");
    // 3.283 x 0.5 = 1.6415 -> 1.642 (a half rounds up)
    const half = parseInsurerOverride(cardDoc([odRow({}, "discount_percent", "50")]));
    expect(resolveOwnDamageRate(base, CELL, g, half).rate.toString()).toBe("1.642");
  });

  it("an exact row wins over wildcard rows; more non-wildcard dimensions win", () => {
    const card = parseInsurerOverride(
      cardDoc([
        odRow({}, "rate_percent", "3.900"),
        odRow({ zone: "A" }, "rate_percent", "3.800"),
        odRow({ zone: "A", powertrain: "non_electric" }, "rate_percent", "3.700"),
        odRow(
          { zone: "A", powertrain: "non_electric", ageSlab: "0-5", bandCode: "1" },
          "rate_percent",
          "3.600",
        ),
      ]),
    );
    expect(resolveOwnDamageRate(base, CELL, g, card).rate.toString()).toBe("3.600");
    // A cell in another band: the exact row no longer matches, the zone + powertrain row wins.
    expect(resolveOwnDamageRate(base, { ...CELL, band: "2" }, g, card).rate.toString()).toBe("3.700");
    // Another powertrain: the zone-only row wins.
    expect(resolveOwnDamageRate(base, { ...CELL, powertrain: "electric", band: "2" }, g, card).rate.toString()).toBe(
      "3.800",
    );
    // Another zone: only the all-wildcard row matches (checked under zone B, which falls to the ('*','*') rule).
    expect(resolveOwnDamageRate(base, { ...CELL, zone: "B" }, g, card).rate.toString()).toBe("3.900");
  });

  it("a tie between equally specific wildcard rows is a card error", () => {
    const card = parseInsurerOverride(
      cardDoc([odRow({ zone: "A" }, "rate_percent", "3.000"), odRow({ bandCode: "1" }, "rate_percent", "3.100")]),
    );
    expect(() => resolveOwnDamageRate(base, CELL, g, card)).toThrow(TariffFormatError);
  });

  it("throws GuidelineViolationError for a row outside its rule (runtime check)", () => {
    const card = parseInsurerOverride(cardDoc([odRow({ zone: "A" }, "rate_percent", "4.500")]));
    expect(() => resolveOwnDamageRate(base, CELL, g, card)).toThrow(GuidelineViolationError);
    try {
      resolveOwnDamageRate(base, CELL, g, card);
    } catch (error) {
      expect(error).toMatchObject({
        code: "guideline_violation",
        targetKind: "own_damage_rate",
        targetKey: "A",
        min: "2.500",
        max: "4.000",
      });
    }
    const discount = parseInsurerOverride(cardDoc([odRow({ zone: "A" }, "discount_percent", "60.001")]));
    expect(() => resolveOwnDamageRate(base, CELL, g, discount)).toThrow(GuidelineViolationError);
  });

  it("checks a wildcard-zone row against the rule of the cell's zone, not the '*' rule", () => {
    // ('private-car', own_damage_rate, 'A') is bounded [2.5, 4]; ('*', own_damage_rate, '*') is [0, 100].
    const card = parseInsurerOverride(cardDoc([odRow({}, "rate_percent", "4.500")]));
    expect(() => resolveOwnDamageRate(base, CELL, g, card)).toThrow(GuidelineViolationError);
    try {
      resolveOwnDamageRate(base, CELL, g, card);
    } catch (error) {
      expect(error).toMatchObject({ targetKind: "own_damage_rate", targetKey: "A", min: "2.500", max: "4.000" });
    }
    // The same row prices a zone-B cell, where only the ('*','*') rule applies.
    expect(resolveOwnDamageRate(base, { ...CELL, zone: "B" }, g, card).rate.toString()).toBe("4.500");

    // The same holds for discount rows: a zone-A discount rule narrower than the '*' rule binds a "-" row.
    const zoned = parseGuideline({
      ...GUIDELINE_DOC,
      overrideRules: [
        ...GUIDELINE_DOC.overrideRules,
        { vehicleClass: "private-car", targetKind: "od_discount_percent", targetKey: "A", mutability: "bounded", min: "0", max: "20" },
      ],
    });
    const discount = parseInsurerOverride(cardDoc([odRow({}, "discount_percent", "30")]));
    expect(() => resolveOwnDamageRate(base, CELL, zoned, discount)).toThrow(GuidelineViolationError);
    expect(resolveOwnDamageRate(base, { ...CELL, zone: "B" }, zoned, discount).source).toBe("insurer_override");
  });
});

describe("mergeParameters", () => {
  it("returns the class rows (and '*' rows) that pass the parameter rule; none without a card", () => {
    expect(mergeParameters(g, "two-wheeler")).toEqual([]);
    const card = parseInsurerOverride(
      cardDoc([], [
        { vehicleClass: "two-wheeler", parameterKey: "ncb_slab", value: "20", unit: "percent" },
        { vehicleClass: "*", parameterKey: "imt23_percent", value: "15", unit: "percent" },
        { vehicleClass: "private-car", parameterKey: "zero_dep_percent", value: "15", unit: "percent" },
      ]),
    );
    expect(mergeParameters(g, "two-wheeler", card).map((p) => [p.parameterKey, p.value])).toEqual([
      ["ncb_slab", "20.000"],
      ["imt23_percent", "15.000"],
    ]);
  });

  it("refuses a row a locked rule covers (the mandatory owner-driver PA amount)", () => {
    const card = parseInsurerOverride(
      cardDoc([], [{ vehicleClass: "two-wheeler", parameterKey: "cpa_amount", value: "0", unit: "rupees" }]),
    );
    expect(() => mergeParameters(g, "two-wheeler", card)).toThrow(GuidelineViolationError);
  });
});

describe("isCapabilityAllowed", () => {
  it("a locked rule with max = 0 switches a capability off", () => {
    expect(isCapabilityAllowed(g, "private-car", "imt23")).toBe(false);
    expect(isCapabilityAllowed(g, "two-wheeler", "imt23")).toBe(false);
  });

  it("no rule, a bounded rule with a positive max, or a locked rule without max leaves it as CC-05 defines it", () => {
    expect(isCapabilityAllowed(g, "private-car", "zero_dep")).toBe(true);
    expect(isCapabilityAllowed(g, "private-car", "ll_employees")).toBe(true);
    expect(isCapabilityAllowed(g, "private-car", "geo_extension")).toBe(true);
  });
});

describe("resolveDisclosureSection lookup order", () => {
  it("(class, line), then (class, '*'), then ('*', line), then ('*', '*')", () => {
    expect(resolveDisclosureSection(g, "private-car", "basic_third_party").sectionCode).toBe("class-line");
    expect(resolveDisclosureSection(g, "private-car", "basic_od").sectionCode).toBe("class-any");
    expect(resolveDisclosureSection(g, "two-wheeler", "basic_third_party").sectionCode).toBe("any-line");
    expect(resolveDisclosureSection(g, "two-wheeler", "basic_od").sectionCode).toBe("any-any");
  });

  it("throws MissingTariffError when no rule resolves", () => {
    const bare = parseGuideline({ ...GUIDELINE_DOC, disclosureRules: [disclosure("private-car", "*", "x", 1)] });
    expect(() => resolveDisclosureSection(bare, "two-wheeler", "basic_od")).toThrow(MissingTariffError);
  });
});

describe("parse", () => {
  it("refuses a malformed guideline or card with TariffFormatError", () => {
    expect(() => parseGuideline("{")).toThrow(TariffFormatError);
    expect(() =>
      parseGuideline({ ...GUIDELINE_DOC, overrideRules: [{ ...GUIDELINE_DOC.overrideRules[0], mutability: "soft" }] }),
    ).toThrow(TariffFormatError);
    expect(() => parseInsurerOverride(cardDoc([odRow({}, "rate_percent", "1.2345")]))).toThrow(TariffFormatError);
  });
});
