/** WEB-07 desk: the `statement` card's summary, from its cached totals only; it never fetches (behaviour 2). Pure. */
import type { Summary } from "@chlorofil-os/core";
import { formatAmount, formatDate } from "../../locale";
import { t } from "../../strings";
import type { StatementData } from "./data";

export function summarizeStatement(data: StatementData): Summary {
  const { period, cached } = data;
  const when = period.from === "" ? t("statement.thisFy") : `${formatDate(period.from)} – ${formatDate(period.to)}`;
  if (cached === undefined) return { text: `${when} · ${t("statement.notRead")}` };
  return {
    text: when,
    metrics: [
      { label: t("commission.payable"), value: formatAmount(cached.commissionPayable) },
      { label: t("commission.tds"), value: formatAmount(cached.tds) },
      { label: t("commission.gst"), value: formatAmount(cached.gst) },
    ],
    facts: { "period.from": period.from, "period.to": period.to, "statement.payable": cached.commissionPayable, "statement.tds": cached.tds, "statement.gst": cached.gst },
  };
}

export function describeStatement(data: StatementData): string {
  const when = data.period.from === "" ? "this financial year" : `${data.period.from} to ${data.period.to}`;
  const { cached } = data;
  return cached === undefined ? `Commission statement for ${when}, not read yet.`
    : `Commission statement for ${when}: payable ${cached.commissionPayable}, TDS ${cached.tds}, GST ${cached.gst} (as read ${cached.fetchedAt}).`;
}
