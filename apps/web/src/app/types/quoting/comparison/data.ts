// WEB-05 quoting: the `comparison` card's data (specs/19 "## WEB-05"; quote-flow-rules §7.2,
// §7.3): one set of inputs priced for up to four insurers side by side. It persists nothing on the
// server; saving a column is a normal quote save into a child `quote` card. Pure.
import { isRoundingPolicy, type PolicyVariant, type QuoteInputs, type RoundingPolicyCode, type VehicleClass } from "@calc-v2/calc-core";
import {
  DEFAULT_CLASS,
  isPolicyVariant,
  isRecord,
  isSnapshot,
  isVehicleClass,
  type QuoteProblem,
  type Snapshot,
} from "../quote";
import { inputsOfVehicle, type VehicleData } from "../vehicle/data";

export const COMPARISON_TYPE = "comparison";

/** At most four insurer columns (doc 07 §2). */
export const MAX_COLUMNS = 4;

/** One column's last preview, or why it has none. */
export interface ComparisonColumn {
  readonly insurerId: string;
  readonly preview?: Snapshot;
  readonly problem?: QuoteProblem;
}

export interface ComparisonData {
  readonly vehicleClass: VehicleClass;
  readonly variant: PolicyVariant;
  readonly roundingByInsurer?: Readonly<Record<string, RoundingPolicyCode>>;
  readonly inputs: Partial<QuoteInputs>;
  readonly insurerIds: readonly string[];
  /** Display names by insurer id (confirm: not in the LLD; for the column headers and tiles). */
  readonly insurerNames?: Readonly<Record<string, string>>;
  /** The previews of the last `calculateAll`, in `insurerIds` order (confirm: not in the LLD). */
  readonly columns?: readonly ComparisonColumn[];
  /** Why the last `calculateAll` priced nothing (shared validation errors). */
  readonly problem?: QuoteProblem;
}

function isColumn(value: unknown): value is ComparisonColumn {
  return (
    isRecord(value) &&
    typeof value["insurerId"] === "string" &&
    (value["preview"] === undefined || isSnapshot(value["preview"])) &&
    (value["problem"] === undefined || (isRecord(value["problem"]) && typeof value["problem"]["code"] === "string"))
  );
}

export function isComparisonData(data: unknown): data is ComparisonData {
  return (
    isRecord(data) &&
    isVehicleClass(data["vehicleClass"]) &&
    isPolicyVariant(data["variant"]) &&
    (data["roundingByInsurer"] === undefined || (isRecord(data["roundingByInsurer"]) &&
      Object.values(data["roundingByInsurer"]).every(isRoundingPolicy))) &&
    isRecord(data["inputs"]) &&
    Array.isArray(data["insurerIds"]) &&
    data["insurerIds"].length <= MAX_COLUMNS &&
    data["insurerIds"].every((id: unknown) => typeof id === "string") &&
    (data["insurerNames"] === undefined ||
      (isRecord(data["insurerNames"]) && Object.values(data["insurerNames"]).every((n) => typeof n === "string"))) &&
    (data["columns"] === undefined || (Array.isArray(data["columns"]) && data["columns"].every(isColumn))) &&
    (data["problem"] === undefined || (isRecord(data["problem"]) && typeof data["problem"]["code"] === "string"))
  );
}

export const defaultComparisonData = (): ComparisonData => ({
  vehicleClass: DEFAULT_CLASS,
  variant: "comprehensive",
  inputs: {},
  insurerIds: [],
});

/** A copy compares again: the previews are dropped. */
export function copyComparisonData(data: ComparisonData): ComparisonData {
  const { columns: _columns, problem: _problem, ...rest } = data;
  return rest;
}

/** A comparison for a vehicle starts from its answers. */
export function comparisonForVehicle(v: VehicleData): ComparisonData {
  return { vehicleClass: v.vehicleClass, variant: "comprehensive", inputs: inputsOfVehicle(v), insurerIds: [] };
}
