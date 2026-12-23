// CC-11 tariff-validate: the rate-card rules (specs/15 "## CC-11" Tests: "a minimal valid card passes with zero
// findings; one fixture per rule that trips exactly that rule; the seed as it stands yields no error and the
// expected warnings"; doc 03 §10; doc 09 §2).
//
// This suite lives in test/ and not in src/tariff-validate/ because a valid card must satisfy every class of
// CC-05, and the only complete grid is the seed card, which test/fixtures/tariff.ts reads with node:fs (the src
// typecheck has no node types).
// (confirm) The "minimal valid card" is the seed card RC-2022-23 with one OD rate and one TP amount in every cell
// and no review flag: the smallest change that removes every warning cause (monotonicity, zone order, EV order,
// review flags) while keeping every cell the capabilities require. The specs do not define the minimal card.
import { describe, expect, it } from "vitest";
import { Money, Percent, validateRateCard } from "../src/index.js";
import type { Finding, OwnDamageRate, RateCard, ThirdPartyAmount, ValidationReport } from "../src/index.js";
import { rateCard } from "./fixtures/tariff.js";

const SEED = rateCard("RC-2022-23");

const FLAT_RATE = "1.000";
const FLAT_AMOUNT = "1000.00";

const MINIMAL: RateCard = Object.freeze({
  ...SEED,
  rateCardCode: "T-MINIMAL",
  ownDamageRates: SEED.ownDamageRates.map((r) => ({ ...r, rate: Percent.of(FLAT_RATE), isReviewRequired: false })),
  thirdPartyAmounts: SEED.thirdPartyAmounts.map((r) => ({ ...r, amount: Money.of(FLAT_AMOUNT), isReviewRequired: false })),
});

function withCard(change: Partial<RateCard>): RateCard {
  return { ...MINIMAL, ...change };
}

function rules(report: ValidationReport): string[] {
  return [...new Set(report.findings.map((f) => f.rule))].sort();
}

function brief(f: Finding): string {
  return `${f.rule} ${f.severity} ${f.table} ${f.key}`;
}

function odKey(r: OwnDamageRate): string {
  return [r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode].join("/");
}

function tpKey(r: ThirdPartyAmount): string {
  return [r.vehicleClass, r.component, r.powertrain, r.subclass, r.bandCode, r.tenureYears].join("/");
}

/** Asserts the report trips exactly `rule` (at least once, and nothing else) with the given severity. */
function tripsOnly(report: ValidationReport, rule: string, severity: Finding["severity"]): void {
  expect(rules(report)).toEqual([rule]);
  expect(report.findings.length).toBeGreaterThan(0);
  for (const f of report.findings) expect(f.severity).toBe(severity);
  expect(report.ok).toBe(severity !== "error");
}

describe("CC-11 validateRateCard: the minimal valid card", () => {
  it("passes with zero findings and carries no diff", () => {
    const report = validateRateCard(MINIMAL);
    expect(report.findings.map(brief)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.diff).toBeUndefined();
  });

  it("against itself as the previous card: zero findings and an empty diff", () => {
    const report = validateRateCard(MINIMAL, MINIMAL);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.diff).toEqual([]);
  });
});

