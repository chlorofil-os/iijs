// CC-13 property invariants (specs/15 "## CC-13" behaviour 3, 5; doc 10 §4; NFR-1) over seeded generators.
import { describe, expect, it } from "vitest";
import { CalcError, Money, Percent, allCapabilities, calculate, optionsFor, serialise } from "../src/index.js";
import type { Capability, QuoteRequest, SerialisedCalcResult } from "../src/index.js";
import { bundleOn, guideline, rateCard } from "./fixtures/tariff.js";
import { cloneRequest, createRandom, generateCase, testSeed } from "./generators.js";
import type { GeneratedCase } from "./generators.js";

const SEED = testSeed();
const RUNS = 200;
const MONEY = /^-?\d+\.\d{2}$/;
const RATE = /^-?\d+\.\d{3}$/;

function price(c: GeneratedCase): SerialisedCalcResult {
  return serialise(calculate(c.request, bundleOn(c.asOf), { asOf: c.asOf, rounding: c.rounding }));
}

function sum(amounts: readonly string[]): Money {
  return amounts.reduce((total, a) => total.plus(Money.of(a)), Money.of("0"));
}

/** Runs `check` on RUNS cases from a generator seeded by SEED and the property name, and names the case on failure. */
function forAll(name: string, make: (rng: ReturnType<typeof createRandom>) => GeneratedCase, check: (c: GeneratedCase) => void) {
  it(name, () => {
    const rng = createRandom((SEED ^ hash(name)) >>> 0);
    for (let run = 0; run < RUNS; run++) {
      const c = make(rng);
      try {
        check(c);
      } catch (error) {
        throw new Error(
          `${name}: run ${run}, seed ${SEED}\n${JSON.stringify(c)}\n${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  });
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function withInputs(c: GeneratedCase, change: (inputs: Record<string, unknown>) => void): GeneratedCase {
  const request = cloneRequest(c.request);
  change(request.inputs as unknown as Record<string, unknown>);
  return { ...c, request };
}

const hasEv = (c: Capability) => c.fuels.includes("ev") && c.fuels.includes("non-ev");

describe(`calc-core properties (seed ${SEED})`, () => {
  forAll(
    "liability only has no OD line and total_od 0; own damage only has no TP line and total_tp 0",
    (rng) => generateCase(rng, { variants: ["liability_only", "own_damage_only"] }),
    (c) => {
      const r = price(c);
      if (c.request.policy_variant === "liability_only") {
        expect(r.lines.filter((l) => l.section === "OD")).toEqual([]);
        expect(r.totals.total_od).toBe("0.00");
      } else {
        expect(r.lines.filter((l) => l.section === "TP")).toEqual([]);
        expect(r.totals.total_tp).toBe("0.00");
      }
    },
  );

  forAll(
    "a higher NCB never raises the premium",
    (rng) => generateCase(rng, { variants: ["comprehensive", "own_damage_only"], rounding: "LINE_HALF_UP", used: true }),
    (c) => {
      const percents = optionsFor(bundleOn(c.asOf), c.request.vehicle_class)
        .ncbPercents.map(Number)
        .sort((a, b) => a - b);
      let previous: Money | undefined;
      for (const pct of percents) {
        const final = Money.of(price(withInputs(c, (i) => (i["ncb_pct"] = pct))).totals.final_premium);
        if (previous !== undefined) expect(final.cmp(previous)).toBeLessThanOrEqual(0);
        previous = final;
      }
    },
  );

  forAll(
    "a higher insured value never lowers OD",
    (rng) => generateCase(rng, { variants: ["comprehensive", "own_damage_only"], rounding: "LINE_HALF_UP" }),
    (c) => {
      const value = Money.of(c.request.inputs.insured_value ?? "0");
      const higher = value.plus(value.times(Percent.of("13")).roundHalfUp(2)).plus(Money.of("1"));
      const low = Money.of(price(c).totals.total_od);
      const high = Money.of(price(withInputs(c, (i) => (i["insured_value"] = higher.toString()))).totals.total_od);
      expect(high.cmp(low)).toBeGreaterThanOrEqual(0);
    },
  );

  forAll(
    "EV TP is not above non-EV TP unless a used cell is flagged",
    (rng) =>
      generateCase(rng, {
        classes: allCapabilities().filter(hasEv),
        variants: ["comprehensive", "liability_only"],
        rounding: "LINE_HALF_UP",
      }),
    (c) => {
      const asFuel = (fuel: "ev" | "non-ev") =>
        price(
          withInputs(c, (i) => {
            const band = i["cc_band"] ?? i["kw_band"];
            delete i["cc_band"];
            delete i["kw_band"];
            delete i["cng_lpg_kit"];
            i["fuel"] = fuel;
            if (band !== undefined) i[fuel === "ev" ? "kw_band" : "cc_band"] = band;
          }),
        );
      const ev = asFuel("ev");
      const nonEv = asFuel("non-ev");
      const flagged = [...ev.lines, ...nonEv.lines].some((l) => l.section === "TP" && l.is_review_required === true);
      if (!flagged) expect(Money.of(ev.totals.total_tp).cmp(Money.of(nonEv.totals.total_tp))).toBeLessThanOrEqual(0);
    },
  );

  forAll(
    "lines per section sum to the totals; amounts are 2 dp and rates 3 dp strings",
    (rng) => generateCase(rng),
    (c) => {
      const r = price(c);
      for (const l of r.lines) {
        expect(l.amount).toMatch(MONEY);
        if (l.base !== undefined) expect(l.base).toMatch(MONEY);
        if (l.rate !== undefined) expect(l.rate).toMatch(RATE);
      }
      const t = r.totals;
      for (const a of [t.total_od, t.total_tp, t.net_premium, t.gst_total, t.final_premium]) expect(a).toMatch(MONEY);
      for (const g of t.gst) {
        expect(g.base).toMatch(MONEY);
        expect(g.rate).toMatch(RATE);
        expect(g.amount).toMatch(MONEY);
      }
      for (const s of t.disclosure_sections) expect(s.amount).toMatch(MONEY);

      const premium = r.lines.filter((l) => l.code !== "round_off");
      const amounts = (section: string) => premium.filter((l) => l.section === section).map((l) => l.amount);
      expect(sum(amounts("OD")).toString()).toBe(t.total_od);
      expect(sum(amounts("TP")).toString()).toBe(t.total_tp);
      expect(Money.of(t.total_od).plus(Money.of(t.total_tp)).plus(sum(amounts("OTHER"))).toString()).toBe(t.net_premium);
      expect(sum(t.disclosure_sections.map((s) => s.amount)).toString()).toBe(t.net_premium);
      for (const s of t.disclosure_sections) {
        expect(sum(premium.filter((l) => l.disclosure_section === s.code).map((l) => l.amount)).toString()).toBe(s.amount);
      }
    },
  );

  forAll(
    "final = net + Σ gst (+ round_off), and each GST amount is round(group base × rate)",
    (rng) => generateCase(rng),
    (c) => {
      const r = price(c);
      const t = r.totals;
      const roundOff = r.lines.filter((l) => l.code === "round_off").map((l) => l.amount);
      expect(roundOff.length).toBeLessThanOrEqual(1);
      for (const a of roundOff) expect(Money.of(a).isZero()).toBe(false);
      expect(sum(t.gst.map((g) => g.amount)).toString()).toBe(t.gst_total);
      expect(Money.of(t.net_premium).plus(Money.of(t.gst_total)).plus(sum(roundOff)).toString()).toBe(t.final_premium);
      // END_HALF_UP keeps the group base at full precision, so the printed base cannot reproduce its GST.
      if (c.rounding !== "END_HALF_UP") {
        for (const g of t.gst) {
          expect(Money.of(g.base).times(Percent.of(g.rate)).roundHalfUp(2).toString()).toBe(g.amount);
        }
      }
    },
  );

  forAll(
    "the same request twice gives the same bytes",
    (rng) => generateCase(rng),
    (c) => {
      const first = JSON.stringify(price(c));
      expect(JSON.stringify(price(c))).toBe(first);
      expect(JSON.stringify(price({ ...c, request: cloneRequest(c.request) }))).toBe(first);
    },
  );

  describe("an invalid combination raises a typed error, never a zero and never an untyped exception", () => {
    const failure = (run: () => unknown): CalcError => {
      let result: unknown;
      try {
        result = run();
      } catch (error) {
        expect(error).toBeInstanceOf(CalcError);
        return error as CalcError;
      }
      throw new Error(`priced an invalid request: ${JSON.stringify(result)}`);
    };
    const priceRequest = (c: GeneratedCase, request: QuoteRequest) =>
      calculate(request, bundleOn(c.asOf), { asOf: c.asOf, rounding: c.rounding });

    forAll(
      "zone C where the class has no zone C",
      (rng) =>
        generateCase(rng, {
          classes: allCapabilities().filter((c) => !c.zones.includes("C")),
          variants: ["comprehensive", "own_damage_only"],
        }),
      (c) => {
        const bad = withInputs(c, (i) => (i["zone"] = "C"));
        expect(failure(() => priceRequest(c, bad.request)).code).toBe("unsupported_combination");
      },
    );

    forAll(
      "a policy variant the class does not offer",
      (rng) => generateCase(rng, { classes: allCapabilities().filter((c) => !c.variants.includes("own_damage_only")) }),
      (c) => {
        const request = { ...cloneRequest(c.request), policy_variant: "own_damage_only" } as QuoteRequest;
        expect(failure(() => priceRequest(c, request)).code).toBe("unsupported_combination");
      },
    );

    forAll(
      "an unknown field, a field the class does not offer, an NCB outside the list, an age outside the vocabulary",
      (rng) => generateCase(rng, { variants: ["comprehensive", "own_damage_only"], used: true }),
      (c) => {
        const cap = allCapabilities().find((x) => x.cls === c.request.vehicle_class) as Capability;
        const mutations: Array<(i: Record<string, unknown>) => void> = [
          (i) => (i["colour"] = "red"),
          (i) => (i["vehicle_age"] = 0),
          (i) => (i["insured_value"] = 500000),
        ];
        if (!cap.features.pillion_pa) mutations.push((i) => (i["pillion_pa"] = true));
        if (cap.features.ncb) mutations.push((i) => (i["ncb_pct"] = 30));
        for (const mutate of mutations) {
          expect(failure(() => priceRequest(c, withInputs(c, mutate).request)).code).toBe("validation_failed");
        }
      },
    );

    forAll(
      "a date the card is not in force on",
      (rng) => ({ ...generateCase(rng), asOf: "2022-05-31" }),
      (c) => {
        const bundle = { rateCard: rateCard("RC-2022-23"), guideline: guideline("IRDAI-BASE-2022") };
        const error = failure(() => calculate(c.request, bundle, { asOf: c.asOf, rounding: c.rounding }));
        expect(error.code).toBe("tariff_missing");
      },
    );
  });
});

