// CC-04 guideline: the seeded disclosure mapping by date (specs/15 "## CC-04" Tests: four-layer mapping for a
// private car as-of 2026-12-15, two-section mapping for the same car as-of 2026-12-14 and for a passenger
// three-wheeler on any date; behaviour 7). The guidelines are the seed file as the fixtures build it
// (apps/api/db/seeds/guidelines.json), so the test follows the seed rows, not a copy.
import { describe, expect, it } from "vitest";
import { checkOverride, compareIsoDate, parseIsoDate, resolveDisclosureSection } from "../src/index.js";
import type { RegulatoryGuideline, VehicleClass } from "../src/index.js";
import { GUIDELINES } from "./fixtures/tariff.js";

/** The guideline in force on a date: [validFrom, validTo). */
function guidelineOn(date: string): RegulatoryGuideline {
  const asOf = parseIsoDate(date);
  const found = GUIDELINES.filter(
    (g) => compareIsoDate(g.validFrom, asOf) <= 0 && (g.validTo === undefined || compareIsoDate(asOf, g.validTo) < 0),
  );
  expect(found, `one guideline in force on ${date}`).toHaveLength(1);
  return found[0] as RegulatoryGuideline;
}

function sections(date: string, cls: VehicleClass, lines: readonly string[]): Record<string, string> {
  const g = guidelineOn(date);
  return Object.fromEntries(lines.map((line) => [line, resolveDisclosureSection(g, cls, line).sectionCode]));
}

const LINES = ["basic_od", "ncb", "zero_dep", "basic_third_party", "passenger_cover", "paid_driver", "cpa"] as const;

const TWO_SECTIONS = {
  basic_od: "od",
  ncb: "od",
  zero_dep: "od",
  basic_third_party: "tp",
  passenger_cover: "tp",
  paid_driver: "tp",
  cpa: "tp",
};

describe("seeded disclosure sections by date", () => {
  it("a private car as-of 2026-12-15 maps to the four-layer sections", () => {
    expect(guidelineOn("2026-12-15").guidelineCode).toBe("IRDAI-2026-4LAYER");
    expect(sections("2026-12-15", "private-car", LINES)).toEqual({
      basic_od: "section_4_od",
      ncb: "section_4_od",
      zero_dep: "section_4_od",
      basic_third_party: "section_1_tp",
      passenger_cover: "section_2_occupant_ll",
      paid_driver: "section_2_occupant_ll",
      cpa: "section_3_pa",
    });
  });

  it("the same private car as-of 2026-12-14 maps to the two sections od / tp", () => {
    expect(guidelineOn("2026-12-14").guidelineCode).toBe("IRDAI-BASE-2022");
    expect(sections("2026-12-14", "private-car", LINES)).toEqual(TWO_SECTIONS);
  });

  it("a passenger three-wheeler maps to the two sections on any date", () => {
    for (const date of ["2022-06-01", "2024-03-31", "2026-12-14", "2026-12-15", "2027-06-30"]) {
      expect(sections(date, "pcv-three-wheeler", LINES), date).toEqual(TWO_SECTIONS);
    }
  });
});

describe("seeded guidelines lock the statutory items (behaviour 3)", () => {
  it("third_party_amount, tax_rule and the owner-driver PA amount are locked in every seeded guideline", () => {
    for (const g of GUIDELINES) {
      for (const cls of ["two-wheeler", "private-car", "pcv-three-wheeler"] as const) {
        expect(checkOverride(g, cls, "third_party_amount", "*", "0.000"), g.guidelineCode).not.toBeNull();
        expect(checkOverride(g, cls, "tax_rule", "*", "18.000"), g.guidelineCode).not.toBeNull();
        expect(checkOverride(g, cls, "parameter", "cpa_amount", "375.000"), g.guidelineCode).not.toBeNull();
      }
    }
  });
});
