// WEB-04 schema-form: what every input shares: the label, the hint or error under it, the
// wording of a field and of an option. Options are matched by code, never by label (behaviour 7).
import type { ReactNode } from "react";
import type { FieldSchema, FieldValue } from "@calc-v2/calc-core";
import { formatAmount } from "../../locale";
import { fill, humanise, labelText } from "../text";
import type { FieldId } from "../value";

export const INPUT_CLASS =
  "block min-h-12 w-full rounded-md border border-input bg-background px-3 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60";

/**
 * A tick box: the ring shows where the keyboard focus is (WCAG 2.2 AA 2.4.7), set here rather than
 * left to the forms plugin's defaults.
 */
export const CHECK_CLASS =
  "h-5 w-5 rounded border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

/**
 * The ring on the visible box around a visually hidden control (a radio drawn as a segment): it
 * shows while the control inside has keyboard focus (WCAG 2.2 AA 2.4.7), so arrowing through a
 * group shows which option has focus before one is chosen.
 */
export const FOCUS_WITHIN_RING =
  "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2";

/** Enum fields whose options are list values of the card stored as whole numbers in the request. */
export const NUMERIC_ENUMS: ReadonlySet<FieldId> = new Set([
  "inputs.ncb_pct",
  "inputs.voluntary_deductible",
  "inputs.passenger_cover.pa_sum_insured",
]);

/** Enum fields whose options are percentages, and those whose options are rupee amounts. */
const PERCENT_ENUMS: ReadonlySet<FieldId> = new Set(["inputs.ncb_pct", "inputs.adjustment.pct"]);
const AMOUNT_ENUMS: ReadonlySet<FieldId> = new Set(["inputs.voluntary_deductible", "inputs.passenger_cover.pa_sum_insured"]);

/** The label of a field; the insured value is named by the class's basis (IDV or sum insured). */
export function fieldLabel(path: FieldId, basis?: "idv" | "sum_insured"): string {
  if (path === "inputs.insured_value" && basis !== undefined) {
    return labelText(`form.field.inputs.insured_value.${basis}`, basis === "idv" ? "IDV" : "Sum insured");
  }
  const last = path.split(".").pop() ?? path;
  return labelText(`form.field.${path}`, humanise(last));
}

/** The label of option `value` of `field`. */
export function optionLabel(field: FieldSchema, value: FieldValue): string {
  const code = String(value);
  const own = labelText(`form.option.${field.field}.${code}`, "");
  if (own !== "") return own;
  if (field.field === "inputs.vehicle_age" && typeof value === "number") {
    return value === 1 ? fill(labelText("form.age.year", "{n} year"), { n: value }) : fill(labelText("form.age.years", "{n} years"), { n: value });
  }
  if (PERCENT_ENUMS.has(field.field)) return `${code}%`;
  if (AMOUNT_ENUMS.has(field.field) && /^\d+(\.\d+)?$/.test(code)) {
    try {
      return formatAmount(code);
    } catch {
      return code;
    }
  }
  return labelText(`form.value.${code}`, humanise(code));
}

/** The value stored for option `value` of `field`: list values of NUMERIC_ENUMS as numbers. */
export function storedOption(field: FieldSchema, value: FieldValue): FieldValue {
  if (NUMERIC_ENUMS.has(field.field) && typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return value;
}

export interface FieldFrameProps {
  readonly id: string;
  readonly label: string;
  readonly required: boolean;
  readonly messages: readonly string[];
  readonly children: ReactNode;
  /** `legend` for a group of radios or ticks, `label` for one control. */
  readonly as?: "label" | "legend";
}

/** A field's label, its control and the messages under it, tied by id for screen readers. */
export function FieldFrame({ id, label, required, messages, children, as = "label" }: FieldFrameProps) {
  const errorList =
    messages.length === 0 ? null : (
      <ul id={`${id}-error`} className="mt-1 text-sm text-destructive" aria-live="polite">
        {messages.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
    );
  const mark = required ? (
    <span className="ml-0.5 text-destructive" aria-hidden="true">
      *
    </span>
  ) : null;
  if (as === "legend") {
    return (
      <fieldset className="min-w-0" aria-describedby={messages.length === 0 ? undefined : `${id}-error`}>
        <legend className="mb-1 text-sm font-medium text-foreground">
          {label}
          {mark}
        </legend>
        {children}
        {errorList}
      </fieldset>
    );
  }
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-foreground">
        {label}
        {mark}
      </label>
      {children}
      {errorList}
    </div>
  );
}

/** The accessibility attributes of a control with `messages`. */
export function describedBy(id: string, messages: readonly string[]) {
  return messages.length === 0
    ? { "aria-invalid": false as const }
    : { "aria-invalid": true as const, "aria-describedby": `${id}-error` };
}
