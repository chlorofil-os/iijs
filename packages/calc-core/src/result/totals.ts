// CC-08 result: making lines and the totals (specs/15 "## CC-08" behaviour 1 to 4; doc 03 §4 notes, §6, §8).
import { Money } from "../domain/index.js";
import type { Percent, VehicleClass } from "../domain/index.js";
import { resolveDisclosureSection } from "../guideline/index.js";
import type { RegulatoryGuideline } from "../guideline/index.js";
import type { RoundingPolicy } from "../rounding/index.js";
import { LINE_CODES, PAYABLE_SECTION, ROUND_OFF, isLineCode } from "./line-codes.js";
import type { DisclosureSectionTotal, Line, TaxGroupAmount, Totals } from "./types.js";

export interface LineContext {
  readonly policy: RoundingPolicy;
  readonly guideline: RegulatoryGuideline;
  readonly cls: VehicleClass;
}

export interface LineSpec {
  readonly code: string;
  /** Full precision; `makeLine` applies `policy.line`. */
  readonly amount: Money;
  readonly base?: Money;
  readonly rate?: Percent;
  readonly is_review_required?: boolean;
  readonly tax_group?: string;
}

/**
 * A line: the amount through `policy.line`, the default label and section from LINE_CODES and the disclosure
 * section through CC-04. Throws RangeError on a code outside LINE_CODES (a programming error) and
 * MissingTariffError when the guideline has no disclosure rule for it.
 */
export function makeLine(spec: LineSpec, ctx: LineContext): Line {
  if (!isLineCode(spec.code)) throw new RangeError(`makeLine: unknown line code ${JSON.stringify(spec.code)}`);
  const entry = LINE_CODES[spec.code];
  const disclosure = resolveDisclosureSection(ctx.guideline, ctx.cls, spec.code);
  const line: { -readonly [K in keyof Line]: Line[K] } = {
    code: spec.code,
    label: entry.label,
    section: entry.section,
    disclosure_section: disclosure.sectionCode,
    amount: ctx.policy.line(spec.amount),
  };
  if (spec.base !== undefined) line.base = spec.base;
  if (spec.rate !== undefined) line.rate = spec.rate;
  if (spec.tax_group !== undefined) line.tax_group = spec.tax_group;
  if (spec.is_review_required === true) line.is_review_required = true;
  return Object.freeze(line);
}

function sum(lines: readonly Line[]): Money {
  return lines.reduce((total, line) => total.plus(line.amount), Money.of("0"));
}

/**
 * Closes the result. `total_od` = Σ OD lines, `total_tp` = Σ TP lines, `net_premium = total_od + total_tp +
 * Σ OTHER lines except round_off` (loading is OTHER); `policy.finalise` may give a `round_off` line (section
 * OTHER, disclosure section PAYABLE_SECTION, no tax group), which is appended; `final_premium = net_premium +
 * gst_total (+ round_off)`. The round-off adjusts the payable total, not a premium section, so it is in no
 * disclosure section total. Disclosure sections: one entry per section code of the premium lines, amount = sum
 * of its lines (the sections sum to `net_premium`), ordered by `sortOrder` (then code), flags from the rule of
 * the section's first line.
 */
export function buildTotals(
  lines: readonly Line[],
  tax: { groups: readonly TaxGroupAmount[]; total: Money },
  ctx: LineContext,
): { lines: Line[]; totals: Totals } {
  const raw = lines.filter((l) => l.code !== ROUND_OFF);
  // END_HALF_UP keeps full precision until this point. Use the exact base for
  // finalisation, and sum the printed paise values for every displayed subtotal.
  const premiumLines = raw.map(line => Object.freeze({ ...line, amount: line.amount.roundHalfUp(2) }));
  const groups = tax.groups.map(group => Object.freeze({ ...group, amount: group.amount.roundHalfUp(2) }));
  const displayedGst = groups.reduce((total, group) => total.plus(group.amount), Money.of("0"));
  const totalOd = sum(premiumLines.filter((l) => l.section === "OD"));
  const totalTp = sum(premiumLines.filter((l) => l.section === "TP"));
  const net = totalOd.plus(totalTp).plus(sum(premiumLines.filter((l) => l.section === "OTHER")));

  const { roundOff, final } = ctx.policy.finalise(raw, sum(raw), tax.total, displayedGst);
  const allLines = [...premiumLines];
  if (roundOff !== undefined) {
    // Not passed through policy.line: the round-off is exactly the difference finalise worked out.
    allLines.push(
      Object.freeze({
        code: ROUND_OFF,
        label: LINE_CODES[ROUND_OFF].label,
        section: LINE_CODES[ROUND_OFF].section,
        disclosure_section: PAYABLE_SECTION,
        amount: roundOff,
      }),
    );
  }

  const sections = new Map<string, { total: DisclosureSectionTotal; amount: Money }>();
  for (const line of premiumLines) {
    const entry = sections.get(line.disclosure_section);
    if (entry !== undefined) {
      entry.amount = entry.amount.plus(line.amount);
      continue;
    }
    const rule = resolveDisclosureSection(ctx.guideline, ctx.cls, line.code);
    sections.set(line.disclosure_section, {
      amount: line.amount,
      total: {
        code: rule.sectionCode,
        label: rule.sectionLabel,
        amount: line.amount,
        sort_order: rule.sortOrder,
        is_mandatory: rule.isMandatory,
        is_option_form_required: rule.isOptionFormRequired,
      },
    });
  }
  const disclosureSections = [...sections.values()]
    .map(({ total, amount }) => Object.freeze({ ...total, amount }))
    .sort((a, b) => a.sort_order - b.sort_order || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  const totals: Totals = Object.freeze({
    total_od: totalOd,
    total_tp: totalTp,
    disclosure_sections: Object.freeze(disclosureSections),
    net_premium: net,
    gst: Object.freeze(groups),
    gst_total: displayedGst,
    final_premium: final,
  });
  return { lines: allLines, totals };
}
