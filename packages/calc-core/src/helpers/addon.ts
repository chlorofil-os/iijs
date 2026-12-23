// CC-12 helpers: add-on pricing (specs/15 "## CC-12" behaviour 4, 5; doc 03 §4 step 11; FR-K10, OQ-06).
import type { Money, Percent } from "../domain/index.js";
import type { ParamBag } from "../tariff/index.js";

export interface AddonPrice {
  /** Full precision; the line policy rounds it when CC-09 creates the line. */
  readonly amount: Money;
  readonly base?: Money;
  readonly rate?: Percent;
  readonly source: "user" | "parameter";
}

/**
 * The price of one add-on. Precedence: the user `amount`; else the user `pctOfIdv` (`insuredValue × pct / 100`)
 * or `pctOfOd` (`basicOd × pct / 100`); else the parameter `addons.<code>.amount`, `.pct_of_idv` or `.pct_of_od`
 * (after the insurer merge, through `params`). Returns null when no value is available: the add-on is then not
 * priced, and the caller decides (CC-09 refuses a selected add-on with no price rather than charging zero).
 *
 * (confirm) The LLD return type has no "not priced" case; behaviour 4 says the add-on is then not priced, so the
 * smallest form is a null result.
 * (confirm) `code` is a plain string: `AddonCode` is declared by CC-06, which this unit may not import
 * (specs/14 §3.1). (confirm) Among the parameters, `amount` wins over `pct_of_idv` over `pct_of_od`.
 */
export function priceAddon(
  code: string,
  input: { amount?: Money; pctOfIdv?: Percent; pctOfOd?: Percent },
  ctx: { insuredValue: Money; basicOd: Money; params: ParamBag },
): AddonPrice | null {
  if (input.amount !== undefined) return { amount: input.amount, source: "user" };
  if (input.pctOfIdv !== undefined) {
    return { amount: ctx.insuredValue.times(input.pctOfIdv), base: ctx.insuredValue, rate: input.pctOfIdv, source: "user" };
  }
  if (input.pctOfOd !== undefined) {
    return { amount: ctx.basicOd.times(input.pctOfOd), base: ctx.basicOd, rate: input.pctOfOd, source: "user" };
  }
  const prefix = `addons.${code}.`;
  if (ctx.params.has(`${prefix}amount`)) {
    return { amount: ctx.params.money(`${prefix}amount`), source: "parameter" };
  }
  if (ctx.params.has(`${prefix}pct_of_idv`)) {
    const rate = ctx.params.percent(`${prefix}pct_of_idv`);
    return { amount: ctx.insuredValue.times(rate), base: ctx.insuredValue, rate, source: "parameter" };
  }
  if (ctx.params.has(`${prefix}pct_of_od`)) {
    const rate = ctx.params.percent(`${prefix}pct_of_od`);
    return { amount: ctx.basicOd.times(rate), base: ctx.basicOd, rate, source: "parameter" };
  }
  return null;
}
