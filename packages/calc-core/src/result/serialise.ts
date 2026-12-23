// CC-08 result: the serialised form `quotes.premium_lines` and the API carry (specs/15 "## CC-08" behaviour 6).
// Money prints as 2 dp strings, percentages as 3 dp strings; keys come in a fixed order, so equal results give
// byte-equal JSON.
import type { CalcResult, Line, Meta } from "./types.js";

export interface SerialisedLine {
  code: string;
  label: string;
  section: string;
  disclosure_section: string;
  base?: string;
  rate?: string;
  amount: string;
  tax_group?: string;
  is_review_required?: boolean;
}

export interface SerialisedCalcResult<TInputs = unknown> {
  meta: Meta;
  inputs: TInputs;
  lines: SerialisedLine[];
  totals: {
    total_od: string;
    total_tp: string;
    disclosure_sections: Array<{
      code: string;
      label: string;
      amount: string;
      sort_order: number;
      is_mandatory: boolean;
      is_option_form_required: boolean;
    }>;
    net_premium: string;
    gst: Array<{ group: string; base: string; rate: string; amount: string }>;
    gst_total: string;
    final_premium: string;
  };
  warnings: string[];
}

function line(l: Line): SerialisedLine {
  const out: SerialisedLine = {
    code: l.code,
    label: l.label,
    section: l.section,
    disclosure_section: l.disclosure_section,
  } as SerialisedLine;
  if (l.base !== undefined) out.base = l.base.toString();
  if (l.rate !== undefined) out.rate = l.rate.toString();
  out.amount = l.amount.toString();
  if (l.tax_group !== undefined) out.tax_group = l.tax_group;
  if (l.is_review_required === true) out.is_review_required = true;
  return out;
}

/** The plain JSON form of a result. `JSON.stringify` of it is the stored and served document. */
export function serialise<TInputs>(result: CalcResult<TInputs>): SerialisedCalcResult<TInputs> {
  const m = result.meta;
  const t = result.totals;
  return {
    meta: {
      engine: m.engine,
      rate_card: m.rate_card,
      rate_card_checksum: m.rate_card_checksum,
      guideline: m.guideline,
      guideline_checksum: m.guideline_checksum,
      insurer_id: m.insurer_id,
      insurer_override: m.insurer_override,
      insurer_override_checksum: m.insurer_override_checksum,
      pricing_source: m.pricing_source,
      as_of: m.as_of,
      rounding: m.rounding,
      currency: m.currency,
    },
    inputs: result.inputs,
    lines: result.lines.map(line),
    totals: {
      total_od: t.total_od.toString(),
      total_tp: t.total_tp.toString(),
      disclosure_sections: t.disclosure_sections.map((s) => ({
        code: s.code,
        label: s.label,
        amount: s.amount.toString(),
        sort_order: s.sort_order,
        is_mandatory: s.is_mandatory,
        is_option_form_required: s.is_option_form_required,
      })),
      net_premium: t.net_premium.toString(),
      gst: t.gst.map((g) => ({ group: g.group, base: g.base.toString(), rate: g.rate.toString(), amount: g.amount.toString() })),
      gst_total: t.gst_total.toString(),
      final_premium: t.final_premium.toString(),
    },
    warnings: [...result.warnings],
  };
}