describe("CC-11 validateRateCard: one fixture per error rule", () => {
  it("types: a negative TP amount", () => {
    const report = validateRateCard(withCard({ thirdPartyAmounts: MINIMAL.thirdPartyAmounts.map((r) => ({ ...r, amount: Money.of("-1.00") })) }));
    tripsOnly(report, "types", "error");
    expect(report.findings.every((f) => f.table === "third_party_amounts")).toBe(true);
  });

  it("types: a percent parameter above 100", () => {
    const report = validateRateCard(
      withCard({
        parameters: MINIMAL.parameters.map((p) =>
          p.vehicleClass === "*" && p.parameterKey === "accessories_percent" ? { ...p, value: "150.000" } : p,
        ),
      }),
    );
    tripsOnly(report, "types", "error");
    expect(report.findings.map((f) => `${f.table} ${f.key}`)).toEqual(["parameters */accessories_percent"]);
  });

  it("types: a tax rate above 100", () => {
    const report = validateRateCard(withCard({ taxRules: MINIMAL.taxRules.map((r) => ({ ...r, rate: Percent.of("100.001") })) }));
    tripsOnly(report, "types", "error");
    expect(report.findings.every((f) => f.table === "tax_rules")).toBe(true);
  });

  it("references: an OD row naming an age slab the class does not have", () => {
    const row = MINIMAL.ownDamageRates.find((r) => r.vehicleClass === "private-car");
    if (row === undefined) throw new Error("test setup: no private-car OD row");
    const stray = { ...row, ageSlab: "t_none" };
    const report = validateRateCard(withCard({ ownDamageRates: [...MINIMAL.ownDamageRates, stray] }));
    tripsOnly(report, "references", "error");
    expect(report.findings.map((f) => `${f.table} ${f.key}`)).toEqual([`own_damage_rates ${odKey(stray)}`]);
  });

  it("bands_contiguous: a gap before the open-ended private-car age band", () => {
    const report = validateRateCard(
      withCard({
        bands: MINIMAL.bands.map((b) =>
          b.vehicleClass === "private-car" && b.bandKind === "age" && b.upper === undefined ? { ...b, lower: "12.000" } : b,
        ),
      }),
    );
    tripsOnly(report, "bands_contiguous", "error");
    expect(report.findings.map((f) => `${f.table} ${f.key}`)).toEqual(["bands private-car/age"]);
  });

  it("od_grid_complete: a private-car OD cell is missing", () => {
    const gone = (r: OwnDamageRate) =>
      r.vehicleClass === "private-car" && r.zone === "A" && r.ageSlab === "upto5" && r.bandCode === "1";
    const report = validateRateCard(withCard({ ownDamageRates: MINIMAL.ownDamageRates.filter((r) => !gone(r)) }));
    tripsOnly(report, "od_grid_complete", "error");
    // Private-car OD rows are stored once with powertrain "-": both request powertrains lose the cell.
    expect(report.findings.map((f) => f.key).sort()).toEqual([
      "private-car/A/electric/-/upto5/1",
      "private-car/A/non_electric/-/upto5/1",
    ]);
  });

  it("tp_complete: the private-car new-vehicle (3 year) TP row of a band is missing", () => {
    const gone = (r: ThirdPartyAmount) =>
      r.vehicleClass === "private-car" && r.component === "basic" && r.powertrain === "non_electric" && r.bandCode === "1" && r.tenureYears === 3;
    const report = validateRateCard(withCard({ thirdPartyAmounts: MINIMAL.thirdPartyAmounts.filter((r) => !gone(r)) }));
    tripsOnly(report, "tp_complete", "error");
    expect(report.findings.map((f) => f.key)).toEqual(["private-car/basic/non_electric/-/1/3"]);
  });

  it("params_complete: a parameter a step reads is missing", () => {
    const report = validateRateCard(withCard({ parameters: MINIMAL.parameters.filter((p) => p.parameterKey !== "accessories_percent") }));
    tripsOnly(report, "params_complete", "error");
    expect(report.findings.some((f) => f.key === "private-car/accessories_percent")).toBe(true);
  });

  it("tax_rules_resolvable: no ('*','*') tax rule", () => {
    const report = validateRateCard(
      withCard({ taxRules: MINIMAL.taxRules.filter((r) => !(r.vehicleClass === "*" && r.premiumLineCode === "*")) }),
    );
    tripsOnly(report, "tax_rules_resolvable", "error");
    expect(report.findings.map((f) => f.key)).toEqual(["*/*"]);
  });

  it("tax_rules_resolvable: one group code carrying two rates", () => {
    const goods = MINIMAL.taxRules.find((r) => r.taxGroupCode === "GOODS_TP");
    if (goods === undefined) throw new Error("test setup: no GOODS_TP tax rule");
    const report = validateRateCard(withCard({ taxRules: MINIMAL.taxRules.map((r) => (r === goods ? { ...r, rate: Percent.of("5.000") } : r)) }));
    tripsOnly(report, "tax_rules_resolvable", "error");
    expect(report.findings.map((f) => f.key)).toEqual(["GOODS_TP"]);
  });

  it("option_lists: no NCB list", () => {
    const report = validateRateCard(withCard({ parameters: MINIMAL.parameters.filter((p) => !p.parameterKey.startsWith("ncb_options.")) }));
    tripsOnly(report, "option_lists", "error");
  });

  it("option_lists: a voluntary-deductible value without its cap", () => {
    const report = validateRateCard(
      withCard({ parameters: MINIMAL.parameters.filter((p) => p.parameterKey !== "voluntary_deductible_cap.5") }),
    );
    tripsOnly(report, "option_lists", "error");
    expect(report.findings.map((f) => f.key)).toEqual(["two-wheeler/voluntary_deductible_percent.500"]);
  });
});

