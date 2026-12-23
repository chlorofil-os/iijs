// WEB-04 schema-form: one add-on (behaviour 4; quote-flow-rules §2.2): a tick that reveals its
// amount input, in rupees or, where the schema offers it, as a percentage of IDV or of basic OD.
// Ticked with no amount, the add-on is priced from the card's parameter (CC-06 AddonInput).
// Unticking clears it.
import { useState } from "react";
import type { FieldSchema } from "@calc-v2/calc-core";
import { labelText } from "../text";
import { type FieldId, isObject } from "../value";
import { NumberInput } from "./NumberInput";
import { INPUT_CLASS } from "./shared";

/** The amount sources of an add-on, in the order offered. */
const SOURCES = ["amount", "pct_of_idv", "pct_of_od"] as const;
type Source = (typeof SOURCES)[number];

export interface AddonInputProps {
  readonly id: string;
  /** `inputs.addons.<code>`. */
  readonly entry: FieldId;
  readonly label: string;
  /** Every schema entry of this add-on (one per amount source). */
  readonly fields: readonly FieldSchema[];
  readonly value: unknown;
  readonly messages: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (path: FieldId, next: unknown) => void;
  readonly onBlur: (path: FieldId) => void;
}

const sourceOf = (path: FieldId): Source | undefined => SOURCES.find((s) => path.endsWith(`.${s}`));

export function AddonInput({ id, entry, label, fields, value, messages, disabled, onChange, onBlur }: AddonInputProps) {
  const ticked = isObject(value);
  const sources = SOURCES.filter((s) => fields.some((f) => sourceOf(f.field) === s));
  const given = ticked ? sources.find((s) => value[s] !== undefined) : undefined;
  const [chosen, setChosen] = useState<Source>(sources[0] ?? "amount");
  const source = given ?? chosen;
  const field = fields.find((f) => sourceOf(f.field) === source);

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="flex min-h-12 cursor-pointer items-center gap-3 text-sm text-foreground">
        <input
          id={id}
          type="checkbox"
          className="h-5 w-5 rounded border-input"
          checked={ticked}
          disabled={disabled}
          onBlur={() => onBlur(entry)}
          onChange={(event) => onChange(entry, event.target.checked ? {} : undefined)}
        />
        {label}
      </label>
      {ticked && field !== undefined ? (
        <div className="mt-1 flex gap-2 pl-8">
          {sources.length > 1 ? (
            <select
              className={`${INPUT_CLASS} w-auto`}
              aria-label={labelText("form.addon.source", "Priced as")}
              value={source}
              disabled={disabled}
              onChange={(event) => {
                const next = SOURCES.find((s) => s === event.target.value) ?? "amount";
                setChosen(next);
                onChange(entry, {});
              }}
            >
              {sources.map((s) => (
                <option key={s} value={s}>
                  {labelText(`form.addon.${s}`, s)}
                </option>
              ))}
            </select>
          ) : null}
          <NumberInput
            id={`${id}-${source}`}
            field={field}
            label={`${label}: ${labelText(`form.addon.${source}`, source)}`}
            value={isObject(value) ? value[source] : undefined}
            required={false}
            messages={[]}
            disabled={disabled}
            bare
            onBlur={() => onBlur(field.field)}
            onChange={(next) => onChange(field.field, next)}
          />
        </div>
      ) : null}
      {messages.length === 0 ? null : (
        <ul className="mt-1 pl-8 text-sm text-destructive" aria-live="polite">
          {messages.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
