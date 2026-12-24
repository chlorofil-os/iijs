// AP-14 pdf, the partner statement template (specs/16 "## AP-14"; doc 04 §5 and §6: the
// statement is a set of sums over `commission.entries` and batches: entries, TDS, GST,
// payments). Rendered from the snapshot COM-06 builds (`statementPage`), in COM-06's own job: the
// statement is printed for the request that asked for it and not kept (OQ-76); no live lookup.
import { z } from "zod";
import { formatAmount, formatDate, formatRupees } from "../format.js";
import { e, page } from "./layout.js";

const decimal = z.string().regex(/^-?[0-9]+(\.[0-9]+)?$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}/);

export const statementSnapshotSchema = z.object({
  partner: z.object({ partner_code: z.string().min(1).max(40), legal_name: z.string().max(200).optional() }),
  company: z.object({ legal_name: z.string().min(1).max(200), gstin: z.string().max(15).optional() }),
  period: z.object({ from: isoDate, to: isoDate }),
  generated_on: isoDate,
  entries: z.array(
    z.object({
      date: isoDate,
      policy_reference: z.string().max(100),
      entry_type: z.string().max(40),
      commission_amount: decimal,
      gst_amount: decimal,
      tds_amount: decimal,
      net_amount: decimal,
      settlement_method: z.string().max(40).optional(),
    }),
  ),
  payments: z.array(z.object({ date: isoDate, reference: z.string().max(100), amount: decimal, status: z.string().max(40).optional() })),
  totals: z.object({
    commission_amount: decimal,
    gst_amount: decimal,
    tds_amount: decimal,
    net_amount: decimal,
    paid_amount: decimal,
    balance_amount: decimal,
  }),
});

export type StatementSnapshot = z.output<typeof statementSnapshotSchema>;

export function renderStatement(data: StatementSnapshot, locale: string): string {
  const entryRows = data.entries.map(
    (entry) =>
      `<tr><td>${e(formatDate(entry.date))}</td><td>${e(entry.policy_reference)}</td><td>${e(entry.entry_type)}${entry.settlement_method === "cut_and_pay" ? " (cut and pay)" : ""}</td>` +
      `<td class="num">${e(formatAmount(entry.commission_amount))}</td><td class="num">${e(formatAmount(entry.gst_amount))}</td>` +
      `<td class="num">${e(formatAmount(entry.tds_amount))}</td><td class="num">${e(formatAmount(entry.net_amount))}</td></tr>`,
  );
  const paymentRows = data.payments.map(
    (payment) =>
      `<tr><td>${e(formatDate(payment.date))}</td><td>${e(payment.reference)}</td><td>${e(payment.status ?? "")}</td><td class="num">${e(formatAmount(payment.amount))}</td></tr>`,
  );
  const t = data.totals;
  const body = `
<div class="header">
  <div><h1>Commission statement</h1><p class="muted">${e(data.company.legal_name)}${data.company.gstin === undefined ? "" : ` · GSTIN ${e(data.company.gstin)}`}</p></div>
  <table class="meta">
    <tr><td class="muted">Partner</td><td>${e(data.partner.partner_code)}${data.partner.legal_name === undefined ? "" : ` · ${e(data.partner.legal_name)}`}</td></tr>
    <tr><td class="muted">Period</td><td>${e(formatDate(data.period.from))} to ${e(formatDate(data.period.to))}</td></tr>
    <tr><td class="muted">Generated</td><td>${e(formatDate(data.generated_on))}</td></tr>
  </table>
</div>
<h2>Entries</h2>
<table class="lines">
  <thead><tr><th>Date</th><th>Policy</th><th>Type</th><th class="num">Commission</th><th class="num">GST</th><th class="num">TDS</th><th class="num">Net</th></tr></thead>
  <tbody>
    ${entryRows.join("\n") || '<tr><td colspan="7" class="muted">No entries in this period.</td></tr>'}
    <tr class="total"><td colspan="3">Total</td><td class="num">${e(formatAmount(t.commission_amount))}</td><td class="num">${e(formatAmount(t.gst_amount))}</td><td class="num">${e(formatAmount(t.tds_amount))}</td><td class="num">${e(formatAmount(t.net_amount))}</td></tr>
  </tbody>
</table>
<h2>Payments</h2>
<table class="lines">
  <thead><tr><th>Date</th><th>Reference</th><th>Status</th><th class="num">Amount</th></tr></thead>
  <tbody>
    ${paymentRows.join("\n") || '<tr><td colspan="4" class="muted">No payments in this period.</td></tr>'}
    <tr class="total"><td colspan="3">Total paid</td><td class="num">${e(formatAmount(t.paid_amount))}</td></tr>
  </tbody>
</table>
<table class="lines avoid-break"><tbody><tr class="grand"><td>Balance</td><td class="num">${e(formatRupees(t.balance_amount))}</td></tr></tbody></table>
<div class="footer small muted"><p>Amounts in Indian rupees. TDS is deducted under the Income-tax Act as shown; GST as invoiced.</p></div>`;
  return page({ title: `Statement ${data.partner.partner_code} ${data.period.from} to ${data.period.to}`, locale, body });
}
