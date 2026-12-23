// CC-09 step 12 `addons` (specs/15 "## CC-09"; doc 03 §4 step 11): after NCB and discount, untouched by both.
import { Money, Percent } from "../../domain/index.js";
import { priceAddon } from "../../helpers/index.js";
import { addonLineCode } from "../../result/index.js";
import { MissingTariffError } from "../../tariff/index.js";
import type { Step } from "../step.js";
import { addLine, insuredValueOf, isOdVariant } from "../util.js";

export const addons: Step = {
  code: "addons",
  applies: (c) =>
    isOdVariant(c) && c.capability.features.zero_dep !== null && Object.keys(c.request.inputs.addons ?? {}).length > 0,
  run(c) {
    const selected = c.request.inputs.addons ?? {};
    const insuredValue = insuredValueOf(c);
    // Capability order, so the lines come in a fixed order whatever the order of the request keys.
    for (const code of c.capability.features.zero_dep?.addons ?? []) {
      const input = (selected as Record<string, { amount?: string; pct_of_idv?: string; pct_of_od?: string } | undefined>)[code];
      if (input === undefined) continue;
      const price = priceAddon(
        code,
        {
          ...(input.amount !== undefined ? { amount: Money.of(input.amount) } : {}),
          ...(input.pct_of_idv !== undefined ? { pctOfIdv: Percent.of(input.pct_of_idv) } : {}),
          ...(input.pct_of_od !== undefined ? { pctOfOd: Percent.of(input.pct_of_od) } : {}),
        },
        { insuredValue, basicOd: c.acc.basicOd, params: c.params },
      );
      // No silent zero: a selected add-on with no user value and no parameter cannot be priced.
      if (price === null) {
        throw new MissingTariffError(`rate card ${c.card.rateCardCode}: no price for add-on ${code} of ${c.capability.cls}`);
      }
      const line = addLine(c, {
        code: addonLineCode(code),
        amount: price.amount,
        ...(price.base !== undefined ? { base: price.base } : {}),
        ...(price.rate !== undefined ? { rate: price.rate } : {}),
      });
      c.acc.addons = c.acc.addons.plus(line.amount);
    }
  },
};
