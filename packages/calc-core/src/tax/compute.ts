// CC-07 tax: GST per tax group (specs/15 "## CC-07" behaviour 3 to 5; doc 03 §5, §6).
import { Money } from "../domain/index.js";
import type { Percent } from "../domain/index.js";
import type { RoundingPolicy } from "../rounding/index.js";
import { TariffFormatError } from "../tariff/index.js";

/**
 * What `computeTax` reads of a line: its amount and, once resolved, its group and the group's rate.
 * (confirm) The LLD writes `lines: Line[]`; `Line` is owned by CC-08, which this unit may not import
 * (specs/14 §3.1), and it carries no tax rate. The `gst` step of CC-09 builds these from its lines and
 * `resolveTaxRule`. A line without a group (the `round_off` line) is not taxed.
 */
export interface TaxableLine {
  readonly amount: Money;
  readonly tax_group?: string;
  readonly tax_rate?: Percent;
}

export interface TaxGroupTotal {
  readonly group: string;
  readonly base: Money;
  readonly rate: Percent;
  readonly amount: Money;
}

/**
 * Groups the lines by `tax_group`: `base` = sum of the line amounts (negative lines reduce it),
 * `amount = policy.tax(base × rate / 100)`, rounded once per group; `total` = sum of group amounts.
 * Groups come in a stable order (by group code). A group whose lines carry different rates is a card error
 * and throws TariffFormatError.
 */
export function computeTax(
  lines: readonly TaxableLine[],
  policy: RoundingPolicy,
): { groups: TaxGroupTotal[]; total: Money } {
  const bases = new Map<string, { base: Money; rate: Percent }>();
  for (const line of lines) {
    if (line.tax_group === undefined) continue;
    if (line.tax_rate === undefined) {
      throw new TariffFormatError(`tax group ${line.tax_group}: a line carries the group without a rate`);
    }
    const entry = bases.get(line.tax_group);
    if (entry === undefined) {
      bases.set(line.tax_group, { base: line.amount, rate: line.tax_rate });
      continue;
    }
    if (entry.rate.toString() !== line.tax_rate.toString()) {
      throw new TariffFormatError(
        `tax group ${line.tax_group} carries two rates: ${entry.rate.toString()} and ${line.tax_rate.toString()}`,
      );
    }
    entry.base = entry.base.plus(line.amount);
  }
  const groups = [...bases.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([group, { base, rate }]) => Object.freeze({ group, base, rate, amount: policy.tax(base.times(rate)) }));
  const total = groups.reduce((sum, g) => sum.plus(g.amount), Money.of("0"));
  return { groups, total };
}
