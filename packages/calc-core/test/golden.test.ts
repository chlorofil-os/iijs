// CC-13 golden and rule vectors (specs/15 "## CC-13" behaviour 1 to 3; doc 10 §2, §5; NFR-1).
// Each vector is priced on the bundle in force on its as-of date, as the server selects it, and asserts every
// line amount and every total. A vector is changed only together with a hand check recorded in the commit.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CalcError, calculate, resolveBand, serialise } from "../src/index.js";
import type { IsoDate, QuoteRequest, VehicleClass } from "../src/index.js";
import { bundleOn, guideline, rateCard } from "./fixtures/tariff.js";
import { linesOf, loadVectors, totalsRecord } from "./fixtures/vector.js";

const MONEY = /^-?\d+\.\d{2}$/;
const vectors = loadVectors();

interface RuleCases {
  band_edges: Array<{
    vehicle_class: VehicleClass;
    band_kind: "engine_capacity" | "power_output";
    value: string;
    band: string;
  }>;
  tariff_missing: { as_of: IsoDate; rate_card: string; guideline: string; request: QuoteRequest };
}

const rules = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/rule-cases.json", import.meta.url)), "utf8"),
) as RuleCases;

describe("golden and rule vectors", () => {
  it("holds G1 to G4, G1b and G3b and the rule vectors of doc 10 §5", () => {
    const ids = vectors.map((v) => v.id);
    for (const id of ["G1", "G2", "G3", "G4", "G1b", "G3b"]) expect(ids).toContain(id);
    expect(ids.filter((id) => id.startsWith("R-")).length).toBeGreaterThan(0);
  });

  for (const v of vectors) {
    it(`${v.id}: every line and every total`, () => {
      // Fixture format: amounts are 2 dp decimal strings, never numbers.
      for (const line of v.expected.lines) expect(line.amount).toMatch(MONEY);
      for (const amount of Object.values(v.expected.totals)) expect(amount).toMatch(MONEY);

      const result = serialise(calculate(v.request, bundleOn(v.as_of), { asOf: v.as_of, rounding: v.rounding }));

      expect(result.meta.rate_card).toBe(v.rate_card);
      expect(result.meta.as_of).toBe(v.as_of);
      expect(result.meta.rounding).toBe(v.rounding);
      expect(linesOf(result)).toEqual(v.expected.lines);
      expect(totalsRecord(result.totals)).toEqual(v.expected.totals);
    });
  }
});

describe("rule cases that are not a priced request", () => {
  it("card selection: the same request uses three different cards over time", () => {
    const g2 = vectors.filter((v) => v.request.vehicle_class === "private-car" && /^(G2|R-card-)/.test(v.id));
    expect(new Set(g2.map((v) => v.rate_card)).size).toBe(3);
  });

  it("card selection: a date before 2022-06-01 is tariff_missing, never a figure", () => {
    const c = rules.tariff_missing;
    let error: unknown;
    try {
      calculate(c.request, { rateCard: rateCard(c.rate_card), guideline: guideline(c.guideline) }, { asOf: c.as_of });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(CalcError);
    expect((error as CalcError).code).toBe("tariff_missing");
  });

  // The request carries the band number; the band of a measured cc or kW is a card lookup (CC-03).
  for (const edge of rules.band_edges) {
    it(`band edges: ${edge.value} (${edge.band_kind}) of ${edge.vehicle_class} is band ${edge.band}`, () => {
      expect(resolveBand(rateCard("RC-2022-23"), edge.vehicle_class, edge.band_kind, edge.value)).toBe(edge.band);
    });
  }
});
