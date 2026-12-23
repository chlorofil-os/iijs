// CC-03 tariff: parseRateCard, canonicalise and RateCardRegistry (specs/15 "## CC-03" behaviour 1, 7, 8 and LLD
// Tests: "canonical output is byte-identical for two differently ordered inputs").
import { describe, expect, it } from "vitest";
import { RateCardRegistry, TariffFormatError, canonicalise, parseRateCard } from "./index.js";

const bands = [
  { vehicleClass: "private-car", bandKind: "engine_capacity", bandCode: "1", lower: "0", upper: "1000" },
  { vehicleClass: "private-car", bandKind: "engine_capacity", bandCode: "2", lower: "1000.000", upper: "1500.000" },
  { vehicleClass: "private-car", bandKind: "engine_capacity", bandCode: "3", lower: "1500.000", upper: null },
  { vehicleClass: "private-car", bandKind: "age", bandCode: "upto5", lower: "0.000", upper: "6.000" },
];
const ownDamageRates = [
  { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "1", rate: "3.127", isReviewRequired: false },
  { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "2", rate: "3.28", isReviewRequired: false },
  { vehicleClass: "private-car", zone: "B", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "1", rate: "3.039", isReviewRequired: false },
];
const thirdPartyAmounts = [
  { vehicleClass: "private-car", component: "basic_third_party", powertrain: "non_electric", subclass: "-", bandCode: "2", tenureYears: 1, amount: "3221", isReviewRequired: false },
  { vehicleClass: "private-car", component: "basic_third_party", powertrain: "non_electric", subclass: "-", bandCode: "2", tenureYears: 3, amount: "10640.00", isReviewRequired: false },
  { vehicleClass: "private-car", component: "basic_third_party", powertrain: "electric", subclass: "-", bandCode: "2", tenureYears: 1, amount: "2904.00", isReviewRequired: false },
];
const parameters = [
  { vehicleClass: "*", parameterKey: "legal_liability_per_employee", value: "50", unit: "rupees" },
  { vehicleClass: "private-car", parameterKey: "legal_liability_employees_max", value: "1.000", unit: "count" },
  { vehicleClass: "*", parameterKey: "accessories_percent", value: "4.000", unit: "percent" },
];
const taxRules = [
  { vehicleClass: "*", premiumLineCode: "*", taxGroupCode: "STD", rate: "18.000" },
  { vehicleClass: "gcv-four-wheeler", premiumLineCode: "basic_third_party", taxGroupCode: "GOODS_TP", rate: "12" },
];

const document = {
  rateCardCode: "RC-TEST",
  validFrom: "2022-06-01",
  validTo: "2024-01-05",
  checksum: "-",
  bands,
  ownDamageRates,
  thirdPartyAmounts,
  parameters,
  taxRules,
};

/** The same content: every table reversed, the keys of the document and of every row in another order. */
function reordered(): unknown {
  const reverseKeys = (row: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(row).reverse());
  return {
    taxRules: [...taxRules].reverse().map(reverseKeys),
    parameters: [...parameters].reverse().map(reverseKeys),
    thirdPartyAmounts: [...thirdPartyAmounts].reverse().map(reverseKeys),
    ownDamageRates: [...ownDamageRates].reverse().map(reverseKeys),
    bands: [...bands].reverse().map(reverseKeys),
    checksum: "-",
    validTo: "2024-01-05",
    validFrom: "2022-06-01",
    rateCardCode: "RC-TEST",
  };
}

describe("canonicalise", () => {
  it("is byte-identical for two differently ordered inputs", () => {
    const a = canonicalise(parseRateCard(document));
    const b = canonicalise(parseRateCard(reordered()));
    expect(b).toBe(a);
  });

  it("is the same for a document given as JSON text", () => {
    expect(canonicalise(parseRateCard(JSON.stringify(document)))).toBe(canonicalise(parseRateCard(document)));
  });

  it("writes numbers as their fixed-scale strings", () => {
    const text = canonicalise(parseRateCard(document));
    expect(text).toContain('"3.280"');
    expect(text).toContain('"3221.00"');
    expect(text).toContain('"1000.000"');
    expect(text).toContain('"12.000"');
    expect(text).toContain('"50.000"');
  });

  it("changes when a value changes", () => {
    const changed = { ...document, ownDamageRates: [{ ...ownDamageRates[0], rate: "3.128" }, ...ownDamageRates.slice(1)] };
    expect(canonicalise(parseRateCard(changed))).not.toBe(canonicalise(parseRateCard(document)));
  });

  it("does not depend on the carried checksum", () => {
    expect(canonicalise(parseRateCard({ ...document, checksum: "abc" }))).toBe(canonicalise(parseRateCard(document)));
  });
});

