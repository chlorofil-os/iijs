// WEB-05 quoting: the `comparison` card's summary (doc 13 §5): cheapest, highest and the spread,
// from its direct `quote` children (the saved columns). Pure.
import type { ChildSummary, NamingContext, Summary } from "@chlorofil-os/core";
import { fill } from "../../../schema-form";
import { t } from "../../../strings";
import { amountRange, amountText, classLabel, QUOTE_TYPE, rollup, subtractAmounts } from "../quote";
import { COMPARISON_TYPE, type ComparisonData } from "./data";

export function summarizeComparison(data: ComparisonData, children: readonly ChildSummary[]): Summary {
  const quotes = children.filter((c) => c.meta.type === QUOTE_TYPE);
  const range = amountRange(quotes.map((q) => q.summary.facts?.["premium.final"]));
  const { count, sum } = rollup(quotes);
  const spread = range === undefined ? undefined : subtractAmounts(range.max, range.min);
  return {
    text: `${classLabel(data.vehicleClass)} · ${fill(t("comparison.insurersN"), { n: data.insurerIds.length })}`,
    ...(range === undefined
      ? {}
      : {
          metrics: [
            { label: t("comparison.cheapest"), value: amountText(range.min) },
            { label: t("comparison.highest"), value: amountText(range.max) },
            ...(spread === undefined ? [] : [{ label: t("comparison.spread"), value: amountText(spread) }]),
          ],
        }),
    facts: {
      "quotes.count": count,
      "premium.sum": sum,
      ...(range === undefined ? {} : { "premium.cheapest": range.min, "premium.highest": range.max }),
    },
  };
}

export function suggestComparisonTitle(ctx: NamingContext): string {
  const k = ctx.siblings.filter((s) => s.type === COMPARISON_TYPE).length + 1;
  return fill(t("comparison.titleK"), { k });
}
