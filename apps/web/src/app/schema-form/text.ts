// WEB-04 schema-form: wording looked up by a key built at run time (a field path, an option code,
// an error code). The texts are in the host's catalogue (strings.ts, WEB-01); a key it lacks gives
// the fallback, so a new field or code from calc-core still shows something readable.
import { STRINGS, type StringKey, t } from "../strings";

const isKey = (key: string): key is StringKey => Object.hasOwn(STRINGS, key);

/** The text of `key` when the catalogue has it, else `fallback`. */
export function labelText(key: string, fallback: string): string {
  return isKey(key) ? t(key) : fallback;
}

/** `text` with each `{name}` replaced by `values[name]`. */
export function fill(text: string, values: Readonly<Record<string, string | number>>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
}

/** A readable fallback of a code: `own_damage_only` → `Own damage only`. */
export function humanise(code: string): string {
  const words = code.replace(/[_-]+/g, " ").trim();
  return words === "" ? code : words.charAt(0).toUpperCase() + words.slice(1);
}
