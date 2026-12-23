import type { RoundingPolicyCode } from "@calc-v2/calc-core";

// Read once per workspace launch. The server rechecks writes against current policy.
let calculator = false;
let quotations = false;
let rounding = false;
let conversion = false;

export function setQuoteAccess(modules: readonly string[], quoteConversion = false): void {
  calculator = modules.includes("calculator");
  quotations = calculator && modules.includes("quotations");
  conversion = quoteConversion;
}

export const canCalculate = () => calculator;
export const canSaveQuote = () => quotations;
export const canConvertQuote = () => conversion;

/**
 * The roles that may override the premium rounding (user decision): everyone else sees the
 * published policy read-only. The API refuses `rounding` from any other role (403).
 */
const ROUNDING_ROLES: readonly string[] = ["tariff_admin", "super_admin"];

/** Sets the rounding access from the signed-in user's roles (`GET /me`). */
export function setRoundingAccess(roles: readonly string[]): void {
  rounding = roles.some((role) => ROUNDING_ROLES.includes(role));
}

export const canSetRounding = () => rounding;

/** The explicit rounding a preview or request may use: only for a user who may set one. */
export const explicitRounding = (policy: RoundingPolicyCode | undefined): RoundingPolicyCode | undefined =>
  rounding ? policy : undefined;

/** The type of the card in which a policy is booked from a quote. */
export const POLICY_TYPE = "policy-ref";
