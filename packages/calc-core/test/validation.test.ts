// CC-13 vectors: the publication checks and the insurer-override path, priced on the seed fixtures (specs/15
// "## CC-13" Tests: "coverage target for `calc-core` is >= 80% lines", NFR-7).
// (confirm) The LLD of CC-13 names three suites (golden, properties, snapshot), which exercise the pricing path only.
// The NFR-7 line target also counts CC-11 tariff-validate, the CC-04 override merge, the CC-12 helpers and CC-10
// calculateAll, which no priced vector reaches; this fourth suite proves them against the seed cards and
// guidelines through the public index, each check by the finding or the figure it must produce.
import { describe, expect, it } from "vitest";
import {
  CalcError,
  GuidelineViolationError,
  Money,
  Percent,
  TariffFormatError,
  assertOverride,
  buildParamBag,
  calculate,
  calculateAll,
  capabilityMax,
  capabilityView,
  checkOverride,
  checkOverrideCard,
  diffRateCards,
  effectiveCapability,
  findOverrideRule,
  isCapabilityAllowed,
  mergeParameters,
  parseGuideline,
  parseInsurerOverride,
  priceAddon,
  resolveOwnDamageRate,
  serialise,
  suggestIdv,
  validateGuideline,
  validateInsurerOverride,
  validateRateCard,
} from "../src/index.js";
import type {
  Band,
  Finding,
  OwnDamageRate,
  Parameter,
  RateCard,
  RegulatoryGuideline,
  TaxRule,
  ThirdPartyAmount,
  ValidationReport,
} from "../src/index.js";
import { GUIDELINES, RATE_CARDS, bundleOn, rateCard } from "./fixtures/tariff.js";
import { loadVectors } from "./fixtures/vector.js";

const BASE = rateCard("RC-2022-23");

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`test setup: no ${what}`);
  return value;
}

function has(report: ValidationReport, rule: string, severity: Finding["severity"], key?: string): boolean {
  return report.findings.some((f) => f.rule === rule && f.severity === severity && (key === undefined || f.key === key));
}

function odKey(r: OwnDamageRate): string {
  return [r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode].join("/");
}

function tpKey(r: ThirdPartyAmount): string {
  return [r.vehicleClass, r.component, r.powertrain, r.subclass, r.bandCode, r.tenureYears].join("/");
}

function withCard(card: RateCard, change: Partial<RateCard>): RateCard {
  return { ...card, ...change };
}

function param(parameterKey: string, value: string, unit: Parameter["unit"], vehicleClass: Parameter["vehicleClass"] = "*"): Parameter {
  return { vehicleClass, parameterKey, value, unit };
}

/** A 3 dp decimal string times two, exactly. */
function doubled(text: string): string {
  const [whole = "0", fraction = ""] = text.split(".");
  const thousandths = BigInt(whole + fraction.padEnd(3, "0")) * 2n;
  const digits = thousandths.toString().padStart(4, "0");
  return `${digits.slice(0, -3)}.${digits.slice(-3)}`;
}

const carRow = must(
  BASE.ownDamageRates.find((r) => r.vehicleClass === "private-car" && r.zone === "A" && r.bandCode === "1"),
  "private-car zone A band 1 OD rate",
);

describe("CC-11 validateRateCard on the seed cards", () => {
  for (const card of RATE_CARDS) {
    it(`${card.rateCardCode}: a published card has no error; the report is frozen and carries no diff`, () => {
      const report = validateRateCard(card);
      expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.diff).toBeUndefined();
      expect(Object.isFrozen(report)).toBe(true);
      for (const f of report.findings) {
        expect(["error", "warning"]).toContain(f.severity);
        expect(Object.isFrozen(f)).toBe(true);
      }
    });
  }
});

