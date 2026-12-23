// WEB-05 quoting: the `book` card's summary (doc 13 §5): `quotes.count` and `premium.sum` over
// everything in it (quotes directly, and the sums its clients and comparisons give). Pure.
import type { ChildSummary, Summary } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { amountText, rollup } from "../quote";

export function summarizeBook(children: readonly ChildSummary[]): Summary {
  const { count, sum } = rollup(children);
  return {
    metrics: [
      { label: t("client.quotes"), value: count },
      { label: t("book.premiumSum"), value: amountText(sum) },
    ],
    facts: { "quotes.count": count, "premium.sum": sum },
  };
}
