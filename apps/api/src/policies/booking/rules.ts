/** POL-02 the booking rules of doc 04 §2.2, without a database: what a policy must look like before it is stored. */
import { z } from "zod";
import { isoDate, money } from "../../platform/http/index.js";
import { policyholderSchema } from "../policyholders/index.js";

const amount = money;
const registration = z.string().max(30).transform((value) => value.toUpperCase().replace(/[\s-]+/g, ""))
  .pipe(z.string().regex(/^(?:[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/, "Not a vehicle number"));

export const motorSchema = z.strictObject({
  cover_type: z.enum(["comprehensive", "liability_only", "own_damage_only"]),
  vehicle_class_code: z.enum(["two-wheeler", "two-wheeler-pcv", "private-car", "pcv-taxi", "pcv-three-wheeler", "pcv-bus", "gcv-three-wheeler", "gcv-four-wheeler", "misc-d"]),
  vehicle_subtype: z.string().max(40).nullable().optional(),
  fuel_type: z.enum(["petrol", "diesel", "cng_lpg", "electric"]),
  vehicle_registration_number: registration,
  vehicle_make: z.string().trim().min(1).max(100),
  vehicle_model: z.string().trim().min(1).max(100),
  seat_count: z.number().int().min(1).max(200),
  engine_capacity_cc: z.number().int().min(1).max(30_000).nullable().optional(),
  own_damage_premium_amount: amount,
  third_party_premium_amount: amount,
});
export type MotorInput = z.output<typeof motorSchema>;

export const policySchema = z.strictObject({
  insurer_policy_number: z.string().max(100).transform((value) => value.trim().toUpperCase()).pipe(z.string().min(1).regex(/^[A-Z0-9][A-Z0-9 ./_-]*$/, "Not a policy number")),
  line_of_business: z.enum(["motor", "health", "non_motor"]),
  product: z.string().max(40).nullable().optional(),
  net_premium_amount: amount,
  payment_type: z.enum(["online", "cut_and_pay"]).default("online"),
  policy_start_on: isoDate,
  policy_end_on: isoDate,
  issued_on: isoDate.nullable().optional(),
  sum_insured_amount: amount.nullable().optional(),
  motor: motorSchema.optional(),
});
export type PolicyFacts = z.output<typeof policySchema>;

export const bookingSchema = policySchema.extend({
  partner_id: z.uuid().optional(), insurer_id: z.uuid(), source_quote_id: z.uuid().optional(), renewal_of_policy_id: z.uuid().optional(), policyholder: policyholderSchema,
});
export type BookingInput = z.output<typeof bookingSchema>;

/** Partner, insurer and line of business stay as booked: the database freezes the first two and commission hangs on the third. */
export const patchSchema = policySchema.omit({ line_of_business: true, payment_type: true }).extend({
  payment_type: z.enum(["online", "cut_and_pay"]), motor: motorSchema.partial(), policyholder: policyholderSchema.partial(),
}).partial().strict();
export type PolicyPatch = z.output<typeof patchSchema>;

const PRODUCTS: Readonly<Record<string, readonly string[]>> = {
  motor: [], health: ["individual", "floater", "personal_accident"], non_motor: ["sfp", "cpm", "car", "ear", "wcec"],
};
const SUBTYPES: Readonly<Record<string, readonly string[]>> = {
  "two-wheeler": ["scooter", "bike"], "pcv-bus": ["school", "public"],
  "misc-d": ["excavator", "loader", "tractor_with_trailer", "tractor_without_trailer", "other"],
};
const OWN_DAMAGE_ONLY = new Set(["two-wheeler", "private-car"]);
const CC_RATED = new Set(["two-wheeler", "private-car", "pcv-taxi"]);
const paise = (value: string): bigint => BigInt(value.replace(".", ""));

/** Every broken rule by field path; empty when the policy may be stored. */
export function brokenRules(policy: PolicyFacts): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => void (errors[field] ??= []).push(message);
  const { motor, line_of_business: line, product } = policy;
  if (policy.policy_end_on <= policy.policy_start_on) add("policy_end_on", "Must be after the start");
  if (product != null && !PRODUCTS[line]?.includes(product)) add("product", line === "motor" ? "A motor policy has no product" : "Not a product of this line of business");
  if (line !== "motor") {
    if (motor !== undefined) add("motor", "Only a motor policy has vehicle details");
    return errors;
  }
  if (motor === undefined) {
    add("motor", "Required for a motor policy");
    return errors;
  }
  const { vehicle_class_code: cls, cover_type: cover } = motor;
  if (cover === "own_damage_only" && !OWN_DAMAGE_ONLY.has(cls)) add("motor.cover_type", "Stand-alone own damage is for two-wheelers and private cars");
  if (cover === "liability_only" && paise(motor.own_damage_premium_amount) !== 0n) add("motor.own_damage_premium_amount", "Must be 0.00 for liability only");
  if (cover === "own_damage_only" && paise(motor.third_party_premium_amount) !== 0n) add("motor.third_party_premium_amount", "Must be 0.00 for own damage only");
  if (paise(motor.own_damage_premium_amount) + paise(motor.third_party_premium_amount) !== paise(policy.net_premium_amount)) {
    add("net_premium_amount", "Must be own damage plus third party");
  }
  if (cls.startsWith("two-wheeler") && motor.fuel_type !== "petrol" && motor.fuel_type !== "electric") add("motor.fuel_type", "A two-wheeler runs on petrol or electricity");
  if (motor.vehicle_subtype != null && !SUBTYPES[cls]?.includes(motor.vehicle_subtype)) add("motor.vehicle_subtype", "Not a kind of this vehicle class");
  if (CC_RATED.has(cls) && motor.fuel_type !== "electric" && motor.engine_capacity_cc == null) add("motor.engine_capacity_cc", "Required for this vehicle");
  return errors;
}