describe("CC-11 validateRateCard: error rules", () => {
  it("types: an OD rate above 100, a negative TP amount and a tax rate above 100 are errors", () => {
    const tp = must(BASE.thirdPartyAmounts[0], "TP amount");
    const tax = must(BASE.taxRules[0], "tax rule");
    const card = withCard(BASE, {
      ownDamageRates: BASE.ownDamageRates.map((r) => (r === carRow ? { ...r, rate: Percent.of("150") } : r)),
      thirdPartyAmounts: BASE.thirdPartyAmounts.map((r) => (r === tp ? { ...r, amount: Money.of("-1") } : r)),
      taxRules: BASE.taxRules.map((r) => (r === tax ? { ...r, rate: Percent.of("100.001") } : r)),
    });
    const report = validateRateCard(card);
    expect(report.ok).toBe(false);
    expect(has(report, "types", "error", odKey(carRow))).toBe(true);
    expect(has(report, "types", "error", tpKey(tp))).toBe(true);
    expect(has(report, "types", "error", `${tax.vehicleClass}/${tax.premiumLineCode}`)).toBe(true);
  });

  it("types: a parameter is checked against its unit", () => {
    const card = withCard(BASE, {
      parameters: [
        ...BASE.parameters,
        param("t_text", "abc", "rupees"),
        param("t_rupees", "1.005", "rupees"),
        param("t_percent", "100.001", "percent"),
        param("t_count", "1.5", "count"),
        param("t_kg", "-1", "kg"),
        param("t_fine", "12.5", "percent"),
      ],
    });
    const report = validateRateCard(card);
    for (const key of ["t_text", "t_rupees", "t_percent", "t_count", "t_kg"]) {
      expect(has(report, "types", "error", `*/${key}`)).toBe(true);
    }
    expect(report.findings.some((f) => f.key === "*/t_fine")).toBe(false);
  });

  it("types and bands_contiguous: bounds that do not chain from 0 to an open end are errors", () => {
    const ages = BASE.bands
      .filter((b) => b.vehicleClass === "private-car" && b.bandKind === "age")
      .sort((a, b) => Number(a.lower) - Number(b.lower));
    expect(ages.length).toBeGreaterThan(2);
    const first = must(ages[0], "first age band");
    const middle = must(ages[1], "second age band");
    const last = must(ages[ages.length - 1], "last age band");
    const changed = new Map<Band, Band>([
      [first, { ...first, lower: "0.500", upper: "0.500" }],
      [middle, { ...middle, upper: undefined }],
      [last, { ...last, upper: "99.000" }],
    ]);
    const card = withCard(BASE, { bands: BASE.bands.map((b) => changed.get(b) ?? b) });
    const report = validateRateCard(card);
    const group = "private-car/age";
    expect(has(report, "types", "error", `private-car/age/${first.bandCode}`)).toBe(true);
    const messages = report.findings.filter((f) => f.rule === "bands_contiguous" && f.key === group).map((f) => f.message);
    expect(messages.some((m) => m.includes("does not start at 0"))).toBe(true);
    expect(messages.some((m) => m.includes("is open ended but is not the last"))).toBe(true);
    expect(messages.some((m) => m.includes("is not open ended"))).toBe(true);
    expect(messages.some((m) => m.includes("gap or overlap"))).toBe(true);
  });

  it("references: an OD or TP row naming an age slab, band or subclass the card does not hold is an error", () => {
    const od: OwnDamageRate = { ...carRow, subclass: "zz", ageSlab: "99", bandCode: "99", isReviewRequired: false };
    const tpBase = must(BASE.thirdPartyAmounts.find((r) => r.vehicleClass === "private-car"), "private-car TP");
    const tp: ThirdPartyAmount = { ...tpBase, subclass: "zz", bandCode: "99", isReviewRequired: false };
    const report = validateRateCard(
      withCard(BASE, { ownDamageRates: [...BASE.ownDamageRates, od], thirdPartyAmounts: [...BASE.thirdPartyAmounts, tp] }),
    );
    const odMessages = report.findings.filter((f) => f.rule === "references" && f.key === odKey(od)).map((f) => f.message);
    expect(odMessages).toHaveLength(3);
    const tpMessages = report.findings.filter((f) => f.rule === "references" && f.key === tpKey(tp)).map((f) => f.message);
    expect(tpMessages).toHaveLength(2);
  });

  it("od_grid_complete and tp_complete: a missing cell the capability requires is an error", () => {
    const sameOd = (r: OwnDamageRate) =>
      r.vehicleClass === "private-car" && r.zone === "A" && r.ageSlab === carRow.ageSlab && r.bandCode === "1";
    const sameTp = (r: ThirdPartyAmount) =>
      r.vehicleClass === "private-car" && r.component === "basic" && r.bandCode === "1" && r.tenureYears === 1;
    expect(BASE.thirdPartyAmounts.some(sameTp)).toBe(true);
    const report = validateRateCard(
      withCard(BASE, {
        ownDamageRates: BASE.ownDamageRates.filter((r) => !sameOd(r)),
        thirdPartyAmounts: BASE.thirdPartyAmounts.filter((r) => !sameTp(r)),
      }),
    );
    expect(has(report, "od_grid_complete", "error", `private-car/A/non_electric/-/${carRow.ageSlab}/1`)).toBe(true);
    expect(has(report, "tp_complete", "error", "private-car/basic/non_electric/-/1/1")).toBe(true);
  });

  it("od_grid_complete: a class with OD and no age bands is an error", () => {
    const report = validateRateCard(
      withCard(BASE, { bands: BASE.bands.filter((b) => !(b.vehicleClass === "private-car" && b.bandKind === "age")) }),
    );
    expect(has(report, "od_grid_complete", "error", "private-car")).toBe(true);
  });

  it("params_complete and option_lists: a missing key, list or tier cap is an error", () => {
    const dropped = (p: Parameter) =>
      p.parameterKey === "legal_liability_per_employee" ||
      p.parameterKey.startsWith("ncb_options.") ||
      p.parameterKey.startsWith("loading_options.") ||
      p.parameterKey.startsWith("personal_accident_per_passenger.") ||
      p.parameterKey.startsWith("voluntary_deductible_cap.") ||
      p.parameterKey.startsWith("own_damage_passenger_load.");
    const report = validateRateCard(withCard(BASE, { parameters: BASE.parameters.filter((p) => !dropped(p)) }));
    expect(has(report, "params_complete", "error", "private-car/legal_liability_per_employee")).toBe(true);
    expect(has(report, "params_complete", "error", "private-car")).toBe(true);
    expect(report.findings.some((f) => f.rule === "params_complete" && f.key.startsWith("pcv-bus/own_damage_passenger_load."))).toBe(true);
    const lists = report.findings.filter((f) => f.rule === "option_lists" && f.key === "private-car").map((f) => f.message);
    expect(lists.some((m) => m.includes("NCB"))).toBe(true);
    expect(lists.some((m) => m.includes("loading"))).toBe(true);
    expect(report.findings.some((f) => f.rule === "option_lists" && f.key.startsWith("two-wheeler/voluntary_deductible_percent."))).toBe(true);
  });

  it("params_complete and option_lists: no seating bands for the bus loading and no voluntary tiers are errors", () => {
    const report = validateRateCard(
      withCard(BASE, {
        bands: BASE.bands.filter((b) => !(b.vehicleClass === "pcv-bus" && b.bandKind === "seating_capacity")),
        parameters: BASE.parameters.filter((p) => !p.parameterKey.startsWith("voluntary_deductible_percent.")),
      }),
    );
    expect(has(report, "params_complete", "error", "pcv-bus")).toBe(true);
    expect(has(report, "option_lists", "error", "two-wheeler")).toBe(true);
  });

  it("tax_rules_resolvable: no ('*','*') rule, or a group with two rates, is an error", () => {
    const fallback = must(BASE.taxRules.find((r) => r.vehicleClass === "*" && r.premiumLineCode === "*"), "('*','*') tax rule");
    const other: TaxRule = { vehicleClass: "private-car", premiumLineCode: "t_line", taxGroupCode: fallback.taxGroupCode, rate: Percent.of("1") };
    const missing = validateRateCard(withCard(BASE, { taxRules: BASE.taxRules.filter((r) => r !== fallback) }));
    expect(has(missing, "tax_rules_resolvable", "error", "*/*")).toBe(true);
    const twoRates = validateRateCard(withCard(BASE, { taxRules: [...BASE.taxRules, other] }));
    expect(has(twoRates, "tax_rules_resolvable", "error", fallback.taxGroupCode)).toBe(true);
  });
});

