// WEB-05 quoting: the `client` card's summary (doc 13 §5): the latest quote's premium and the
// number of quotes under it, with their premium sum for the book. No contact detail in it. Pure.
import type { ChildSummary, NamingContext, Summary } from "@chlorofil-os/core";
import { fill } from "../../../schema-form";
import { t } from "../../../strings";
import { amountText, QUOTE_TYPE, rollup } from "../quote";
import { CLIENT_TYPE } from "./data";

/** The premium of the latest quote among the direct children, by last change. */
export function latestPremium(children: readonly ChildSummary[]): string | undefined {
  const quotes = children
    .filter((c) => c.meta.type === QUOTE_TYPE && typeof c.summary.facts?.["premium.final"] === "string")
    .sort((a, b) => (a.meta.updatedAt < b.meta.updatedAt ? 1 : -1));
  const latest = quotes[0]?.summary.facts?.["premium.final"];
  return typeof latest === "string" ? latest : undefined;
}

export function summarizeClient(children: readonly ChildSummary[]): Summary {
  const { count, sum } = rollup(children);
  const latest = latestPremium(children);
  return {
    metrics: [
      { label: t("client.quotes"), value: count },
      ...(latest === undefined ? [] : [{ label: t("client.latestPremium"), value: amountText(latest) }]),
    ],
    facts: { "quotes.count": count, "premium.sum": sum },
  };
}

export function suggestClientTitle(ctx: NamingContext): string {
  const k = ctx.siblings.filter((s) => s.type === CLIENT_TYPE).length + 1;
  return fill(t("client.titleK"), { k });
}
