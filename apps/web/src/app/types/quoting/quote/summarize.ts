// WEB-05 quoting: the `quote` card's summary and title (specs/19 "## WEB-05" behaviour 5, 10;
// doc 13 §5). The tile shows the final premium, a status chip and the insurer; summaries hold the
// class, status, insurer and premium only, never the insured's name or vehicle number. Pure.
import type { ChildSummary, JsonValue, NamingContext, Summary, SummaryTone } from "@chlorofil-os/core";
import type { PolicyVariant, VehicleClass } from "@calc-v2/calc-core";
import { formatAmount } from "../../../locale";
import { fill, humanise, labelText } from "../../../schema-form";
import { t } from "../../../strings";
import { isQuoteData, type QuoteData, type QuoteStatus, shownSnapshot } from "./data";
import { sumAmounts } from "./decimal";

export const QUOTE_TYPE = "quote";

export const classLabel = (cls: VehicleClass): string => labelText(`class.${cls}`, humanise(cls));
export const variantLabel = (variant: PolicyVariant): string =>
  labelText(`form.option.policy_variant.${variant}`, humanise(variant));

const TONES: Readonly<Record<QuoteStatus, SummaryTone>> = { draft: "neutral", calculated: "info", verified: "success" };

/** An amount for a tile; the raw string when it is not one. */
export function amountText(amount: string): string {
  try {
    return formatAmount(amount);
  } catch {
    return amount;
  }
}

/**
 * summarize(quote) → status, metric "final premium", facts `premium.final` (decimal string),
 * `quotes.count` 1, and the month bucket of the save (`period.YYYY-MM`: 1), which the book's
 * "This month" list queries.
 * (confirm: `premium.final` is a decimal string, not a number, so no money is a float; the
 * parents sum it themselves.)
 */
export function summarizeQuote(data: QuoteData): Summary {
  const snapshot = shownSnapshot(data);
  const facts: Record<string, JsonValue> = {
    "quotes.count": 1,
    status: data.status,
    vehicleClass: data.vehicleClass,
    variant: data.variant,
  };
  if (snapshot !== undefined && data.status !== "draft") facts["premium.final"] = snapshot.totals.final_premium;
  if (data.insurerId !== undefined) facts["insurerId"] = data.insurerId;
  if (data.quotedOn !== undefined) facts[data.quotedOn] = 1;
  if (data.quoteId !== undefined) facts["quoteId"] = data.quoteId;
  const parts = [classLabel(data.vehicleClass), variantLabel(data.variant), data.insurerName ?? t("quote.baseTariff")];
  return {
    text: parts.join(" · ").slice(0, 140),
    status: { label: t(`quote.status.${data.status}`), tone: data.problem === undefined ? TONES[data.status] : "warning" },
    ...(snapshot === undefined || data.status === "draft"
      ? {}
      : { metrics: [{ label: t("quote.finalPremium"), value: amountText(snapshot.totals.final_premium) }] }),
    facts,
  };
}

/** The number of quotes and their premium sum over `children` (quotes, and parents' own sums). */
export function rollup(children: readonly ChildSummary[]): { count: number; sum: string } {
  let count = 0;
  const amounts: unknown[] = [];
  for (const child of children) {
    const facts = child.summary.facts ?? {};
    const n = facts["quotes.count"];
    if (typeof n === "number" && Number.isInteger(n)) count += n;
    amounts.push(facts["premium.sum"] ?? facts["premium.final"]);
  }
  return { count, sum: sumAmounts(amounts) };
}

/** A new quote's title: `"<client> — <regNo|class> — Quote k"` (behaviour 10). */
export function suggestQuoteTitle(ctx: NamingContext): string {
  const client = [...ctx.ancestors].reverse().find((a) => a.type === "client")?.title;
  const vehicle = [...ctx.ancestors].reverse().find((a) => a.type === "vehicle")?.title;
  const cls = isQuoteData(ctx.data) ? classLabel(ctx.data.vehicleClass) : undefined;
  const k = ctx.siblings.filter((s) => s.type === QUOTE_TYPE).length + 1;
  const parts = [client, vehicle ?? cls, fill(t("quote.titleK"), { k })].filter(
    (p): p is string => p !== undefined && p.trim() !== "",
  );
  return parts.join(" — ");
}

/**
 * A decimal string as a plain number: grouped as in India, trailing fraction zeros dropped
 * (`"1000.000"` gives `1,000`, `"2.500"` gives `2.5`). Anything else is returned as it is.
 */
export function numberText(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d*?)0*)?$/.exec(value);
  if (match === null) return value;
  const sign = match[1] ?? "";
  const fraction = match[3] ?? "";
  const grouped = new Intl.NumberFormat("en-IN").format(BigInt(match[2] ?? "0"));
  return `${sign}${grouped}${fraction === "" ? "" : `.${fraction}`}`;
}

/**
 * The label of one GST group of a result: `GST 18%`. The group code is internal and is not
 * shown; only when the result has more than one group is each named, by its human label
 * (`tax.<code>`), so the two rows can be told apart.
 */
export function gstLabel(gst: { readonly group: string; readonly rate: string }, groups: number): string {
  const rate = numberText(gst.rate);
  if (groups <= 1) return fill(t("calc.gstGroup"), { rate });
  return fill(t("calc.gstGroupNamed"), { rate, group: labelText(`tax.${gst.group}`, humanise(gst.group.toLowerCase())) });
}