describe("CC-11 validateRateCard: warnings", () => {
  const baseline = validateRateCard(BASE);
  const warnedKeys = new Set(baseline.findings.map((f) => `${f.table}|${f.key}`));

  it("zone_order: a zone B rate above zone A warns, and the review flag must coincide", () => {
    const b = must(
      BASE.ownDamageRates.find(
        (r) =>
          r.vehicleClass === carRow.vehicleClass &&
          r.zone === "B" &&
          r.powertrain === carRow.powertrain &&
          r.subclass === carRow.subclass &&
          r.ageSlab === carRow.ageSlab &&
          r.bandCode === carRow.bandCode,
      ),
      "zone B twin",
    );
    const raised = (flag: boolean) =>
      withCard(BASE, {
        ownDamageRates: BASE.ownDamageRates.map((r) =>
          r === b ? { ...r, rate: Percent.of(doubled(doubled(carRow.rate.toString()))), isReviewRequired: flag } : r,
        ),
      });
    const unflagged = validateRateCard(raised(false));
    expect(unflagged.ok).toBe(true);
    expect(has(unflagged, "zone_order", "warning", odKey(b))).toBe(true);
    expect(unflagged.findings.some((f) => f.rule === "review_flag_coincides" && f.key === odKey(b) && f.message.includes("not flagged"))).toBe(true);
    const flagged = validateRateCard(raised(true));
    expect(has(flagged, "zone_order", "warning", odKey(b))).toBe(true);
    expect(has(flagged, "review_flag_coincides", "warning", odKey(b))).toBe(false);
  });

  it("monotonic_age_band: an OD rate that falls with a later age slab warns", () => {
    const ages = BASE.bands
      .filter((b) => b.vehicleClass === "private-car" && b.bandKind === "age")
      .sort((a, b) => Number(a.lower) - Number(b.lower));
    const oldest = must(ages[ages.length - 1], "oldest age band").bandCode;
    const inGroup = (r: OwnDamageRate) =>
      r.vehicleClass === carRow.vehicleClass && r.zone === carRow.zone && r.powertrain === carRow.powertrain && r.subclass === carRow.subclass && r.bandCode === carRow.bandCode;
    const fallen = must(BASE.ownDamageRates.find((r) => inGroup(r) && r.ageSlab === oldest), "OD rate at the oldest age slab");
    const card = withCard(BASE, {
      ownDamageRates: BASE.ownDamageRates.map((r) => (inGroup(r) ? { ...r, rate: Percent.of(r === fallen ? "0" : "50") } : r)),
    });
    const report = validateRateCard(card);
    expect(has(report, "monotonic_age_band", "warning", odKey(fallen))).toBe(true);
  });

  it("monotonic_age_band (TP by band) and ev_not_above_non_ev: an EV amount above its non-EV twin warns", () => {
    const pair = BASE.thirdPartyAmounts
      .filter((r) => r.powertrain === "electric")
      .map((ev) => ({
        ev,
        nonEv: BASE.thirdPartyAmounts.find(
          (r) =>
            r.powertrain === "non_electric" &&
            r.vehicleClass === ev.vehicleClass &&
            r.component === ev.component &&
            r.subclass === ev.subclass &&
            r.bandCode === ev.bandCode &&
            r.tenureYears === ev.tenureYears,
        ),
      }))
      .find((p) => p.nonEv !== undefined);
    const { ev, nonEv } = must(pair, "EV / non-EV TP pair");
    const amount = must(nonEv, "non-EV TP").amount.plus(Money.of("1000000"));
    const report = validateRateCard(
      withCard(BASE, { thirdPartyAmounts: BASE.thirdPartyAmounts.map((r) => (r === ev ? { ...r, amount, isReviewRequired: false } : r)) }),
    );
    expect(has(report, "ev_not_above_non_ev", "warning", tpKey(ev))).toBe(true);
    expect(report.findings.some((f) => f.rule === "review_flag_coincides" && f.key === tpKey(ev) && f.message.includes("not flagged"))).toBe(true);
  });

  it("review_flag_coincides: a flagged cell with no warning asks for a review note", () => {
    const od = must(BASE.ownDamageRates.find((r) => !r.isReviewRequired && !warnedKeys.has(`own_damage_rates|${odKey(r)}`)), "quiet OD cell");
    const tp = must(BASE.thirdPartyAmounts.find((r) => !r.isReviewRequired && !warnedKeys.has(`third_party_amounts|${tpKey(r)}`)), "quiet TP cell");
    const report = validateRateCard(
      withCard(BASE, {
        ownDamageRates: BASE.ownDamageRates.map((r) => (r === od ? { ...r, isReviewRequired: true } : r)),
        thirdPartyAmounts: BASE.thirdPartyAmounts.map((r) => (r === tp ? { ...r, isReviewRequired: true } : r)),
      }),
    );
    const notes = report.findings.filter((f) => f.rule === "review_flag_coincides" && f.message.includes("record a review note"));
    expect(notes.map((f) => f.key)).toEqual(expect.arrayContaining([odKey(od), tpKey(tp)]));
    expect(report.ok).toBe(true);
  });
});

