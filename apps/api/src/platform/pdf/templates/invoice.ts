// AP-14 pdf, the tax invoice template (specs/16 "## AP-14"; doc 04 §5: under forward charge the
// partner is the supplier and the company the recipient; the invoice is the snapshot frozen on
// the batch, `commission.batches.invoice_snapshot`). Prints the CGST Rule 46 particulars the
// snapshot carries, and the amount in words (behaviour 5).
// (confirm: snapshot fields, aligned with COM-05 / COM-06 when they land; CA sign-off on the
// particulars)
import { z } from "zod";
import { amountInWords, formatAmount, formatDate, formatPercent, formatRupees } from "../format.js";
import { e, page } from "./layout.js";

const decimal = z.string().regex(/^-?[0-9]+(\.[0-9]+)?$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}/);

const partySchema = z.object({
  legal_name: z.string().min(1).max(200),
  gstin: z.string().max(15).optional(),
  pan: z.string().max(10).optional(),
  address: z.string().max(500).optional(),
  state_code: z.string().regex(/^[0-9]{2}$/),
  state_name: z.string().max(60).optional(),
});

export const invoiceSnapshotSchema = z.object({
  invoice_number: z.string().min(1).max(16),
  invoice_date: isoDate,
  financial_year: z.string().max(9),
  /** "tax_invoice" for a GST-registered partner, "commission_statement" otherwise (doc 04 §5). */
  document_kind: z.enum(["tax_invoice", "commission_statement"]),
  supplier: partySchema,
  recipient: partySchema,
  place_of_supply_state_code: z.string().regex(/^[0-9]{2}$/),
  sac_code: z.string().max(8),
  is_reverse_charge: z.boolean(),
  period: z.object({ from: isoDate, to: isoDate }),
  lines: z.array(z.object({ description: z.string().max(300), taxable_amount: decimal })).min(1),
  taxable_amount: decimal,
  taxes: z.array(z.object({ name: z.enum(["CGST", "SGST", "IGST"]), rate: decimal, amount: decimal })),
  total_amount: decimal,
  deduction: z.object({ section: z.string().max(40), amount: decimal, payable_amount: decimal }).optional(),
});

export type InvoiceSnapshot = z.output<typeof invoiceSnapshotSchema>;

function party(title: string, p: InvoiceSnapshot["supplier"]): string {
  const lines = [`<p><strong>${e(p.legal_name)}</strong></p>`];
  if (p.address !== undefined) lines.push(`<p>${e(p.address)}</p>`);
  lines.push(`<p>State: ${e(p.state_name ?? "")} (${e(p.state_code)})</p>`);
  if (p.gstin !== undefined) lines.push(`<p>GSTIN: ${e(p.gstin)}</p>`);
  if (p.pan !== undefined) lines.push(`<p>PAN: ${e(p.pan)}</p>`);
  return `<div><p class="muted">${e(title)}</p>${lines.join("")}</div>`;
}

export function renderInvoice(data: InvoiceSnapshot, locale: string): string {
  const title = data.document_kind === "tax_invoice" ? "Tax invoice" : "Commission statement";
  const lineRows = data.lines.map(
    (line, index) => `<tr><td>${String(index + 1)}</td><td>${e(line.description)}</td><td>${e(data.sac_code)}</td><td class="num">${e(formatAmount(line.taxable_amount))}</td></tr>`,
  );
  const taxRows = data.taxes.map(
    (tax) => `<tr><td colspan="3">${e(tax.name)} @ ${e(formatPercent(tax.rate))}</td><td class="num">${e(formatAmount(tax.amount))}</td></tr>`,
  );
  const body = `
<div class="header">
  <div><h1>${e(title)}</h1><p class="muted">Original for recipient</p></div>
  <table class="meta">
    <tr><td class="muted">Number</td><td>${e(data.invoice_number)}</td></tr>
    <tr><td class="muted">Date</td><td>${e(formatDate(data.invoice_date))}</td></tr>
    <tr><td class="muted">Financial year</td><td>${e(data.financial_year)}</td></tr>
    <tr><td class="muted">Period</td><td>${e(formatDate(data.period.from))} to ${e(formatDate(data.period.to))}</td></tr>
    <tr><td class="muted">Place of supply</td><td>${e(data.place_of_supply_state_code)}</td></tr>
    <tr><td class="muted">Reverse charge</td><td>${data.is_reverse_charge ? "Yes" : "No"}</td></tr>
  </table>
</div>
<div class="header">${party("Supplier", data.supplier)}${party("Recipient", data.recipient)}</div>
<table class="lines">
  <thead><tr><th>#</th><th>Description</th><th>SAC</th><th class="num">Taxable value (₹)</th></tr></thead>
  <tbody>
    ${lineRows.join("\n")}
    <tr class="total"><td colspan="3">Taxable value</td><td class="num">${e(formatAmount(data.taxable_amount))}</td></tr>
    ${taxRows.join("\n")}
    <tr class="grand"><td colspan="3">Total</td><td class="num">${e(formatRupees(data.total_amount))}</td></tr>
  </tbody>
</table>
<p class="avoid-break"><strong>Amount in words:</strong> ${e(amountInWords(data.total_amount))}</p>
${data.deduction === undefined ? "" : `<table class="lines avoid-break"><tbody><tr><td>Less TDS (${e(data.deduction.section)})</td><td class="num">${e(formatAmount(data.deduction.amount))}</td></tr><tr class="total"><td>Amount paid</td><td class="num">${e(formatRupees(data.deduction.payable_amount))}</td></tr></tbody></table>`}
<div class="footer small muted"><p>Prepared by the platform on behalf of the supplier.${data.is_reverse_charge ? " Tax payable on reverse charge by the recipient." : ""}</p></div>`;
  return page({ title: `${title} ${data.invoice_number}`, locale, body });
}
