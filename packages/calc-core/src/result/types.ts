// CC-08 result: the output document of the engine (specs/15 "## CC-08"; doc 03 §8).
import type { IsoDate, Money, Percent, RoundingPolicyCode, Section } from "../domain/index.js";

export interface Line {
  readonly code: string;
  /** English default from LINE_CODES; the client maps the code through its `strings` catalogue. */
  readonly label: string;
  readonly section: Section;
  /**
   * Section code of the guideline in force (CC-04 `resolveDisclosureSection`); `PAYABLE_SECTION` on the
   * `round_off` line, which belongs to no premium section.
   */
  readonly disclosure_section: string;
  readonly base?: Money;
  readonly rate?: Percent;
  /** Passed through the line rounding of the policy when the line is made. */
  readonly amount: Money;
  /** Set by the `gst` step; absent on the `round_off` line, which is not taxed. */
  readonly tax_group?: string;
  readonly is_review_required?: boolean;
}

/**
 * GST of one tax group. Structurally the CC-07 `TaxGroupTotal`, which this unit may not import (specs/14 §3.1).
 */
export interface TaxGroupAmount {
  readonly group: string;
  readonly base: Money;
  readonly rate: Percent;
  readonly amount: Money;
}

export interface DisclosureSectionTotal {
  readonly code: string;
  readonly label: string;
  readonly amount: Money;
  readonly sort_order: number;
  readonly is_mandatory: boolean;
  readonly is_option_form_required: boolean;
}

export interface Totals {
  readonly total_od: Money;
  readonly total_tp: Money;
  readonly disclosure_sections: readonly DisclosureSectionTotal[];
  readonly net_premium: Money;
  readonly gst: readonly TaxGroupAmount[];
  readonly gst_total: Money;
  readonly final_premium: Money;
}

export interface Meta {
  readonly engine: string;
  readonly rate_card: string;
  readonly rate_card_checksum: string;
  readonly guideline: string;
  readonly guideline_checksum: string;
  readonly insurer_id: string | null;
  readonly insurer_override: string | null;
  readonly insurer_override_checksum: string | null;
  readonly pricing_source: "base_tariff" | "insurer_override";
  readonly as_of: IsoDate;
  readonly rounding: RoundingPolicyCode;
  readonly currency: "INR";
}

/**
 * (confirm) `inputs` is typed by a parameter: the LLD writes `ValidatedRequest`, which is CC-06, a unit this one
 * may not import (specs/14 §3.1). CC-10 returns `CalcResult<ValidatedRequest>`.
 */
export interface CalcResult<TInputs = unknown> {
  readonly meta: Meta;
  readonly inputs: TInputs;
  readonly lines: readonly Line[];
  readonly totals: Totals;
  /** Non-blocking notes only (for example a used cell flagged is_review_required). */
  readonly warnings: readonly string[];
}