describe("CC-11 diffRateCards and diff_previous", () => {
  it("a card against itself has no difference", () => {
    expect(diffRateCards(BASE, BASE)).toEqual([]);
    expect(validateRateCard(BASE, BASE).diff).toEqual([]);
  });

  it("a doubled rate is +100.000 %, a removed row has no `to`, an added parameter has no `from`", () => {
    const removed = must(BASE.thirdPartyAmounts[0], "TP amount");
    const next = withCard(BASE, {
      ownDamageRates: BASE.ownDamageRates.map((r) => (r === carRow ? { ...r, rate: Percent.of(doubled(r.rate.toString())) } : r)),
      thirdPartyAmounts: BASE.thirdPartyAmounts.filter((r) => r !== removed),
      parameters: [...BASE.parameters, param("t_new", "1", "count")],
    });
    const diff = validateRateCard(next, BASE).diff ?? [];
    expect(diff).toEqual(diffRateCards(BASE, next));
    expect(diff).toContainEqual({
      table: "own_damage_rates",
      key: odKey(carRow),
      from: carRow.rate.toString(),
      to: doubled(carRow.rate.toString()),
      changePercent: "100.000",
    });
    expect(diff).toContainEqual({ table: "third_party_amounts", key: tpKey(removed), from: removed.amount.toString() });
    expect(diff).toContainEqual({ table: "parameters", key: "*/t_new", to: "1" });
    expect(diff).toHaveLength(3);
  });

  it("consecutive seed cards differ only in cells, listed in table order", () => {
    const order = ["bands", "own_damage_rates", "third_party_amounts", "parameters", "tax_rules"];
    for (let i = 1; i < RATE_CARDS.length; i += 1) {
      const diff = diffRateCards(must(RATE_CARDS[i - 1], "card"), must(RATE_CARDS[i], "card"));
      expect(diff.length).toBeGreaterThan(0);
      const tables = diff.map((d) => order.indexOf(d.table));
      expect(tables.every((t) => t >= 0)).toBe(true);
      expect([...tables].sort((a, b) => a - b)).toEqual(tables);
      for (const d of diff) {
        expect(d.from !== undefined || d.to !== undefined).toBe(true);
        if (d.changePercent !== undefined) expect(d.changePercent).toMatch(/^-?\d+\.\d{3}$/);
      }
    }
  });
});

