// WEB-04 schema-form: an integer or decimal field. Only digits and one decimal point are taken,
// with at most the field's decimals (2 for money); a pasted value is cleaned the same way
// (behaviour 7). A decimal stays a string end to end; an integer is stored as a whole number.
// Out of focus the value is shown with digit grouping (5,00,000); in focus it is shown as typed.
import type { FieldSchema } from "@calc-v2/calc-core";
import { useState } from "react";
import { formatGrouped } from "../../locale";
import { cleanNumber } from "../validate";
import { describedBy, FieldFrame, INPUT_CLASS } from "./shared";

export interface NumberInputProps {
  readonly id: string;
  readonly field: FieldSchema;
  readonly label: string;
  readonly value: unknown;
  readonly required: boolean;
  readonly messages: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (next: string | number | undefined) => void;
  readonly onBlur: () => void;
  /** Visually hidden label (the add-on amount, labelled by its tick). */
  readonly bare?: boolean;
}

export function NumberInput({ id, field, label, value, required, messages, disabled, onChange, onBlur, bare }: NumberInputProps) {
  const [focused, setFocused] = useState(false);
  const raw = typeof value === "number" || typeof value === "string" ? String(value) : "";
  const text = focused || raw === "" ? raw : formatGrouped(raw);
  const integer = field.type === "integer";
  const input = (
    <input
      id={id}
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      autoComplete="off"
      className={INPUT_CLASS}
      value={text}
      disabled={disabled}
      aria-label={bare === true ? label : undefined}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        onBlur();
      }}
      onChange={(event) => {
        const cleaned = cleanNumber(event.target.value, field);
        if (cleaned === "") onChange(undefined);
        else onChange(integer ? Number(cleaned) : cleaned);
      }}
      {...describedBy(id, messages)}
    />
  );
  if (bare === true) return input;
  return (
    <FieldFrame id={id} label={label} required={required} messages={messages}>
      {input}
    </FieldFrame>
  );
}
