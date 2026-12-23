// CC-09 step 4 `bus_passenger_load` (specs/15 "## CC-09"; doc 03 §4 step 8a, §9; OQ-10).
import { resolveBand } from "../../tariff/index.js";
import type { Step } from "../step.js";
import { addPreNcbLine, isOdVariant, need } from "../util.js";

export const busPassengerLoad: Step = {
  code: "bus_passenger_load",
  applies: (c) => isOdVariant(c) && c.capability.features.bus_passenger_load,
  run(c) {
    // The seating band is data: the card's seating_capacity bands of the class, keyed by the declared passenger
    // seats (not passengers plus employees). (confirm) The seed has no seating bands for pcv-bus yet; its
    // parameters are `own_damage_passenger_load.<upto18|19to36|37to60|over60>`, so the band codes must match.
    const seats = need(c.request.inputs.passenger_cover?.count, "passenger_cover.count");
    const band = resolveBand(c.card, c.capability.cls, "seating_capacity", String(seats));
    addPreNcbLine(c, { code: "bus_passenger_load", amount: c.params.money(`own_damage_passenger_load.${band}`) });
  },
};
