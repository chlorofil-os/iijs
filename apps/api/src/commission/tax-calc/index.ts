/**
 * COM-03 tax-calc (specs/18 "## COM-03"): commission, TDS and GST as pure functions over exact decimals. Nothing here reads
 * the clock, the settings or the database; each amount is rounded half up to the paisa once, at its end.
 */
import { Money, Percent } from "@calc-v2/calc-core";

const ZERO = Money.of("0.00");
const money = (value: string): Money => Money.of(value);
const text = (value: Money): string => value.roundHalfUp(2).toString();
const share = (amount: string, percent: string): Money => money(amount).times(Percent.of(percent));

export interface RuleTerms {
  basis: "own_damage_third_party" | "net_premium";
  ownDamagePercent: string;
  thirdPartyPercent: string;
  netPremiumPercent: string;
  flatAmount: string;
}

export function computeCommission(rule: RuleTerms, bases: { ownDamage: string; thirdParty: string; netPremium: string }): string {
  const variable = rule.basis === "net_premium" ? share(bases.netPremium, rule.netPremiumPercent)
    : share(bases.ownDamage, rule.ownDamagePercent).plus(share(bases.thirdParty, rule.thirdPartyPercent));
  return text(variable.plus(money(rule.flatAmount)));
}

export interface TdsInput {
  commissionAmount: string;
  cumulativeBefore: string;
  tdsSoFar: string;
  thresholdCrossed: boolean;
  rate: { ratePercent: string; thresholdAmount: string | null; catchUpOnCrossing: boolean };
  certificate?: { ratePercent: string; remainingLimit: string };
}

/**
 * Nothing until the year's commission passes the threshold; the entry that passes it catches up on the year so far where the
 * rate says so; plain rate after that. If that entry is reversed and the year stays above, the next one catches up in its place. A valid certificate with limit left replaces the rate and the threshold.
 */
export function computeTds(input: TdsInput): { ratePercent: string; baseAmount: string; tdsAmount: string; usedCertificate: boolean } {
  const commission = money(input.commissionAmount);
  const answer = (ratePercent: string, tds: Money, usedCertificate = false) => ({ ratePercent, baseAmount: text(commission), tdsAmount: text(tds), usedCertificate });
  if (commission.cmp(ZERO) <= 0) return { ...answer("0", ZERO), baseAmount: "0.00" };
  const { certificate, rate } = input;
  if (certificate !== undefined && money(certificate.remainingLimit).cmp(ZERO) > 0) return answer(certificate.ratePercent, share(input.commissionAmount, certificate.ratePercent), true);
  const before = money(input.cumulativeBefore);
  const after = before.plus(commission);
  const threshold = money(rate.thresholdAmount ?? "0.00");
  if (after.cmp(threshold) <= 0) return answer(rate.ratePercent, ZERO);
  if (input.thresholdCrossed || !rate.catchUpOnCrossing || threshold.isZero()) return answer(rate.ratePercent, commission.times(Percent.of(rate.ratePercent)));
  const due = after.times(Percent.of(rate.ratePercent)).minus(money(input.tdsSoFar));
  return answer(rate.ratePercent, due.isNegative() ? ZERO : due);
}

export interface GstAmounts {
  cgst: string;
  sgst: string;
  igst: string;
}

/** Half and half within the company's state, IGST across states, nothing from an unregistered partner. */
export function computeGst(input: { commissionAmount: string; isGstRegistered: boolean; partnerStateCode: string; companyStateCode: string; rates: GstAmounts }): GstAmounts {
  if (!input.isGstRegistered) return { cgst: "0.00", sgst: "0.00", igst: "0.00" };
  const of = (percent: string): string => text(share(input.commissionAmount, percent));
  return input.partnerStateCode === input.companyStateCode ? { cgst: of(input.rates.cgst), sgst: of(input.rates.sgst), igst: "0.00" } : { cgst: "0.00", sgst: "0.00", igst: of(input.rates.igst) };
}

/** Commission plus GST less TDS: the identity the ledger table checks on every row. */
export const computePayable = (commission: string, gst: GstAmounts, tds: string): string =>
  text(money(commission).plus(money(gst.cgst)).plus(money(gst.sgst)).plus(money(gst.igst)).minus(money(tds)));

export const negated = (amount: string): string => (money(amount).isZero() ? "0.00" : text(money(amount).negate()));
export const isPositive = (amount: string): boolean => money(amount).cmp(ZERO) > 0;
export const difference = (a: string, b: string): string => text(money(a).minus(money(b)));
