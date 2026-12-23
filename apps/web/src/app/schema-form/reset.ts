// WEB-04 schema-form (specs/19 "## WEB-04" behaviour 3, 4; quote-flow-rules §2.2): resetting
// the controls a change makes stale. A changed variant, fuel, subclass or age clears every control
// after it in the order of disclosure; a changed class clears every input; an answer whose option
// was switched for another is cleared; then every value the schema no longer offers is removed,
// and the request leaves out what the form does not show, so a hidden field is never submitted. Pure.
import type { ClassSchema, FieldSchema, QuoteRequest } from "@calc-v2/calc-core";
import { isOffered, isPathOffered, visibleFields } from "./visibility";
import { addonEntryOf, compact, type FieldId, type FormValue, getPath, isAddonEntry, leafPaths, setPath } from "./value";

/** The controls whose change clears the ones after them (quote-flow-rules §2.2), in schema order. */
const TRIGGERS: readonly FieldId[] = ["policy_variant", "inputs.fuel", "inputs.subclass", "inputs.vehicle_age"];

/** Members of the form value that are not schema fields and are always kept. */
const KEPT: ReadonlySet<FieldId> = new Set(["vehicle_class", "insurer_id"]);

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The path to clear for a schema field: an add-on value clears its whole add-on entry. */
const clearPathOf = (path: FieldId): FieldId => addonEntryOf(path) ?? path;

/** The schema entry that offers `path` for `value`, if any. */
const offeringEntry = (schema: ClassSchema, path: FieldId, value: FormValue): FieldSchema | undefined =>
  schema.fields.find((f) => f.field === path && isOffered(f, value));

/**
 * `value` without the members the schema does not offer: values of hidden fields, members no
 * field of the class has, add-on ticks of add-ons not offered. Repeated until nothing changes,
 * since removing one value can hide another.
 */
export function pruneHidden(schema: ClassSchema, value: FormValue): FormValue {
  let current = compact(value);
  for (let pass = 0; pass < 8; pass += 1) {
    let changed = false;
    for (const path of leafPaths(current)) {
      if (KEPT.has(path)) continue;
      const offered = isAddonEntry(path)
        ? schema.fields.some((f) => addonEntryOf(f.field) === path && isOffered(f, current))
        : isPathOffered(schema, path, current);
      if (!offered) {
        current = setPath(current, path, undefined);
        changed = true;
      }
    }
    current = compact(current);
    if (!changed) break;
  }
  return { ...current, inputs: current.inputs ?? {} };
}

/**
 * `next` after the resets its change from `prev` calls for:
 * - another class: every input is cleared (the schema is the new class's);
 * - another variant, fuel, subclass or age: every control after it in the schema is cleared;
 * - a kept answer whose schema entry changed with the change is cleared: a path offered by two
 *   entries (`inputs.adjustment.pct` for loading or discount, `inputs.miscd_imt.imt34` with or
 *   without a trailer) belongs to the option the earlier answer revealed (quote-flow-rules §2.2:
 *   "switching clears the other");
 * - then `pruneHidden`: `new` age drops NCB (NCB 0), EV drops the kit, a kit other than
 *   `external` drops the kit value, an unticked add-on drops its amount, and so on.
 */
export function resetDependents(schema: ClassSchema, prev: FormValue, next: FormValue): FormValue {
  let out: FormValue = next;
  if (prev.vehicle_class !== next.vehicle_class) {
    out = {
      ...(next.vehicle_class === undefined ? {} : { vehicle_class: next.vehicle_class }),
      ...(next.insurer_id === undefined ? {} : { insurer_id: next.insurer_id }),
      inputs: {},
    };
  } else {
    const trigger = TRIGGERS.find((path) => !same(getPath(prev, path), getPath(next, path)));
    if (trigger !== undefined) {
      const index = schema.fields.findIndex((f) => f.field === trigger);
      if (index >= 0) {
        for (const field of schema.fields.slice(index + 1)) {
          if (field.field === trigger) continue;
          out = setPath(out, clearPathOf(field.field), undefined);
        }
      }
    }
    for (const path of leafPaths(out)) {
      if (KEPT.has(path) || isAddonEntry(path)) continue;
      if (!same(getPath(prev, path), getPath(out, path))) continue;
      const before = offeringEntry(schema, path, prev);
      const after = offeringEntry(schema, path, out);
      if (before !== undefined && after !== undefined && before !== after) out = setPath(out, path, undefined);
    }
  }
  return pruneHidden(schema, out);
}

/**
 * The request a form value submits: values of hidden fields removed, both those the schema does
 * not offer and those held back behind an unanswered control of the chain (behaviour 3: a hidden
 * field is never submitted). The form value itself keeps the held-back ones. Its shape is
 * checked by `validateRequest` (CC-06), not here.
 */
export function toRequest(schema: ClassSchema, value: FormValue): QuoteRequest {
  let pruned = pruneHidden(schema, value);
  const shown = new Set(visibleFields(schema, pruned));
  for (const path of leafPaths(pruned)) {
    if (KEPT.has(path) || !path.startsWith("inputs.")) continue;
    // A value of an add-on belongs to its tick: a hidden add-on is dropped whole, never sent as `{}`.
    const entry = addonEntryOf(path);
    const visible = entry === undefined ? shown.has(path) : [...shown].some((id) => addonEntryOf(id) === entry);
    if (!visible) pruned = setPath(pruned, entry ?? path, undefined);
  }
  pruned = compact(pruned);
  return { ...pruned, inputs: pruned.inputs ?? {}, vehicle_class: schema.capability.cls } as unknown as QuoteRequest;
}
