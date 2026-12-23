// WEB-04 schema-form (specs/19 "## WEB-04"): the form value and the field-path helpers. A form
// value is a draft of a calculation request (CC-06 `QuoteRequest`) in which any input may still be
// missing; field paths are the ones of the class schema and of field errors (`policy_variant`,
// `inputs.zone`, `inputs.cng_lpg_kit.kit_value`). Pure: no React, no I/O.
import type { PolicyVariant, QuoteInputs, VehicleClass } from "@calc-v2/calc-core";

/** A draft calculation request: the request of CC-06 with every input optional. */
export interface FormValue {
  readonly vehicle_class?: VehicleClass;
  readonly policy_variant?: PolicyVariant;
  readonly insurer_id?: string;
  readonly inputs: Partial<QuoteInputs>;
}

/** A field path of the class schema (`FieldSchema.field`). */
export type FieldId = string;

type Obj = Record<string, unknown>;

export const isObject = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The value at `path` (dot separated), or undefined. */
export function getPath(value: unknown, path: FieldId): unknown {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (!isObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

/** A deep copy of a JSON-like value. */
export function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v: unknown) => cloneJson(v)) as T;
  if (isObject(value)) {
    const out: Obj = {};
    for (const [key, inner] of Object.entries(value)) out[key] = cloneJson(inner);
    return out as T;
  }
  return value;
}

/**
 * A copy of `value` with `next` at `path`; `undefined` removes the member. Missing objects on the
 * way are created. An object left empty by a removal stays (an add-on ticked without a value is
 * `{}`); `compact` removes the empty ones that mean nothing.
 */
export function setPath<T>(value: T, path: FieldId, next: unknown): T {
  const keys = path.split(".");
  const root: Obj = isObject(value) ? cloneJson(value) : {};
  let current: Obj = root;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i] ?? "";
    const inner = current[key];
    if (isObject(inner)) {
      current = inner;
    } else {
      if (next === undefined) return root as T;
      const created: Obj = {};
      current[key] = created;
      current = created;
    }
  }
  const last = keys[keys.length - 1] ?? "";
  if (next === undefined) delete current[last];
  else current[last] = cloneJson(next);
  return root as T;
}

/** The path of the add-on entry a field path belongs to (`inputs.addons.<code>`), or undefined. */
export function addonEntryOf(path: FieldId): FieldId | undefined {
  const parts = path.split(".");
  if (parts[0] !== "inputs" || parts[1] !== "addons" || parts.length < 3) return undefined;
  return parts.slice(0, 3).join(".");
}

/** Whether `path` is an add-on entry (`inputs.addons.<code>`), whose `{}` means "ticked". */
export const isAddonEntry = (path: FieldId): boolean => addonEntryOf(path) === path;

/**
 * `value` without empty objects that carry no meaning (an empty `adjustment`, `cng_lpg_kit`,
 * `passenger_cover`, `miscd_imt`, `imt46` or `addons`). An add-on entry `{}` is kept: it is a tick.
 */
export function compact<T>(value: T, path = ""): T {
  if (!isObject(value)) return value;
  const out: Obj = {};
  for (const [key, inner] of Object.entries(value)) {
    const innerPath = path === "" ? key : `${path}.${key}`;
    const next = compact(inner, innerPath);
    if (isObject(next) && Object.keys(next).length === 0 && !isAddonEntry(innerPath) && innerPath !== "inputs") continue;
    out[key] = next;
  }
  return out as T;
}

/** Every leaf path of `value` (an add-on entry `{}` counts as a leaf), in member order. */
export function leafPaths(value: unknown, path = ""): FieldId[] {
  if (!isObject(value)) return path === "" ? [] : [path];
  const entries = Object.entries(value);
  if (entries.length === 0) return path === "" ? [] : [path];
  return entries.flatMap(([key, inner]) => leafPaths(inner, path === "" ? key : `${path}.${key}`));
}

/** Whether a field holds an answer: not absent and not an empty text. */
export function isAnswered(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/** The empty form of a class. */
export function emptyFormValue(vehicleClass?: VehicleClass): FormValue {
  return vehicleClass === undefined ? { inputs: {} } : { vehicle_class: vehicleClass, inputs: {} };
}
