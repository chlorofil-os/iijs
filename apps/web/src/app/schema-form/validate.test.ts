// WEB-04 schema-form tests (specs/19 "## WEB-04" behaviour 7, 8 and Errors; quote-flow-rules §3):
// number cleaning and the client validation through CC-06 `validateRequest`.
import type { FieldSchema } from "@calc-v2/calc-core";
import { describe, expect, it } from "vitest";
import { answered, CLASSES, COMPREHENSIVE_CHAIN, LISTS, schemaOf, withAnswers } from "./fixtures";
import { cleanNumber, validateForm } from "./validate";
import type { FormValue } from "./value";

const field = (path: string): FieldSchema => {
  const found = schemaOf("private-car").fields.find((f) => f.field === path);
  if (found === undefined) throw new Error(`no field ${path}`);
  return found;
};
const money = field("inputs.insured_value");
const count = field("inputs.passenger_cover.count");
const percent = schemaOf("private-car").fields.find((f) => f.field === "inputs.adjustment.pct" && f.type === "decimal") as FieldSchema;

describe("cleanNumber (behaviour 7)", () => {
  it.each([
    ["550000", "550000"],
    ["5,50,000", "550000"],
    ["₹ 5,50,000.50", "550000.50"],
    ["12a3", "123"],
    ["-250", "250"],
    ["1.234", "1.23"],
    ["1.2.3", "1.23"],
    [".5", "0.5"],
    ["abc", ""],
    ["", ""],
  ])("money %j → %j (digits, one decimal point, at most 2 decimals)", (typed, cleaned) => {
    expect(cleanNumber(typed, money)).toBe(cleaned);
  });

  it("a whole-number field takes digits only", () => {
    expect(cleanNumber("12", count)).toBe("12");
    expect(cleanNumber("1x2", count)).toBe("12");
    expect(cleanNumber("3.", count)).toBe("3");
  });

  it("a percentage takes the field's 3 decimals", () => {
    expect(cleanNumber("12.3456", percent)).toBe("12.345");
  });
});

describe("validateForm (behaviour 8)", () => {
  const car = schemaOf("private-car");

  it.each(CLASSES)("%s: a filled comprehensive form has no error", (cls) => {
    const extra = cls === "pcv-bus" ? [["inputs.passenger_cover.count", 30] as const] : [];
    const value = withAnswers(answered(cls, COMPREHENSIVE_CHAIN[cls]), extra);
    expect(validateForm(schemaOf(cls), LISTS, value)).toEqual({ errors: {}, required: new Set() });
  });

  it("a missing control is a required error, listed apart, under its field path", () => {
    const value = answered("private-car", COMPREHENSIVE_CHAIN["private-car"].slice(0, 1));
    const { errors, required } = validateForm(car, LISTS, value);
    expect(required.has("inputs.zone")).toBe(true);
    expect(errors["inputs.zone"]).toHaveLength(1);
  });

  it("an insured value of zero is an error under inputs.insured_value, not a required one", () => {
    const value = withAnswers(answered("private-car", COMPREHENSIVE_CHAIN["private-car"]), [["inputs.insured_value", "0"]]);
    const { errors, required } = validateForm(car, LISTS, value);
    expect(errors["inputs.insured_value"]).toHaveLength(1);
    expect(required.has("inputs.insured_value")).toBe(false);
  });

  it("a discount above 100 is an error under the adjustment percentage", () => {
    const value = withAnswers(answered("private-car", COMPREHENSIVE_CHAIN["private-car"]), [
      ["inputs.adjustment.type", "discount"],
      ["inputs.adjustment.pct", "120"],
    ]);
    expect(Object.keys(validateForm(car, LISTS, value).errors)).toEqual(["inputs.adjustment.pct"]);
  });

  it.each(CLASSES)("%s: a malformed value gives errors, never an exception", (cls) => {
    const junk = {
      vehicle_class: cls,
      policy_variant: "comprehensive",
      inputs: { zone: 7, vehicle_age: "old", insured_value: 5000, addons: { zero_dep: { amount: 1 } } },
    } as unknown as FormValue;
    expect(() => validateForm(schemaOf(cls), LISTS, junk)).not.toThrow();
    expect(Object.keys(validateForm(schemaOf(cls), LISTS, junk).errors).length).toBeGreaterThan(0);
  });
});
