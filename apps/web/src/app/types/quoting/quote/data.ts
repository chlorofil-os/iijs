// WEB-05 quoting: the `quote` card's data (specs/19 "## WEB-05" LLD; doc 13 §4, §5). A quote
// holds its class, variant, insurer and inputs, the client-side preview (never authoritative,
// ADR-05) and, once Get Quotation ran, the server's snapshot and quote id. It holds no insured
// name or vehicle number: those go to the server only (behaviour 5). Pure, view-free.
import { isRoundingPolicy, type PolicyVariant, type QuoteInputs, type RoundingPolicyCode, type VehicleClass } from "@calc-v2/calc-core";
import type { FormValue } from "../../../schema-form";

export type QuoteStatus = "draft" | "calculated" | "verified";

/** One premium line as stored: the CC-08 serialised line (amounts are decimal strings). */
export interface SnapshotLine {
  readonly code: string;
  readonly label: string;
  readonly section: string;
  readonly disclosure_section: string;
  readonly base?: string;
  readonly rate?: string;
  readonly amount: string;
  readonly tax_group?: string;
  readonly is_review_required?: boolean;
}

export interface SnapshotSection {
  readonly code: string;
  readonly label: string;
  readonly amount: string;
  readonly sort_order?: number;
  readonly is_mandatory: boolean;
  readonly is_option_form_required?: boolean;
}

export interface SnapshotTaxGroup {
  readonly group: string;
  readonly base: string;
  readonly rate: string;
  readonly amount: string;
}

export interface SnapshotTotals {
  readonly total_od: string;
  readonly total_tp: string;
  readonly disclosure_sections: readonly SnapshotSection[];
  readonly net_premium: string;
  /** Per tax group. Early saved quotes retain only the combined GST total. */
  readonly gst?: readonly SnapshotTaxGroup[];
  readonly gst_total: string;
  readonly final_premium: string;
}

/** A calculation result as a card keeps it (specs/19 WEB-05 `Snapshot`). */
export interface Snapshot {
  /** The rate card: its code for a preview, its id for a server snapshot (confirm). */
  readonly rateCard: string;
  readonly rounding?: RoundingPolicyCode;
  readonly engineVersion: string;
  readonly lines: readonly SnapshotLine[];
  readonly totals: SnapshotTotals;
  /** The saved quote's PDF: the quote id it is fetched by. */
  readonly pdfRef?: string;
  readonly pricingSource?: "base_tariff" | "insurer_override";
  readonly asOf?: string;
  readonly warnings?: readonly string[];
}

/** Why the last calculation gave no figure: the CalcError code, its text and field errors. */
export interface QuoteProblem {
  readonly code: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, readonly string[]>>;
}

export interface QuoteData {
  readonly variant: PolicyVariant;
  readonly rounding?: RoundingPolicyCode;
  readonly vehicleClass: VehicleClass;
  readonly insurerId?: string;
  /** The insurer's display name when it was chosen, for the tile (confirm: not in the LLD). */
  readonly insurerName?: string;
  readonly inputs: Partial<QuoteInputs>;
  readonly status: QuoteStatus;
  /** Client result, not authoritative. */
  readonly preview?: Snapshot;
  readonly snapshot?: Snapshot;
  readonly quoteId?: string;
  readonly verifiedAt?: string;
  readonly rateCardChecksum?: string;
  readonly guidelineChecksum?: string;
  readonly insurerOverrideChecksum?: string;
  /** Fact bucket of the save, e.g. `period.2026-12`. */
  readonly quotedOn?: string;
  /** The last calculation's refusal (confirm: not in the LLD; kept so the view and tile can show it). */
  readonly problem?: QuoteProblem;
}

export const VEHICLE_CLASSES: readonly VehicleClass[] = [
  "two-wheeler",
  "two-wheeler-pcv",
  "private-car",
  "pcv-taxi",
  "pcv-three-wheeler",
  "pcv-bus",
  "gcv-three-wheeler",
  "gcv-four-wheeler",
  "misc-d",
];
export const POLICY_VARIANTS: readonly PolicyVariant[] = ["comprehensive", "liability_only", "own_damage_only"];
const STATUSES: readonly QuoteStatus[] = ["draft", "calculated", "verified"];

