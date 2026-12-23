// AP-14 pdf, the quote template (specs/16 "## AP-14"; doc 07 §4; FR-Q4). One A4 page from the
// stored quote snapshot: the engine result of doc 03 §8 plus the quote's own header facts.
// Sections follow `totals.disclosure_sections[]` (A. Own Damage / B. Liability, or Sections
// I–IV), then GST per group, the signed rounding adjustment (the `round_off` line, which adjusts
// the payable total and is in no premium section) and the total including GST; lines sum to the
// section totals because the snapshot's totals are exact sums of its lines (doc 03 §8). A quote
// saved before engine 2.2.0 has its round-off inside a section; it is printed there, as saved.
//
// The insured block and the header facts are chosen by QUO-03, which renders inside its own job:
// the insured's name and registration number are never part of a queued payload.
import { z } from "zod";
import { qrSvg } from "../qr.js";
import { formatAmount, formatDate, formatPercent, formatRupees } from "../format.js";
import { e, page } from "./layout.js";

const decimal = z.string().regex(/^-?[0-9]+(\.[0-9]+)?$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}/);

const lineSchema = z.looseObject({
  code: z.string(),
  label: z.string().optional(),
  disclosure_section: z.string(),
  base: decimal.optional(),
  rate: decimal.optional(),
  amount: decimal,
});

export const quoteSnapshotSchema = z.object({
  quote: z.object({
    /** The human quote reference (`Q-…`) or the id. */
    reference: z.string().min(1).max(64),
    created_at: isoDate,
    valid_until: isoDate.optional(),
    insurer_name: z.string().max(200).optional(),
    insurer_logo: z.string().regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+\/]+=*$/).optional(),
    vehicle_class_label: z.string().max(200).optional(),
    cover_label: z.string().max(100).optional(),
    insured: z.array(z.object({ label: z.string().max(60), value: z.string().max(200) })).max(12).optional(),
    verification_url: z.string().max(500).optional(),
  }),
  branding: z.object({
    site_name: z.string().min(1).max(100),
    irdai_license: z.string().max(100).optional(),
    support: z.string().max(300).optional(),
  }),
  result: z.looseObject({
    meta: z.looseObject({
      rate_card: z.string().optional(),
      rounding: z.enum(["LINE_HALF_UP", "END_HALF_UP", "WHOLE_RUPEE_HALF_UP"]).optional(),
      guideline: z.string().optional(),
      as_of: isoDate,
      currency: z.literal("INR"),
    }),
    lines: z.array(lineSchema),
    totals: z.looseObject({
      disclosure_sections: z.array(z.object({ code: z.string(), label: z.string(), amount: decimal, is_mandatory: z.boolean().optional() })),
      net_premium: decimal,
      gst: z.array(z.object({ group: z.string(), base: decimal.optional(), rate: decimal, amount: decimal })),
      gst_total: decimal,
      final_premium: decimal,
    }),
    warnings: z.array(z.unknown()).optional(),
  }),
  disclaimer: z.string().max(2000).optional(),
});

export type QuoteSnapshot = z.output<typeof quoteSnapshotSchema>;

/** `−0.08` / `+0.40`: an adjustment with its sign shown, a true minus sign for a deduction. */
function formatSigned(value: string): string {
  const formatted = formatAmount(value);
  return formatted.startsWith("-") ? `\u2212${formatted.slice(1)}` : `+${formatted}`;
}