describe("CC-11 validateGuideline", () => {
  for (const g of GUIDELINES) {
    it(`${g.guidelineCode}: a published guideline has no error`, () => {
      const report = validateGuideline(g);
      expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
      expect(report.ok).toBe(true);
    });
  }

  it("bounded rules need a bound in order, capabilities must exist, statutory items should be locked", () => {
    const g = must(GUIDELINES[0], "guideline");
    const report = validateGuideline({
      ...g,
      overrideRules: [
        ...g.overrideRules,
        { vehicleClass: "*", targetKind: "parameter", targetKey: "t_open", mutability: "bounded" },
        { vehicleClass: "*", targetKind: "parameter", targetKey: "t_order", mutability: "bounded", min: "5.000", max: "1.000" },
        { vehicleClass: "*", targetKind: "capability", targetKey: "t_unknown", mutability: "locked" },
        { vehicleClass: "*", targetKind: "third_party_amount", targetKey: "t_tp", mutability: "overridable" },
      ],
    });
    expect(report.ok).toBe(false);
    expect(has(report, "bounded_has_bound", "error", "*/parameter/t_open")).toBe(true);
    expect(has(report, "bounded_has_bound", "error", "*/parameter/t_order")).toBe(true);
    expect(has(report, "capability_known", "error", "*/capability/t_unknown")).toBe(true);
    expect(has(report, "statutory_locked", "warning", "*/third_party_amount/t_tp")).toBe(true);
  });

  it("disclosure: no ('*','*') rule, or a section whose rules disagree, is an error", () => {
    const g = must(GUIDELINES[0], "guideline");
    const fallback = must(g.disclosureRules.find((r) => r.vehicleClass === "*" && r.premiumLineCode === "*"), "('*','*') disclosure");
    const missing = validateGuideline({ ...g, disclosureRules: g.disclosureRules.filter((r) => r !== fallback) });
    expect(has(missing, "disclosure_default", "error", "*/*")).toBe(true);
    const disagreeing = validateGuideline({
      ...g,
      disclosureRules: [...g.disclosureRules, { ...fallback, premiumLineCode: "t_line", sectionLabel: "t other label" }],
    });
    expect(has(disagreeing, "disclosure_section_consistent", "error", "*/t_line")).toBe(true);
  });
});

// ---- the insurer override path (CC-04 merge and check, CC-11 validateInsurerOverride) ----

const TEST_GUIDELINE: RegulatoryGuideline = parseGuideline({
  guidelineCode: "T-GUIDE",
  validFrom: "2022-06-01",
  checksum: "-",
  overrideRules: [
    { vehicleClass: "*", targetKind: "own_damage_rate", targetKey: "A", mutability: "bounded", min: "0.000", max: "10.000" },
    { vehicleClass: "*", targetKind: "od_discount_percent", targetKey: "*", mutability: "bounded", max: "50.000" },
    { vehicleClass: "*", targetKind: "parameter", targetKey: "accessories_percent", mutability: "overridable" },
    { vehicleClass: "*", targetKind: "parameter", targetKey: "imt23_percent", mutability: "bounded", min: "1.000", max: "2.000" },
    { vehicleClass: "*", targetKind: "capability", targetKey: "zero_dep", mutability: "locked", max: "0.000" },
    { vehicleClass: "private-car", targetKind: "capability", targetKey: "ll_employees", mutability: "bounded", max: "2.500" },
    { vehicleClass: "two-wheeler", targetKind: "capability", targetKey: "ncb", mutability: "bounded", max: "1.000" },
  ],
  disclosureRules: [
    { vehicleClass: "*", premiumLineCode: "*", sectionCode: "od", sectionLabel: "A. Own Damage", sortOrder: 1, isMandatory: false, isOptionFormRequired: false },
  ],
});

