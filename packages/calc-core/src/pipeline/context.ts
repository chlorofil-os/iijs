// CC-09 pipeline: the calculation context (specs/15 "## CC-09"; doc 03 §1).
import { Money } from "../domain/index.js";
import type { IsoDate, Percent } from "../domain/index.js";
import type { Capability } from "../capability/index.js";
import type { InsurerOverrideCard, RegulatoryGuideline } from "../guideline/index.js";
import type { ValidatedRequest } from "../request/index.js";
import type { Line, Totals } from "../result/index.js";
import type { RoundingPolicy } from "../rounding/index.js";
import type { ParamBag, RateCard } from "../tariff/index.js";
import type { TaxGroupTotal } from "../tax/index.js";

export interface Accumulators {
  basicOd: Money;
  /** Σ OD lines before NCB (net of the voluntary deductible). */
  odBeforeNcb: Money;
  /** `odBeforeNcb` + the NCB line; equal to `odBeforeNcb` when the NCB step did not run. */
  odAfterNcb: Money;
  commercialDiscount: Money;
  addons: Money;
  /** Σ OD lines so far (kept by every OD line, so it is right whichever steps ran). */
  totalOd: Money;
  basicTp: Money;
  /** The tractor part of a misc-d tractor TP (IMT 34 `tp` base). */
  tractorTp: Money;
  /** Σ TP lines so far. */
  totalTp: Money;
  net: Money;
  loading: Money;
}

/** A TP amount worked out early and emitted once by `tp_items` (doc 03 §4 notes). */
export interface HeldAmount {
  readonly amount: Money;
  readonly base?: Money;
  readonly rate?: Percent;
  readonly isReviewRequired?: boolean;
}

export interface Context {
  readonly request: ValidatedRequest;
  readonly capability: Capability;
  readonly card: RateCard;
  readonly guideline: RegulatoryGuideline;
  readonly override?: InsurerOverrideCard;
  readonly params: ParamBag;
  readonly policy: RoundingPolicy;
  readonly asOf: IsoDate;
  lines: Line[];
  warnings: string[];
  acc: Accumulators;
  /**
   * TP amounts held for `tp_items`.
   * (confirm) Not in the LLD's Context; the LLD says steps 2, 5, 6 and 13 hold their TP amounts in the context.
   */
  held: { basicTp?: HeldAmount; cngTp?: HeldAmount; imt46?: HeldAmount; imt34?: HeldAmount; imt44?: HeldAmount };
  /** True when an OD rate came from the insurer override card. */
  usedOverride: boolean;
  /** Set by the `gst` step. */
  tax?: { groups: TaxGroupTotal[]; total: Money };
  /** Set by the `final` step. */
  totals?: Totals;
}

export interface ContextInit {
  request: ValidatedRequest;
  capability: Capability;
  card: RateCard;
  guideline: RegulatoryGuideline;
  override?: InsurerOverrideCard;
  params: ParamBag;
  policy: RoundingPolicy;
  asOf: IsoDate;
}

/** A fresh context: no lines, every accumulator zero. */
export function createContext(init: ContextInit): Context {
  const zero = Money.of("0");
  return {
    ...init,
    lines: [],
    warnings: [],
    acc: {
      basicOd: zero,
      odBeforeNcb: zero,
      odAfterNcb: zero,
      commercialDiscount: zero,
      addons: zero,
      totalOd: zero,
      basicTp: zero,
      tractorTp: zero,
      totalTp: zero,
      net: zero,
      loading: zero,
    },
    held: {},
    usedOverride: false,
  };
}