export function renderQuote(data: QuoteSnapshot, locale: string): string {
  const { quote, branding, result } = data;
  const sectionCodes = new Set(result.totals.disclosure_sections.map((section) => section.code));
  const adjustments = result.lines.filter((line) => line.code === "round_off" && !sectionCodes.has(line.disclosure_section));
  const rows: string[] = [];
  for (const section of result.totals.disclosure_sections) {
    rows.push(`<tr class="section"><td colspan="3">${e(section.label)}</td></tr>`);
    for (const line of result.lines.filter((item) => item.disclosure_section === section.code)) {
      const rate = line.rate === undefined ? "" : formatPercent(line.rate);
      rows.push(`<tr><td>${e(line.label ?? line.code)}</td><td class="num">${e(rate)}</td><td class="num">${e(formatAmount(line.amount))}</td></tr>`);
    }
    rows.push(`<tr class="total"><td colspan="2">Total ${e(section.label)}</td><td class="num">${e(formatAmount(section.amount))}</td></tr>`);
  }
  rows.push(`<tr class="total"><td colspan="2">Net premium</td><td class="num">${e(formatAmount(result.totals.net_premium))}</td></tr>`);
  if (result.totals.gst.length === 0) {
    rows.push(`<tr><td colspan="2">GST</td><td class="num">${e(formatAmount(result.totals.gst_total))}</td></tr>`);
  }
  for (const gst of result.totals.gst) {
    rows.push(`<tr><td>GST (${e(gst.group)})</td><td class="num">${e(formatPercent(gst.rate))}</td><td class="num">${e(formatAmount(gst.amount))}</td></tr>`);
  }
  for (const line of adjustments) {
    rows.push(`<tr><td colspan="2">Rounding adjustment</td><td class="num">${e(formatSigned(line.amount))}</td></tr>`);
  }
  rows.push(`<tr class="grand"><td colspan="2">Total incl. GST</td><td class="num">${e(formatRupees(result.totals.final_premium))}</td></tr>`);

  const header: string[] = [];
  header.push(`<tr><td class="muted">Quote</td><td>${e(quote.reference)}</td></tr>`);
  header.push(`<tr><td class="muted">Date</td><td>${e(formatDate(quote.created_at))}</td></tr>`);
  if (quote.valid_until !== undefined) header.push(`<tr><td class="muted">Valid until</td><td>${e(formatDate(quote.valid_until))}</td></tr>`);
  if (quote.insurer_name !== undefined) header.push(`<tr><td class="muted">Insurer</td><td>${e(quote.insurer_name)}</td></tr>`);
  if (quote.vehicle_class_label !== undefined) header.push(`<tr><td class="muted">Vehicle class</td><td>${e(quote.vehicle_class_label)}</td></tr>`);

  if (result.meta.rounding) {
    const label = { LINE_HALF_UP: "Each line to paise", END_HALF_UP: "Total to paise",
      WHOLE_RUPEE_HALF_UP: "Total to whole rupees" }[result.meta.rounding];
    header.push(`<tr><td class="muted">Rounding</td><td>${e(label)}</td></tr>`);
  }
  const basis = [result.meta.rate_card, result.meta.guideline].filter((item): item is string => item !== undefined).join(", ");
  const insured = (quote.insured ?? []).map((item) => `<tr><td class="muted">${e(item.label)}</td><td>${e(item.value)}</td></tr>`);
  const title = quote.cover_label === undefined ? "Motor insurance premium quote" : `Quotation for ${quote.cover_label}`;
  const body = `
<div class="header">
  <div>${quote.insurer_logo === undefined ? "" : `<img class="logo" src="${e(quote.insurer_logo)}" alt="">`}<h1>${e(branding.site_name)}</h1><p class="muted">${e(title)}</p></div>
  <table class="meta">${header.join("")}</table>
</div>
${insured.length === 0 ? "" : `<table class="meta insured">${insured.join("")}</table>`}
<table class="lines">
  <thead><tr><th>Cover</th><th class="num">Rate</th><th class="num">Amount (₹)</th></tr></thead>
  <tbody>${rows.join("\n")}</tbody>
</table>
<div class="footer small muted avoid-break">
  <p>Quote generated from ${e(branding.site_name)}.</p>
  <p>Premium as of ${e(formatDate(result.meta.as_of))}${basis === "" ? "" : ` (${e(basis)})`}. This is a quote, not a policy; the insurer's policy schedule is binding.</p>
  ${data.disclaimer === undefined ? "" : `<p>${e(data.disclaimer)}</p>`}
  ${branding.irdai_license === undefined ? "" : `<p>IRDAI licence: ${e(branding.irdai_license)}</p>`}
  ${branding.support === undefined ? "" : `<p>Support: ${e(branding.support)}</p>`}
  ${quote.verification_url === undefined ? "" : `<div class="verify">${qrSvg(quote.verification_url)}<p>Scan to check that this quote is genuine.</p></div>`}
</div>`;
  return page({ title: `Quote ${quote.reference}`, locale, body });
}