const PT = carRow.powertrain === "-" ? "non_electric" : carRow.powertrain;

function overrideCard(change: { guidelineCode?: string; od?: unknown[]; params?: unknown[] } = {}) {
  return parseInsurerOverride({
    overrideCode: "T-OVR",
    insurerId: "t-insurer",
    guidelineCode: change.guidelineCode ?? TEST_GUIDELINE.guidelineCode,
    validFrom: "2022-06-01",
    checksum: "-",
    ownDamageOverrides: change.od ?? [
      { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "5" },
      { vehicleClass: "private-car", zone: "A", powertrain: PT, subclass: "-", ageSlab: carRow.ageSlab, bandCode: "1", mode: "discount_percent", value: "10" },
    ],
    parameterOverrides: change.params ?? [{ vehicleClass: "*", parameterKey: "accessories_percent", value: "5", unit: "percent" }],
  });
}

const CELL = { cls: "private-car", zone: "A", powertrain: PT, subclass: "-", ageSlab: carRow.ageSlab, band: "1" } as const;

describe("CC-04 override rules and capability rules", () => {
  it("a rule resolves through the lookup order; no rule is a synthetic locked rule", () => {
    expect(findOverrideRule(TEST_GUIDELINE, "private-car", "parameter", "accessories_percent").mutability).toBe("overridable");
    expect(findOverrideRule(TEST_GUIDELINE, "private-car", "od_discount_percent", "B").max).toBe("50.000");
    expect(findOverrideRule(TEST_GUIDELINE, "private-car", "tax_rule", "t_any")).toEqual({
      vehicleClass: "private-car",
      targetKind: "tax_rule",
      targetKey: "t_any",
      mutability: "locked",
    });
  });

  it("checkOverride: locked refuses, bounded checks both bounds inclusive, overridable accepts", () => {
    expect(checkOverride(TEST_GUIDELINE, "private-car", "own_damage_rate", "A", "10.000")).toBeNull();
    expect(checkOverride(TEST_GUIDELINE, "private-car", "own_damage_rate", "A", "10.001")).toMatchObject({ mutability: "bounded", max: "10.000", value: "10.001" });
    expect(checkOverride(TEST_GUIDELINE, "private-car", "parameter", "imt23_percent", "0.999")).toMatchObject({ min: "1.000" });
    expect(checkOverride(TEST_GUIDELINE, "private-car", "own_damage_rate", "B", "1.000")).toMatchObject({ mutability: "locked" });
    expect(checkOverride(TEST_GUIDELINE, "private-car", "parameter", "accessories_percent", "99.000")).toBeNull();
    let error: unknown;
    try {
      assertOverride(TEST_GUIDELINE, "private-car", "own_damage_rate", "A", "11.000");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(GuidelineViolationError);
    expect(error).toMatchObject({ code: "guideline_violation", targetKind: "own_damage_rate", targetKey: "A", max: "10.000" });
    expect(() => assertOverride(TEST_GUIDELINE, "private-car", "own_damage_rate", "A", "9.000")).not.toThrow();
  });

  it("capability rules narrow a class: off at max 0, a bound lowers the employee maximum", () => {
    expect(isCapabilityAllowed(TEST_GUIDELINE, "private-car", "zero_dep")).toBe(false);
    expect(isCapabilityAllowed(TEST_GUIDELINE, "two-wheeler", "ncb")).toBe(true);
    expect(isCapabilityAllowed(TEST_GUIDELINE, "private-car", "ncb")).toBe(true);
    expect(capabilityMax(TEST_GUIDELINE, "private-car", "ll_employees")).toBe(2);
    expect(capabilityMax(TEST_GUIDELINE, "private-car", "ncb")).toBeUndefined();
    const view = capabilityView(TEST_GUIDELINE);
    expect(view.isCapabilityAllowed("private-car", "zero_dep")).toBe(false);
    expect(view.capabilityMax("private-car", "ll_employees")).toBe(2);
    const effective = effectiveCapability("private-car", view);
    expect(effective.features.zero_dep).toBeNull();
    expect(effective.features.ll_employees).toEqual({ max: 1 });
  });
});

describe("CC-04 resolveOwnDamageRate and mergeParameters", () => {
  const base = Percent.of("3.280");

  it("no card, or no matching row, keeps the base rate", () => {
    expect(resolveOwnDamageRate(base, CELL, TEST_GUIDELINE)).toEqual({ rate: base, source: "base_tariff" });
    expect(resolveOwnDamageRate(base, { ...CELL, zone: "B" }, TEST_GUIDELINE, overrideCard())).toEqual({ rate: base, source: "base_tariff" });
  });

  it("the most specific row wins: a discount gives base × (1 − d/100) at 3 dp, a rate replaces the base", () => {
    const o = overrideCard();
    const specific = resolveOwnDamageRate(base, CELL, TEST_GUIDELINE, o);
    expect(specific.source).toBe("insurer_override");
    expect(specific.rate.toString()).toBe("2.952");
    expect(resolveOwnDamageRate(base, { ...CELL, band: "2" }, TEST_GUIDELINE, o).rate.toString()).toBe("5.000");
  });

  it("a tie at the top is a card error; a value outside the guideline is a violation", () => {
    const tie = overrideCard({
      od: [
        { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "5" },
        { vehicleClass: "private-car", zone: "-", powertrain: PT, subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "6" },
      ],
    });
    expect(() => resolveOwnDamageRate(base, CELL, TEST_GUIDELINE, tie)).toThrow(TariffFormatError);
    const tooHigh = overrideCard({
      od: [{ vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "20" }],
    });
    expect(() => resolveOwnDamageRate(base, CELL, TEST_GUIDELINE, tooHigh)).toThrow(GuidelineViolationError);
  });

  it("mergeParameters returns the checked rows of the class and refuses a row outside its rule", () => {
    expect(mergeParameters(TEST_GUIDELINE, "private-car")).toEqual([]);
    expect(mergeParameters(TEST_GUIDELINE, "private-car", overrideCard()).map((p) => p.parameterKey)).toEqual(["accessories_percent"]);
    const bad = overrideCard({ params: [{ vehicleClass: "private-car", parameterKey: "imt23_percent", value: "5", unit: "percent" }] });
    expect(() => mergeParameters(TEST_GUIDELINE, "private-car", bad)).toThrow(GuidelineViolationError);
    expect(mergeParameters(TEST_GUIDELINE, "two-wheeler", bad)).toEqual([]);
  });

  it("checkOverrideCard lists every OD and parameter row outside the guideline", () => {
    expect(checkOverrideCard(TEST_GUIDELINE, overrideCard())).toEqual([]);
    const bad = overrideCard({
      od: [{ vehicleClass: "private-car", zone: "B", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "5" }],
      params: [{ vehicleClass: "*", parameterKey: "imt23_percent", value: "3", unit: "percent" }],
    });
    expect(checkOverrideCard(TEST_GUIDELINE, bad).map((v) => v.targetKind)).toEqual(["own_damage_rate", "parameter"]);
  });
});

describe("CC-11 validateInsurerOverride", () => {
  it("a card inside its guideline that matches the base card has no finding", () => {
    const report = validateInsurerOverride(overrideCard(), TEST_GUIDELINE, BASE);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("a wrong guideline, a violation, an unmatched row and a tie are errors; an unread parameter is a warning", () => {
    const report = validateInsurerOverride(
      overrideCard({
        guidelineCode: "T-OTHER",
        od: [
          { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "5" },
          { vehicleClass: "private-car", zone: "-", powertrain: PT, subclass: "-", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "6" },
          { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "t_none", ageSlab: "-", bandCode: "-", mode: "rate_percent", value: "5" },
        ],
        params: [{ vehicleClass: "*", parameterKey: "t_unread", value: "1", unit: "count" }],
      }),
      TEST_GUIDELINE,
      BASE,
    );
    expect(report.ok).toBe(false);
    const rules = new Set(report.findings.map((f) => f.rule));
    for (const rule of ["guideline_reference", "guideline_check", "od_row_matches", "od_row_tie", "parameter_read"]) {
      expect(rules).toContain(rule);
    }
    expect(has(report, "od_row_matches", "error", "private-car/A/-/t_none/-/-")).toBe(true);
    expect(has(report, "parameter_read", "warning", "*/t_unread")).toBe(true);
  });
});

// ---- CC-12 helpers ----

describe("CC-12 suggestIdv and priceAddon", () => {
  const withDepreciation = withCard(BASE, {
    parameters: [...BASE.parameters, param("idv_depreciation_percent.3", "30", "percent"), param("idv_depreciation_percent.new", "5", "percent")],
  });

  it("the IDV is the ex-showroom price less the depreciation of the age, 2 dp", () => {
    const three = suggestIdv(Money.of("100000"), 3, withDepreciation, "private-car");
    expect(three.ok && three.idv.toString()).toBe("70000.00");
    expect(three.ok && three.depreciationPercent.toString()).toBe("30.000");
    const fresh = suggestIdv(Money.of("123456.78"), "new", withDepreciation, "private-car");
    expect(fresh.ok && fresh.idv.toString()).toBe("117283.94");
  });

  it("beyond five years, or with no parameter for the age, there is no suggestion", () => {
    expect(suggestIdv(Money.of("100000"), 6, withDepreciation, "private-car")).toEqual({ ok: false, reason: "age_beyond_schedule" });
    expect(suggestIdv(Money.of("100000"), "over10", withDepreciation, "private-car")).toEqual({ ok: false, reason: "age_beyond_schedule" });
    expect(suggestIdv(Money.of("100000"), 2, withDepreciation, "private-car")).toEqual({ ok: false, reason: "helper_not_configured" });
  });

  it("an add-on price: user amount, then user percent, then the card parameters, else none", () => {
    const card = withCard(BASE, {
      parameters: [
        ...BASE.parameters,
        param("addons.t_amount.amount", "750", "rupees"),
        param("addons.t_amount.pct_of_idv", "9", "percent"),
        param("addons.t_idv.pct_of_idv", "0.5", "percent"),
        param("addons.t_od.pct_of_od", "15", "percent"),
      ],
    });
    const ctx = { insuredValue: Money.of("500000"), basicOd: Money.of("10000"), params: buildParamBag(card, "private-car") };
    const amount = (p: ReturnType<typeof priceAddon>) => p?.amount.toString();

    const user = priceAddon("t_amount", { amount: Money.of("12"), pctOfIdv: Percent.of("1") }, ctx);
    expect([amount(user), user?.source, user?.base, user?.rate]).toEqual(["12.00", "user", undefined, undefined]);
    const userIdv = priceAddon("t_amount", { pctOfIdv: Percent.of("1.5"), pctOfOd: Percent.of("1") }, ctx);
    expect([amount(userIdv), userIdv?.source, userIdv?.base?.toString()]).toEqual(["7500.00", "user", "500000.00"]);
    const userOd = priceAddon("t_amount", { pctOfOd: Percent.of("10") }, ctx);
    expect([amount(userOd), userOd?.rate?.toString()]).toEqual(["1000.00", "10.000"]);
    const fixed = priceAddon("t_amount", {}, ctx);
    expect([amount(fixed), fixed?.source]).toEqual(["750.00", "parameter"]);
    expect(amount(priceAddon("t_idv", {}, ctx))).toBe("2500.00");
    const od = priceAddon("t_od", {}, ctx);
    expect([amount(od), od?.base?.toString()]).toEqual(["1500.00", "10000.00"]);
    expect(priceAddon("t_none", {}, ctx)).toBeNull();
  });
});

// ---- CC-10 calculateAll ----

describe("CC-10 calculateAll", () => {
  const g2 = must(loadVectors().find((v) => v.id === "G2"), "vector G2");
  const options = { asOf: g2.as_of, rounding: g2.rounding };

  it("one result per column; a failing column does not fail the others", () => {
    const asked: Array<string | undefined> = [];
    const bundleFor = (insurerId?: string) => {
      asked.push(insurerId);
      return bundleOn(g2.as_of);
    };
    const outcomes = calculateAll(
      g2.request,
      [{}, { insurer_id: "t-insurer" }, { overrides: { zone: "Z" } as never }],
      bundleFor,
      options,
    );
    expect(asked).toEqual([undefined, "t-insurer", undefined]);
    expect(outcomes.map((o) => o.ok)).toEqual([true, true, false]);
    const expected = serialise(calculate(g2.request, bundleOn(g2.as_of), options));
    const first = must(outcomes[0], "first column");
    expect(first.ok && serialise(first.result).totals).toEqual(expected.totals);
    const third = must(outcomes[2], "third column");
    expect(third.ok ? undefined : third.error).toBeInstanceOf(CalcError);
  });

  it("an error outside the CalcError family is not swallowed", () => {
    expect(() =>
      calculateAll(g2.request, [{}], () => {
        throw new Error("t bundle failure");
      }, options),
    ).toThrow("t bundle failure");
  });
});
