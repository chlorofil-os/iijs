// WEB-04 schema-form (specs/19 "## WEB-04" behaviour 7, 8; quote-flow-rules §3): input cleaning
// and validation. The rules are CC-06 `validateRequest`, run on the request the form would submit,
// so the client mirrors the server; messages are worded from the error code. Pure.
import { type ClassSchema, type FieldSchema, type OptionLists, validateRequest } from "@calc-v2/calc-core";
import { toRequest } from "./reset";
import { labelText } from "./text";
import type { FieldId, FormValue } from "./value";

/** Field errors by field path, the shape of a `422` problem's `errors` (WEB-02). */
export type FieldErrors = Readonly<Record<FieldId, readonly string[]>>;

/** An error code of `validateRequest` worded for a person (doc 07 §3, quote-flow-rules §3). */
function wordOf(code: string, message: string): string {
  return labelText(`form.error.${code}`, message);
}

/**
 * The client-side errors of `value`: `validateRequest` on the request it submits, keyed by field
 * path. `required` errors are listed apart, so the form shows them only after a blur or on save
 * (behaviour 8).
 */
export function validateForm(
  schema: ClassSchema,
  lists: OptionLists,
  value: FormValue,
): { readonly errors: FieldErrors; readonly required: ReadonlySet<FieldId> } {
  const result = validateRequest(toRequest(schema, value), schema.capability, lists);
  if (result.ok) return { errors: {}, required: new Set() };
  const errors: Record<FieldId, string[]> = {};
  const required = new Set<FieldId>();
  for (const error of result.errors) {
    const field = error.field === "" ? "request" : error.field;
    (errors[field] ??= []).push(wordOf(error.code, error.message));
    if (error.code === "required") required.add(field);
  }
  return { errors, required };
}

/**
 * A typed or pasted number cleaned (behaviour 7): digits and, for a decimal field, one decimal
 * point with at most `maxDecimals` digits after it. Anything else is dropped, never an error.
 */
export function cleanNumber(text: string, field: FieldSchema): string {
  const integer = field.type === "integer";
  let out = "";
  let point = false;
  let decimals = 0;
  const maxDecimals = field.limits?.maxDecimals ?? 2;
  for (const ch of text.replace(/[\s,₹]/g, "")) {
    if (ch >= "0" && ch <= "9") {
      if (point) {
        if (decimals >= maxDecimals) continue;
        decimals += 1;
      }
      out += ch;
    } else if (ch === "." && !integer && !point && maxDecimals > 0) {
      point = true;
      out += out === "" ? "0." : ".";
    }
  }
  return out;
}