describe("CC-11 validateRateCard: one fixture per warning rule", () => {
  it("monotonic_age_band: the oldest private-car age slab falls below the younger ones (flagged)", () => {
    const report = validateRateCard(
      withCard({
        ownDamageRates: MINIMAL.ownDamageRates.map((r) =>
          r.vehicleClass === "private-car" && r.ageSlab === "above10" ? { ...r, rate: Percent.of("0.500"), isReviewRequired: true } : r,
        ),
      }),
    );
    tripsOnly(report, "monotonic_age_band", "warning");
    expect(report.findings.map((f) => f.key).sort()).toEqual([
      "private-car/A/-/-/above10/1",
      "private-car/A/-/-/above10/2",
      "private-car/A/-/-/above10/3",
      "private-car/B/-/-/above10/1",
      "private-car/B/-/-/above10/2",
      "private-car/B/-/-/above10/3",
    ]);
  });

  it("monotonic_age_band: a private-car TP amount falls with band (flagged)", () => {
    const report = validateRateCard(
      withCard({
        thirdPartyAmounts: MINIMAL.thirdPartyAmounts.map((r) =>
          r.vehicleClass === "private-car" && r.bandCode === "3" ? { ...r, amount: Money.of("900.00"), isReviewRequired: true } : r,
        ),
      }),
    );
    tripsOnly(report, "monotonic_age_band", "warning");
    expect(report.findings.every((f) => f.table === "third_party_amounts" && f.key.startsWith("private-car/basic/"))).toBe(true);
  });

  it("zone_order: private-car zone B above zone A (flagged)", () => {
    const report = validateRateCard(
      withCard({
        ownDamageRates: MINIMAL.ownDamageRates.map((r) =>
          r.vehicleClass === "private-car" && r.zone === "B" ? { ...r, rate: Percent.of("2.000"), isReviewRequired: true } : r,
        ),
      }),
    );
    tripsOnly(report, "zone_order", "warning");
    expect(report.findings).toHaveLength(9);
    expect(report.findings.every((f) => f.key.startsWith("private-car/B/"))).toBe(true);
  });

  it("ev_not_above_non_ev: private-car EV TP above the non-EV TP of the same cell (flagged)", () => {
    const report = validateRateCard(
      withCard({
        thirdPartyAmounts: MINIMAL.thirdPartyAmounts.map((r) =>
          r.vehicleClass === "private-car" && r.powertrain === "electric" ? { ...r, amount: Money.of("2000.00"), isReviewRequired: true } : r,
        ),
      }),
    );
    tripsOnly(report, "ev_not_above_non_ev", "warning");
    // Bands 1..3 at the one-year and the three-year tenure.
    expect(report.findings).toHaveLength(6);
    expect(report.findings.every((f) => f.key.startsWith("private-car/basic/electric/"))).toBe(true);
  });

  it("review_flag_coincides: a flagged cell with no warning", () => {
    const row = MINIMAL.ownDamageRates[0];
    if (row === undefined) throw new Error("test setup: no OD row");
    const report = validateRateCard(
      withCard({ ownDamageRates: MINIMAL.ownDamageRates.map((r) => (r === row ? { ...r, isReviewRequired: true } : r)) }),
    );
    tripsOnly(report, "review_flag_coincides", "warning");
    expect(report.findings.map((f) => `${f.table} ${f.key}`)).toEqual([`own_damage_rates ${odKey(row)}`]);
  });

  it("review_flag_coincides: a warned cell that is not flagged", () => {
    const report = validateRateCard(
      withCard({
        ownDamageRates: MINIMAL.ownDamageRates.map((r) =>
          r.vehicleClass === "private-car" && r.zone === "B" ? { ...r, rate: Percent.of("2.000") } : r,
        ),
      }),
    );
    expect(rules(report)).toEqual(["review_flag_coincides", "zone_order"]);
    const zone = report.findings.filter((f) => f.rule === "zone_order").map((f) => f.key).sort();
    const flag = report.findings.filter((f) => f.rule === "review_flag_coincides").map((f) => f.key).sort();
    expect(flag).toEqual(zone);
    expect(report.ok).toBe(true);
  });

  it("diff_previous (report only): a changed parameter is listed with its percentage change, no finding", () => {
    const changed = withCard({
      parameters: MINIMAL.parameters.map((p) =>
        p.vehicleClass === "*" && p.parameterKey === "accessories_percent" ? { ...p, value: "5.000" } : p,
      ),
    });
    const report = validateRateCard(changed, MINIMAL);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.diff).toEqual([
      { table: "parameters", key: "*/accessories_percent", from: "4.000", to: "5.000", changePercent: "25.000" },
    ]);
  });
});

