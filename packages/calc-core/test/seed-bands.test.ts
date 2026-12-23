// CC-03 band rule on the seeded cards (specs/15 "## CC-03" behaviour 2 and Tests; doc 03 §7; specs/11 §3 M-4).
//
// src/tariff/lookup.test.ts proves the rule on a card written in the test. This file proves it on the cards the
// engine actually prices with: RC-2022-23 built from specs/reference/tariff-2022-23-seed.json and the cards of
// the rate-card timeline, as the seed runner builds them. A seed edge left in the old [lower, upper) form (7501,
// 12001, ...) puts the edge value one band too low here, which the synthetic card cannot show.
import { describe, expect, it } from "vitest";
import { resolveAgeSlab, resolveBand } from "../src/index.js";
import type { VehicleAge, VehicleClass } from "../src/index.js";
import { RATE_CARDS } from "./fixtures/tariff.js";

type MeasuredKind = "engine_capacity" | "power_output" | "gross_vehicle_weight";

// Every edge named in the LLD Tests, plus the remaining weight edges, from the band table of doc 03 §7.
const EDGES: Array<[VehicleClass, MeasuredKind, string, string]> = [
  ["two-wheeler", "engine_capacity", "75", "1"],
  ["two-wheeler", "engine_capacity", "76", "2"],
  ["two-wheeler", "engine_capacity", "150", "2"],
  ["two-wheeler", "engine_capacity", "151", "3"],
  ["two-wheeler", "engine_capacity", "350", "3"],
  ["two-wheeler", "engine_capacity", "351", "4"],
  ["private-car", "engine_capacity", "1000", "1"],
  ["private-car", "engine_capacity", "1001", "2"],
  ["private-car", "engine_capacity", "1500", "2"],
  ["private-car", "engine_capacity", "1501", "3"],
  ["two-wheeler", "power_output", "3", "1"],
  ["two-wheeler", "power_output", "3.001", "2"],
  ["private-car", "power_output", "30", "1"],
  ["private-car", "power_output", "30.001", "2"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "7500", "0"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "7501", "1"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "12000", "1"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "12001", "2"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "20000", "2"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "20001", "3"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "40000", "3"],
  ["gcv-four-wheeler", "gross_vehicle_weight", "40001", "4"],
];

// Age 5 vs 6 and 7 vs 8 per class group (whole years, lower <= years < upper).
const AGES: Array<[VehicleClass, VehicleAge, string]> = [
  ["private-car", 5, "upto5"],
  ["private-car", 6, "5to10"],
  ["gcv-four-wheeler", 5, "upto5"],
  ["gcv-four-wheeler", 6, "5to7"],
  ["gcv-four-wheeler", 7, "5to7"],
  ["gcv-four-wheeler", 8, "above7"],
];

describe("seeded rate cards follow the band rule of M-4", () => {
  it("the fixtures hold the seeded cards", () => {
    expect(RATE_CARDS.map((c) => c.rateCardCode)).toContain("RC-2022-23");
  });

  for (const card of RATE_CARDS) {
    for (const [cls, kind, value, band] of EDGES) {
      it(`${card.rateCardCode}: ${cls} ${kind} ${value} is band ${band}`, () => {
        expect(resolveBand(card, cls, kind, value)).toBe(band);
      });
    }
    for (const [cls, age, slab] of AGES) {
      it(`${card.rateCardCode}: ${cls} age ${age} is slab ${slab}`, () => {
        expect(resolveAgeSlab(card, cls, age)).toBe(slab);
      });
    }
  }
});