/**
 * The class a new quote starts with.
 * (confirm: the specs name none; the calculator lets the user change it first.)
 */
export const DEFAULT_CLASS: VehicleClass = "private-car";

export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const optionalString = (value: unknown): boolean => value === undefined || typeof value === "string";

export const isVehicleClass = (value: unknown): value is VehicleClass =>
  typeof value === "string" && (VEHICLE_CLASSES as readonly string[]).includes(value);

export const isPolicyVariant = (value: unknown): value is PolicyVariant =>
  typeof value === "string" && (POLICY_VARIANTS as readonly string[]).includes(value);

function isTotals(value: unknown): value is SnapshotTotals {
  return (
    isRecord(value) &&
    typeof value["final_premium"] === "string" &&
    typeof value["net_premium"] === "string" &&
    typeof value["gst_total"] === "string" &&
    Array.isArray(value["disclosure_sections"])
  );
}

export function isSnapshot(value: unknown): value is Snapshot {
  return (
    isRecord(value) &&
    typeof value["rateCard"] === "string" &&
    (value["rounding"] === undefined || isRoundingPolicy(value["rounding"])) &&
    typeof value["engineVersion"] === "string" &&
    Array.isArray(value["lines"]) &&
    value["lines"].every((l: unknown) => isRecord(l) && typeof l["code"] === "string" && typeof l["amount"] === "string") &&
    isTotals(value["totals"])
  );
}

export function isQuoteData(data: unknown): data is QuoteData {
  if (!isRecord(data)) return false;
  return (
    isPolicyVariant(data["variant"]) &&
    (data["rounding"] === undefined || isRoundingPolicy(data["rounding"])) &&
    isVehicleClass(data["vehicleClass"]) &&
    isRecord(data["inputs"]) &&
    typeof data["status"] === "string" &&
    (STATUSES as readonly string[]).includes(data["status"]) &&
    (data["preview"] === undefined || isSnapshot(data["preview"])) &&
    (data["snapshot"] === undefined || isSnapshot(data["snapshot"])) &&
    (data["problem"] === undefined || (isRecord(data["problem"]) && typeof data["problem"]["code"] === "string")) &&
    ["insurerId", "insurerName", "quoteId", "verifiedAt", "rateCardChecksum", "guidelineChecksum", "insurerOverrideChecksum", "quotedOn"].every(
      (key) => optionalString(data[key]),
    )
  );
}

export function defaultQuoteData(vehicleClass: VehicleClass = DEFAULT_CLASS, variant: PolicyVariant = "comprehensive"): QuoteData {
  return { variant, vehicleClass, inputs: {}, status: "draft" };
}

/** A copy is a draft (behaviour 6): no quote id, no verification, no server snapshot. */
export function copyQuoteData(data: QuoteData): QuoteData {
  const { quoteId: _id, verifiedAt: _at, snapshot: _snapshot, quotedOn: _on, ...rest } = data;
  return { ...rest, status: "draft" };
}

/** The form value of a quote (WEB-04). */
export function formValueOf(data: QuoteData): FormValue {
  return {
    vehicle_class: data.vehicleClass,
    policy_variant: data.variant,
    ...(data.insurerId === undefined ? {} : { insurer_id: data.insurerId }),
    inputs: data.inputs,
  };
}

/** The figure a quote shows: the server's once saved, else the preview. */
export function shownSnapshot(data: QuoteData): Snapshot | undefined {
  return data.snapshot !== undefined && data.status === "verified" ? data.snapshot : data.preview;
}

/** `data` without the members whose value is undefined (card data must be JSON). */
export function withoutUndefined<T extends object>(data: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) if (value !== undefined) out[key] = value;
  return out as T;
}