describe("CC-11 validateRateCard: the seed as it stands", () => {
  // The warnings the seed's review notes describe (specs/reference/tariff-2022-23-seed.json `review_notes`; doc 03
  // §10 items 2-4): pcv-taxi OD falling with age and band, gcv-four-wheeler private TP falling from weight band 1 to
  // 2 (the gazette itself), pcv-taxi per-passenger TP falling with band, misc-d zone B above zone A, and the
  // pcv-three-wheeler per-passenger EV amounts above non-EV.
  const EXPECTED_RULE_WARNINGS = [
    "ev_not_above_non_ev third_party_amounts pcv-three-wheeler/per_passenger/electric/6to17/-/1",
    "ev_not_above_non_ev third_party_amounts pcv-three-wheeler/per_passenger/electric/gt17/-/1",
    "ev_not_above_non_ev third_party_amounts pcv-three-wheeler/per_passenger/electric/upto6/-/1",
    "monotonic_age_band own_damage_rates pcv-taxi/A/-/-/5to7/2",
    "monotonic_age_band own_damage_rates pcv-taxi/A/-/-/above7/1",
    "monotonic_age_band own_damage_rates pcv-taxi/B/-/-/5to7/2",
    "monotonic_age_band third_party_amounts gcv-four-wheeler/basic/bio_fuel/private/2/1",
    "monotonic_age_band third_party_amounts gcv-four-wheeler/basic/electric/private/2/1",
    "monotonic_age_band third_party_amounts gcv-four-wheeler/basic/non_electric/private/2/1",
    "monotonic_age_band third_party_amounts pcv-taxi/per_passenger/electric/-/2/1",
    "monotonic_age_band third_party_amounts pcv-taxi/per_passenger/non_electric/-/2/1",
    "zone_order own_damage_rates misc-d/B/-/-/5to7/-",
    "zone_order own_damage_rates misc-d/B/-/-/above7/-",
    "zone_order own_damage_rates misc-d/B/-/-/upto5/-",
  ];

  // Flags and warnings that do not coincide: flagged cells whose note is not a rule warning (identical rates,
  // unconfirmed amounts, the first cell of a falling pair) and warned cells the seed did not flag.
  const EXPECTED_FLAG_WARNINGS = [
    "own_damage_rates misc-d/C/-/-/5to7/-",
    "own_damage_rates misc-d/C/-/-/above7/-",
    "own_damage_rates misc-d/C/-/-/upto5/-",
    "own_damage_rates pcv-taxi/A/-/-/5to7/1",
    "own_damage_rates pcv-taxi/A/-/-/5to7/3",
    "own_damage_rates pcv-taxi/A/-/-/above7/1",
    "own_damage_rates pcv-three-wheeler/B/-/6to17/above7/-",
    "own_damage_rates pcv-three-wheeler/B/-/gt17/above7/-",
    "third_party_amounts gcv-four-wheeler/basic/bio_fuel/private/1/1",
    "third_party_amounts gcv-four-wheeler/basic/electric/private/1/1",
    "third_party_amounts gcv-four-wheeler/basic/non_electric/private/1/1",
    "third_party_amounts pcv-bus/basic/electric/public/-/1",
    "third_party_amounts pcv-bus/basic/non_electric/public/-/1",
    "third_party_amounts pcv-taxi/per_passenger/electric/-/2/1",
    "third_party_amounts pcv-taxi/per_passenger/non_electric/-/2/1",
    "third_party_amounts pcv-three-wheeler/per_passenger/non_electric/6to17/-/1",
    "third_party_amounts pcv-three-wheeler/per_passenger/non_electric/gt17/-/1",
    "third_party_amounts pcv-three-wheeler/per_passenger/non_electric/upto6/-/1",
  ];

  it("RC-2022-23 yields no error and exactly the expected warnings", () => {
    const report = validateRateCard(SEED);
    expect(report.findings.filter((f) => f.severity === "error").map(brief)).toEqual([]);
    expect(report.ok).toBe(true);
    const ruleWarnings = report.findings
      .filter((f) => f.rule !== "review_flag_coincides")
      .map((f) => `${f.rule} ${f.table} ${f.key}`)
      .sort();
    expect(ruleWarnings).toEqual(EXPECTED_RULE_WARNINGS);
    const flagWarnings = report.findings
      .filter((f) => f.rule === "review_flag_coincides")
      .map((f) => `${f.table} ${f.key}`)
      .sort();
    expect(flagWarnings).toEqual(EXPECTED_FLAG_WARNINGS);
  });

  it("every flagged seed cell either carries a rule warning or a review_flag_coincides warning", () => {
    const report = validateRateCard(SEED);
    const keys = new Set(report.findings.map((f) => `${f.table} ${f.key}`));
    for (const r of SEED.ownDamageRates.filter((x) => x.isReviewRequired)) expect(keys.has(`own_damage_rates ${odKey(r)}`)).toBe(true);
    for (const r of SEED.thirdPartyAmounts.filter((x) => x.isReviewRequired)) expect(keys.has(`third_party_amounts ${tpKey(r)}`)).toBe(true);
  });
});
