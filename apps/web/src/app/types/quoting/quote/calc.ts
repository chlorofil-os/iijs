// WEB-05 quoting: the pure parts shared by `quote` and `comparison`: editing the inputs through
// the class schema (WEB-04 resets), pricing a preview with calc-core (CC-10), and turning the
// server's saved quote into a snapshot. No React, no I/O; the bundle is passed in.
import {
  CalcError,
  type CalcResult,
  calculate,
  isRoundingPolicy,
  type PolicyVariant,
  type QuoteRequest,
  type RoundingPolicyCode,
  serialise,
  type TariffBundle,
  UnsupportedCombinationError,
  ValidationError,
  type ValidatedRequest,
  type VehicleClass,
} from "@calc-v2/calc-core";
import { type FormValue, labelText, resetDependents, setPath, toRequest } from "../../../schema-form";
import { t } from "../../../strings";
import { canSetRounding, explicitRounding } from "../access";
import {
  isPolicyVariant,
  isRecord,
  isVehicleClass,
  type QuoteProblem,
  type Snapshot,
  type SnapshotLine,
  type SnapshotSection,
} from "./data";
import { classFormFor } from "./schema";

/** What a request is built from: the class, the variant, the insurer and the inputs. */
export interface QuoteDraft {
  readonly vehicleClass: VehicleClass;
  readonly variant: PolicyVariant;
  readonly insurerId?: string;
  readonly rounding?: RoundingPolicyCode;
  readonly inputs: FormValue["inputs"];
}

function formOf(draft: QuoteDraft): FormValue {
  return {
    vehicle_class: draft.vehicleClass,
    policy_variant: draft.variant,
    ...(draft.insurerId === undefined ? {} : { insurer_id: draft.insurerId }),
    inputs: draft.inputs,
  };
}

/**
 * `draft` with `field` set to `value` (`null` or absent clears it), and the resets of WEB-04.
 * `vehicle_class` changes the class and clears every input; `policy_variant` and `inputs.*` go
 * through the class schema; `insurer_id` changes the insurer. A field the schema does not offer
 * is dropped (`ignored`). Throws a worded error for a value of the wrong kind.
 */
export function applyInput<D extends QuoteDraft>(
  draft: D,
  field: string,
  value: unknown,
  bundle: TariffBundle | undefined,
): { readonly draft: D; readonly ignored: boolean } {
  const next = value === null ? undefined : value;
  if (field === "rounding") {
    // Clearing is always allowed; setting one is for tariff and super admins only.
    if (next !== undefined && !canSetRounding()) throw new Error(t("quote.error.roundingStaffOnly"));
    if (next !== undefined && !isRoundingPolicy(next)) throw new Error(t("quote.error.badRounding"));
    const { rounding: _old, ...rest } = draft;
    return { draft: (next === undefined ? rest : { ...rest, rounding: next }) as D, ignored: false };
  }
  if (field === "vehicle_class") {
    if (!isVehicleClass(next)) throw new Error(t("quote.error.badClass"));
    if (next === draft.vehicleClass) return { draft, ignored: false };
    const { schema } = classFormFor(next, bundle);
    const variants = schema.capability.variants;
    const variant = variants.includes(draft.variant) ? draft.variant : (variants[0] ?? draft.variant);
    return { draft: { ...draft, vehicleClass: next, variant, inputs: {} }, ignored: false };
  }
  if (field === "insurer_id") {
    if (next !== undefined && typeof next !== "string") throw new Error(t("quote.error.badInsurer"));
    const { insurerId: _old, ...rest } = draft;
    return { draft: (next === undefined || next === "" ? rest : { ...rest, insurerId: next }) as D, ignored: false };
  }
  if (field !== "policy_variant" && !field.startsWith("inputs.")) {
    return { draft, ignored: true };
  }
  if (field === "policy_variant" && !isPolicyVariant(next)) throw new Error(t("quote.error.badVariant"));
  const { schema } = classFormFor(draft.vehicleClass, bundle);
  const prev = formOf(draft);
  const form = resetDependents(schema, prev, setPath(prev, field, next));
  const variant = isPolicyVariant(form.policy_variant) ? form.policy_variant : draft.variant;
  const ignored = next !== undefined && JSON.stringify(setPath(form, field, undefined)) === JSON.stringify(form);
  return { draft: { ...draft, variant, inputs: form.inputs }, ignored };
}

/** The calc-core request of `draft` (hidden values removed). */
export function requestOf(draft: QuoteDraft, bundle: TariffBundle | undefined): QuoteRequest {
  const { schema } = classFormFor(draft.vehicleClass, bundle);
  return toRequest(schema, formOf(draft));
}

/** A CalcError worded for the card: its code, the text of that code, field errors. */
export function problemOf(error: CalcError): QuoteProblem {
  const message = labelText(`calc.error.${error.code}`, error.message);
  if (error instanceof ValidationError || error instanceof UnsupportedCombinationError) {
    const fields: Record<string, string[]> = {};
    for (const e of error.errors) {
      const key = e.field === "" ? "request" : e.field;
      (fields[key] ??= []).push(labelText(`form.error.${e.code}`, e.message));
    }
    return { code: error.code, message, fields };
  }
  return { code: error.code, message };
}

/** A calc-core result as a card keeps it. */
export function snapshotOfResult(result: CalcResult<ValidatedRequest>): Snapshot {
  const s = serialise(result);
  return {
    rateCard: s.meta.rate_card,
    engineVersion: s.meta.engine,
    rounding: s.meta.rounding,
    lines: s.lines,
    totals: s.totals,
    pricingSource: s.meta.pricing_source,
    asOf: s.meta.as_of,
    ...(s.warnings.length === 0 ? {} : { warnings: s.warnings }),
  };
}

