// CC-13 snapshot recompute (specs/15 "## CC-13" behaviour 4; doc 10 §4 "recompute stored quote from meta";
// ADR-05): serialise a result, rebuild the bundle from the codes and checksums in `meta`, recompute from `inputs`
// with `meta.as_of` and `meta.rounding`, and require byte equality.
import { describe, expect, it } from "vitest";
import { calculate, serialise } from "../src/index.js";
import type { QuoteRequest, SerialisedCalcResult } from "../src/index.js";
import { bundleFromMeta, bundleOn } from "./fixtures/tariff.js";
import { loadVectors } from "./fixtures/vector.js";
import { createRandom, generateCase, testSeed } from "./generators.js";

const SEED = testSeed();
const RUNS = 200;

/** The stored document: what `quotes.premium_lines` and the API carry. */
function store(request: QuoteRequest, asOf: string, rounding: SerialisedCalcResult["meta"]["rounding"]): string {
  return JSON.stringify(serialise(calculate(request, bundleOn(asOf), { asOf, rounding })));
}

/** Recomputes a stored document from itself alone. */
function recompute(stored: string): string {
  const doc = JSON.parse(stored) as SerialisedCalcResult<QuoteRequest>;
  const bundle = bundleFromMeta(doc.meta);
  return JSON.stringify(serialise(calculate(doc.inputs, bundle, { asOf: doc.meta.as_of, rounding: doc.meta.rounding })));
}

describe("snapshot recompute", () => {
  for (const v of loadVectors()) {
    it(`${v.id}: recomputing the stored result from its meta gives the same bytes`, () => {
      const stored = store(v.request, v.as_of, v.rounding);
      expect(recompute(stored)).toBe(stored);
    });
  }

  it(`generated requests (seed ${SEED}): recomputing from meta gives the same bytes`, () => {
    const rng = createRandom(SEED);
    for (let run = 0; run < RUNS; run++) {
      const c = generateCase(rng);
      const stored = store(c.request, c.asOf, c.rounding);
      const again = recompute(stored);
      if (again !== stored) {
        throw new Error(`run ${run}, seed ${SEED}: ${JSON.stringify(c)}\nstored ${stored}\nagain  ${again}`);
      }
    }
  });
});