describe("parseRateCard", () => {
  const card = parseRateCard(document);

  it("converts every number from its decimal string", () => {
    expect(card.ownDamageRates[1]?.rate.toString()).toBe("3.280");
    expect(card.thirdPartyAmounts[0]?.amount.toString()).toBe("3221.00");
    expect(card.bands[0]?.lower).toBe("0.000");
    expect(card.bands[0]?.upper).toBe("1000.000");
    expect(card.bands[2]?.upper).toBeUndefined();
    expect(card.parameters[0]?.value).toBe("50.000");
    expect(card.validTo).toBe("2024-01-05");
  });

  it("deep-freezes the card", () => {
    expect(Object.isFrozen(card)).toBe(true);
    expect(Object.isFrozen(card.bands)).toBe(true);
    expect(Object.isFrozen(card.bands[0])).toBe(true);
    expect(Object.isFrozen(card.ownDamageRates)).toBe(true);
    expect(Object.isFrozen(card.ownDamageRates[0])).toBe(true);
    expect(Object.isFrozen(card.thirdPartyAmounts[0])).toBe(true);
    expect(Object.isFrozen(card.parameters[0])).toBe(true);
    expect(Object.isFrozen(card.taxRules)).toBe(true);
    expect(Object.isFrozen(card.taxRules[0])).toBe(true);
  });

  it("exposes the tax rules as data", () => {
    expect(card.taxRules.map((r) => [r.vehicleClass, r.premiumLineCode, r.taxGroupCode, r.rate.toString()])).toEqual([
      ["*", "*", "STD", "18.000"],
      ["gcv-four-wheeler", "basic_third_party", "GOODS_TP", "12.000"],
    ]);
  });

  it("throws TariffFormatError on a malformed document", () => {
    const malformed: unknown[] = [
      "{not json",
      null,
      [],
      { ...document, bands: undefined },
      { ...document, validFrom: "2022-02-30" },
      { ...document, validTo: "2022-06-01" },
      { ...document, ownDamageRates: [{ ...ownDamageRates[0], rate: 3.127 }] },
      { ...document, ownDamageRates: [{ ...ownDamageRates[0], rate: "1e3" }] },
      { ...document, thirdPartyAmounts: [{ ...thirdPartyAmounts[0], amount: "3221.005" }] },
      { ...document, ownDamageRates: [{ ...ownDamageRates[0], zone: "D" }] },
      { ...document, ownDamageRates: [{ ...ownDamageRates[0], powertrain: null }] },
      { ...document, bands: [{ ...bands[0], bandKind: "weight" }] },
      { ...document, ownDamageRates: [ownDamageRates[0], ownDamageRates[0]] },
    ];
    for (const doc of malformed) {
      expect(() => parseRateCard(doc)).toThrow(TariffFormatError);
    }
  });
});

describe("RateCardRegistry", () => {
  it("holds cards keyed by (rateCardCode, checksum) and fetches nothing", () => {
    const registry = new RateCardRegistry();
    const first = parseRateCard({ ...document, checksum: "aaa" });
    const second = parseRateCard({ ...document, checksum: "bbb" });
    registry.add(first);
    registry.add(second);
    expect(registry.get("RC-TEST", "aaa")).toBe(first);
    expect(registry.get("RC-TEST", "bbb")).toBe(second);
    expect(registry.get("RC-TEST", "ccc")).toBeUndefined();
    expect(registry.get("RC-OTHER", "aaa")).toBeUndefined();
  });
});