export type PreviewOutcome =
  | {
      readonly ok: true;
      readonly snapshot: Snapshot;
      readonly rateCardChecksum: string;
      readonly guidelineChecksum: string;
      readonly insurerOverrideChecksum?: string;
    }
  | { readonly ok: false; readonly problem: QuoteProblem };

/**
 * Prices `draft` on `bundle` as of `asOf` (behaviour 2): pure and synchronous. A CalcError is the
 * outcome `ok: false` with the worded problem; anything else is a bug and is thrown.
 */
export function pricePreview(draft: QuoteDraft, bundle: TariffBundle, asOf: string): PreviewOutcome {
  try {
    const rounding = explicitRounding(draft.rounding);
    const result = calculate(requestOf(draft, bundle), bundle, { asOf, ...(rounding ? { rounding } : {}) });
    return {
      ok: true,
      snapshot: snapshotOfResult(result),
      rateCardChecksum: result.meta.rate_card_checksum,
      guidelineChecksum: result.meta.guideline_checksum,
      ...(result.meta.insurer_override_checksum === null
        ? {}
        : { insurerOverrideChecksum: result.meta.insurer_override_checksum }),
    };
  } catch (error) {
    if (error instanceof CalcError) return { ok: false, problem: problemOf(error) };
    throw error;
  }
}

const text = (value: unknown, what: string): string => {
  if (typeof value !== "string") throw new Error(`${t("quote.error.badServerQuote")} (${what})`);
  return value;
};

/**
 * The snapshot of a saved quote as the server sent it (`Quote` of the contract). Throws a worded
 * error when it is not one. The server's figures are taken as they are: they govern (ADR-05).
 */
export function snapshotOfServerQuote(quote: unknown): { snapshot: Snapshot; id: string; checksums: Record<string, string> } {
  if (!isRecord(quote)) throw new Error(t("quote.error.badServerQuote"));
  const id = text(quote["id"], "id");
  const lines = quote["lines"];
  const sections = quote["disclosure_sections"];
  if (!Array.isArray(lines) || !Array.isArray(sections)) throw new Error(t("quote.error.badServerQuote"));
  const snapshotLines: SnapshotLine[] = lines.map((raw: unknown) => {
    if (!isRecord(raw)) throw new Error(t("quote.error.badServerQuote"));
    return {
      code: text(raw["code"], "line.code"),
      label: typeof raw["label"] === "string" ? raw["label"] : text(raw["code"], "line.code"),
      section: typeof raw["section"] === "string" ? raw["section"] : "OTHER",
      disclosure_section: typeof raw["disclosure_section"] === "string" ? raw["disclosure_section"] : "",
      amount: text(raw["amount"], "line.amount"),
      ...(typeof raw["base"] === "string" ? { base: raw["base"] } : {}),
      ...(typeof raw["rate"] === "string" ? { rate: raw["rate"] } : {}),
      ...(typeof raw["tax_group"] === "string" ? { tax_group: raw["tax_group"] } : {}),
      ...(raw["is_review_required"] === true ? { is_review_required: true } : {}),
    };
  });
  const snapshotSections: SnapshotSection[] = sections.map((raw: unknown, index: number) => {
    if (!isRecord(raw)) throw new Error(t("quote.error.badServerQuote"));
    return {
      code: text(raw["code"], "section.code"),
      label: typeof raw["label"] === "string" ? raw["label"] : text(raw["code"], "section.code"),
      amount: text(raw["amount"], "section.amount"),
      sort_order: index,
      is_mandatory: raw["is_mandatory"] === true,
      ...(raw["is_option_form_required"] === true ? { is_option_form_required: true } : {}),
    };
  });
  const checksums: Record<string, string> = { rateCardChecksum: text(quote["rate_card_checksum"], "rate_card_checksum") };
  if (typeof quote["guideline_checksum"] === "string") checksums["guidelineChecksum"] = quote["guideline_checksum"];
  if (typeof quote["insurer_override_checksum"] === "string") {
    checksums["insurerOverrideChecksum"] = quote["insurer_override_checksum"];
  }
  return {
    id,
    checksums,
    snapshot: {
      rateCard: text(quote["rate_card_id"], "rate_card_id"),
      engineVersion: text(quote["engine_version"], "engine_version"),
      ...(isRoundingPolicy(quote["rounding_policy"]) ? { rounding: quote["rounding_policy"] } : {}),
      lines: snapshotLines,
      totals: {
        total_od: text(quote["total_od"], "total_od"),
        total_tp: text(quote["total_tp"], "total_tp"),
        disclosure_sections: snapshotSections,
        net_premium: text(quote["net_premium"], "net_premium"),
        ...(Array.isArray(quote["gst"]) ? { gst: quote["gst"].map((item: unknown) => {
          if (!isRecord(item)) throw new Error(t("quote.error.badServerQuote"));
          return { group: text(item["group"], "gst.group"), rate: text(item["rate"], "gst.rate"),
            base: text(item["base"], "gst.base"), amount: text(item["amount"], "gst.amount") };
        }) } : {}),
        gst_total: text(quote["gst_total"], "gst_total"),
        final_premium: text(quote["final_premium"], "final_premium"),
      },
      pdfRef: id,
      pricingSource: typeof quote["insurer_override_id"] === "string" ? "insurer_override" : "base_tariff",
      ...(typeof quote["as_of"] === "string" ? { asOf: quote["as_of"] } : {}),
    },
  };
}
