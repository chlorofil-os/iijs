import { describe, expect, it } from "vitest";
import { getCapability, toClassSchema, type OptionLists } from "../capability/index.js";
import { validateRequest } from "./index.js";

const car = getCapability("private-car");
const options: OptionLists = {
  ncbPercents: ["0", "25"], loadingPercents: ["0"], voluntaryDeductibles: [],
  passengerCoverAmounts: [], discountPercentRange: { min: "0", max: "50" },
};
const request = {
  vehicle_class: "private-car", policy_variant: "comprehensive",
  inputs: { vehicle_age: "new", zone: "A", fuel: "non-ev", cc_band: 1,
    insured_value: "500000", ncb_transfer: true, ncb_pct: 25 },
};
const enabled = { ...options, ncbTransferEnabled: true };

describe("transferable NCB", () => {
  it("requires both a published capability and an explicit selection", () => {
    expect(validateRequest(request, car, options).ok).toBe(false);
    expect(validateRequest(request, car, enabled).ok).toBe(true);
    for (const changes of [{ ncb_transfer: false }, { ncb_transfer: "true" }, { ncb_pct: 33 }, { vehicle_age: 1 }]) {
      expect(validateRequest({ ...request, inputs: { ...request.inputs, ...changes } }, car, enabled).ok).toBe(false);
    }
  });

  it("only offers the transfer control when enabled", () => {
    const offers = (lists: OptionLists) =>
      toClassSchema(car, lists).fields.some((field) => field.field === "inputs.ncb_transfer");
    expect(offers(options)).toBe(false);
    expect(offers(enabled)).toBe(true);
  });
});
