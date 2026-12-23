// WEB-04 schema-form (specs/19 "## WEB-04" behaviour 1, 2, 5, 6; quote-flow-rules §2.1): which
// controls the form shows. Everything comes from the class schema (CC-05 `toClassSchema`): its
// field order is the order of disclosure and its `availableWhen` lists the gating, so no class has
// a rule of its own here. Pure.
import type { ClassSchema, FieldCondition, FieldSchema } from "@calc-v2/calc-core";
import { type FieldId, type FormValue, getPath, isAnswered } from "./value";

/**
 * The controls of the disclosure chain (quote-flow-rules §2.1 items 1 to 8): a later control is
 * shown only once each of these that is shown and required is answered. NCB and the additional
 * options are optional or depend on their own tick, so they do not hold the rest back.
 */
const CHAIN: ReadonlySet<FieldId> = new Set([
  "policy_variant",
  "inputs.zone",
  "inputs.fuel",
  "inputs.subclass",
  "inputs.vehicle_age",
  "inputs.miscd_type",
  "inputs.cc_band",
  "inputs.kw_band",
  "inputs.insured_value",
  "inputs.gvw_kg",
]);

/** Whether one condition of the schema holds for `value`. */
export function holds(condition: FieldCondition, value: FormValue): boolean {
  const current = getPath(value, condition.field);
  switch (condition.op) {
    case "in":
      return isAnswered(current) && condition.values.some((v) => v === current);
    case "not_in":
      return !isAnswered(current) || !condition.values.some((v) => v === current);
    case "gt":
      return typeof current === "number" && current > condition.value;
    case "set":
      return isAnswered(current);
    case "unset":
      return !isAnswered(current);
  }
}

/** Whether the schema offers `field` for `value` (every `availableWhen` condition holds). */
export function isOffered(field: FieldSchema, value: FormValue): boolean {
  return field.availableWhen.every((c) => holds(c, value));
}

/** Whether `field` must be answered for `value`: offered, and its `requiredWhen` conditions hold. */
export function isRequired(field: FieldSchema, value: FormValue): boolean {
  return field.requiredWhen !== null && isOffered(field, value) && field.requiredWhen.every((c) => holds(c, value));
}

/** Whether any entry of the schema with path `path` is offered for `value`. */
export function isPathOffered(schema: ClassSchema, path: FieldId, value: FormValue): boolean {
  return schema.fields.some((f) => f.field === path && isOffered(f, value));
}

/**
 * The schema entries to render for `value`, in the order of disclosure: offered by the schema, and
 * after every shown and required control of the chain that comes before them is answered.
 * Controls that do not apply are left out, not disabled (behaviour 6). `paid_driver` and
 * `ll_employees` are never both shown (behaviour 5; the capabilities never offer both).
 * Internal to the unit: the form renders these, `visibleFields` gives their paths.
 */
export function shownFields(schema: ClassSchema, value: FormValue): FieldSchema[] {
  const shown: FieldSchema[] = [];
  for (const field of schema.fields) {
    if (!isOffered(field, value)) continue;
    if (field.field === "inputs.ll_employees" && shown.some((f) => f.field === "inputs.paid_driver")) continue;
    shown.push(field);
    if (CHAIN.has(field.field) && isRequired(field, value) && !isAnswered(getPath(value, field.field))) break;
  }
  return shown;
}

/**
 * The field paths the form shows for `value`, in the order of disclosure, each once (specs/19
 * "## WEB-04" LLD: pure, ordered).
 * (confirm: specs/19 types the first argument as the Capability; the schema served for it
 * (`ClassSchema`, which holds the capability) is taken, since the option lists and the gating
 * are in the schema.)
 */
export function visibleFields(schema: ClassSchema, value: FormValue): FieldId[] {
  return [...new Set(shownFields(schema, value).map((f) => f.field))];
}

/** The first shown control that is required and not answered, if any (quote-flow-rules §2.3). */
export function firstMissing(schema: ClassSchema, value: FormValue): FieldId | undefined {
  return shownFields(schema, value).find((f) => isRequired(f, value) && !isAnswered(getPath(value, f.field)) && f.default === undefined)
    ?.field;
}
