// CC-09 step 6 `cng_kit` (specs/15 "## CC-09"; doc 03 §4 step 5; calc-rules §3; OQ-13).
import { Money } from "../../domain/index.js";
import type { Step } from "../step.js";
import { addPreNcbLine, isOdVariant, isTpVariant, need } from "../util.js";

export const cngKit: Step = {
  code: "cng_kit",
  applies: (c) => {
    const kit = c.request.inputs.cng_lpg_kit;
    const fuel = c.request.inputs.fuel;
    const offered = c.capability.features.cng_kit;
    return offered !== null && fuel !== undefined && offered.fuels.includes(fuel) && kit !== undefined && kit.type !== "none";
  },
  run(c) {
    const kit = need(c.request.inputs.cng_lpg_kit, "cng_lpg_kit");
    if (isOdVariant(c)) {
      if (kit.type === "external") {
        const value = Money.of(need(kit.kit_value, "cng_lpg_kit.kit_value"));
        const rate = c.params.percent("cng_own_damage_percent");
        addPreNcbLine(c, { code: "cng_own_damage", amount: value.times(rate), base: value, rate });
      } else {
        // Inbuilt kit, value not separately known: a percentage of basic OD. (confirm) tariff IMT 25.
        const rate = c.params.percent("cng_inbuilt_own_damage_percent");
        addPreNcbLine(c, { code: "cng_own_damage", amount: c.acc.basicOd.times(rate), base: c.acc.basicOd, rate });
      }
    }
    if (isTpVariant(c)) c.held.cngTp = { amount: c.params.money("cng_third_party") };
  },
};
