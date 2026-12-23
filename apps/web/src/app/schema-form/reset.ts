// WEB-04 schema-form (specs/19 "## WEB-04" behaviour 3, 4; quote-flow-rules §2.2): resetting
// the controls a change makes stale. A changed variant, fuel, subclass or age clears every control
// after it in the order of disclosure; a changed class clears every input; then every value the
// schema no longer offers is removed, so a hidden field is never submitted. Pure.
import type { ClassSchema, QuoteRequest } from "@calc-v2/calc-core";
import { isOffered, isPathOffered } from "./visibility";
import { addonEntryOf, compact, type FieldId, type FormValue, getPath, isAddonEntry, leafPaths, setPath } from "./value";

/** The controls whose change clears the ones after them (quote-flow-rules §2.2), in schema order. */
const TRIGGERS: readonly FieldId[] = ["policy_variant", "inputs.fuel", "inputs.subclass", "inputs.vehicle_age"];

/** Members of the form value that are not schema fields and are always kept. */
const KEPT: ReadonlySet<FieldId> = new Set(["vehicle_class", "insurer_id"]);

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The path to clear for a schema field: an add-on value clears its whole add-on entry. */
const clearPathOf = (path: FieldId): FieldId => addonEntryOf(path) ?? path;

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
  }
  return pruneHidden(schema, out);
}

/**
 * The request a form value submits: hidden values removed. Its shape is checked by
 * `validateRequest` (CC-06), not here.
 */
export function toRequest(schema: ClassSchema, value: FormValue): QuoteRequest {
  const pruned = pruneHidden(schema, value);
  return { ...pruned, vehicle_class: schema.capability.cls } as unknown as QuoteRequest;
}
