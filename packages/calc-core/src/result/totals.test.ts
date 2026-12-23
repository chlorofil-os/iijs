import { expect, it } from "vitest";
import { Money, Percent, type RoundingPolicyCode } from "../domain/index.js";
import type { RegulatoryGuideline } from "../guideline/index.js";
import { getRoundingPolicy } from "../rounding/index.js";
import { PAYABLE_SECTION } from "./line-codes.js";
import { buildTotals, makeLine, type LineContext } from "./totals.js";
import type { Totals } from "./types.js";

const guideline: RegulatoryGuideline = {
  guidelineCode: "TEST", validFrom: "2022-01-01", checksum: "test", overrideRules: [],
  disclosureRules: [{ vehicleClass: "*", premiumLineCode: "*", sectionCode: "premiums",
    sectionLabel: "Premiums", sortOrder: 1, isMandatory: true, isOptionFormRequired: false }],
};

const twoSections: RegulatoryGuideline = {
  guidelineCode: "TEST2", validFrom: "2022-01-01", checksum: "test2", overrideRules: [],
  disclosureRules: [
    { vehicleClass: "*", premiumLineCode: "*", sectionCode: "od", sectionLabel: "Own Damage", sortOrder: 1,
      isMandatory: false, isOptionFormRequired: false },
    { vehicleClass: "*", premiumLineCode: "basic_third_party", sectionCode: "tp", sectionLabel: "Liability",
      sortOrder: 2, isMandatory: true, isOptionFormRequired: false },
  ],
};

function price(rounding: RoundingPolicyCode, amounts: readonly [Money, Money], rate: Percent, rules = guideline) {
  const ctx: LineContext = { guideline: rules, cls: "private-car", policy: getRoundingPolicy(rounding) };
  const lines = (["basic_od", "basic_third_party"] as const).map((code, i) =>
    makeLine({ code, amount: amounts[i] ?? Money.of("0"), tax_group: code }, ctx));
  const groups = lines.map(l => ({ group: l.code, rate, base: l.amount, amount: ctx.policy.tax(l.amount.times(rate)) }));
  const tax = { groups, total: groups.reduce((sum, g) => sum.plus(g.amount), Money.of("0")) };
  return buildTotals(lines, tax, ctx);
}

const sectionSum = (totals: Totals): Money =>
  totals.disclosure_sections.reduce((sum, s) => sum.plus(s.amount), Money.of("0"));

it("keeps the full-precision payable but reconciles individual GST groups and premium lines", () => {
  const half = Money.of("1.01").times(Percent.of("50"));
  const { totals, lines } = price("END_HALF_UP", [half, half], Percent.of("1"));
  // Two exact 0.505 premiums and two 0.00505 taxes give 1.0201. The printed amounts total 1.04.
  expect(totals.final_premium.toString()).toBe("1.02");
  expect(totals.net_premium.toString()).toBe("1.02");
  expect(totals.gst_total.toString()).toBe("0.02");
  // The adjustment is outside every premium section: the sections sum to net.
  expect(totals.disclosure_sections).toHaveLength(1);
  expect(totals.disclosure_sections[0]?.amount.toString()).toBe("1.02");
  expect(lines.at(-1)?.code).toBe("round_off");
  expect(lines.at(-1)?.amount.toString()).toBe("-0.02");
  expect(lines.at(-1)?.tax_group).toBeUndefined();
  expect(lines.at(-1)?.disclosure_section).toBe(PAYABLE_SECTION);
});

it.each([["0.25", "1.00", "0.50"], ["0.53", "1.00", "-0.06"]])(
  "adds a signed whole-rupee adjustment for two %s premiums", (amount, final, difference) => {
    const { lines, totals } = price("WHOLE_RUPEE_HALF_UP", [Money.of(amount), Money.of(amount)], Percent.of("0"));
    expect(lines.at(-1)?.code).toBe("round_off");
    expect(lines.at(-1)?.amount.toString()).toBe(difference);
    expect(totals.final_premium.toString()).toBe(final);
    expect(sectionSum(totals).toString()).toBe(totals.net_premium.toString());
  },
);

it("keeps the whole-rupee adjustment out of both premium sections", () => {
  const { lines, totals } = price("WHOLE_RUPEE_HALF_UP", [Money.of("100.30"), Money.of("50.20")], Percent.of("18"), twoSections);
  // GST 18.054 → 18.05 and 9.036 → 9.04; payable 150.50 + 27.09 = 177.59, rounded to 178.
  expect(totals.disclosure_sections.map(s => [s.code, s.amount.toString()])).toEqual([["od", "100.30"], ["tp", "50.20"]]);
  expect(sectionSum(totals).toString()).toBe("150.50");
  expect(totals.net_premium.toString()).toBe("150.50");
  expect(totals.gst_total.toString()).toBe("27.09");
  expect(totals.final_premium.toString()).toBe("178.00");
  const roundOff = lines.filter(l => l.code === "round_off");
  expect(roundOff).toHaveLength(1);
  expect(roundOff[0]?.amount.toString()).toBe("0.41");
  expect(roundOff[0]?.section).toBe("OTHER");
  expect(roundOff[0]?.disclosure_section).toBe(PAYABLE_SECTION);
  expect(roundOff[0]?.tax_group).toBeUndefined();
  expect(totals.disclosure_sections.some(s => s.code === PAYABLE_SECTION)).toBe(false);
  expect(totals.net_premium.plus(totals.gst_total).plus(roundOff[0]?.amount ?? Money.of("0")).toString()).toBe("178.00");
});

it("does not add a redundant adjustment to exact paise totals", () => {
  const { lines, totals } = price("LINE_HALF_UP", [Money.of("1.00"), Money.of("1.00")], Percent.of("18"));
  expect(lines).toHaveLength(2);
  expect(totals.final_premium.toString()).toBe("2.36");
});
