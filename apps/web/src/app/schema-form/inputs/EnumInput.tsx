// WEB-04 schema-form: a choice from the field's options (variant, zone, fuel, age, NCB, loading…).
// Up to four options are radios, so a choice is one tap; more are a list. NCB and loading are
// always chosen, never typed (behaviour 7).
import type { FieldSchema, FieldValue } from "@calc-v2/calc-core";
import { t } from "../../strings";
import { describedBy, FieldFrame, FOCUS_WITHIN_RING, INPUT_CLASS, optionLabel, storedOption } from "./shared";

export interface EnumInputProps {
  readonly id: string;
  readonly field: FieldSchema;
  readonly label: string;
  readonly value: unknown;
  readonly required: boolean;
  readonly messages: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (next: FieldValue | undefined) => void;
  readonly onBlur: () => void;
  /** Labels by option code that replace the catalogue ones (band ranges from the tariff). */
  readonly labels?: Readonly<Record<string, string>> | undefined;
  /** Always a list, whatever the number of options. */
  readonly asList?: boolean | undefined;
}

const RADIO_LIMIT = 4;

/**
 * Columns of a radio group: one equal cell per option up to three (a segmented control), two by
 * two for four, so no option ends up alone on a line however narrow the column. Labels wrap
 * inside their cell.
 */
const GRID_COLUMNS: Readonly<Record<number, string>> = { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3", 4: "grid-cols-2" };

export function EnumInput({ id, field, label, value, required, messages, disabled, onChange, onBlur, labels, asList }: EnumInputProps) {
  const options = field.options ?? [];
  const labelOf = (option: FieldValue) => labels?.[String(option)] ?? optionLabel(field, option);
  const selectedIndex = options.findIndex((o) => storedOption(field, o) === value);

  if (options.length <= RADIO_LIMIT && asList !== true) {
    return (
      <FieldFrame id={id} label={label} required={required} messages={messages} as="legend">
        <div role="radiogroup" className={`grid gap-2 ${GRID_COLUMNS[options.length] ?? "grid-cols-2"}`} onBlur={onBlur}>
          {options.map((option, index) => {
            const checked = index === selectedIndex;
            return (
              <label
                key={String(option)}
                className={`flex min-h-12 min-w-0 cursor-pointer items-center justify-center rounded-md border px-2 py-1.5 text-center text-sm leading-tight ${FOCUS_WITHIN_RING} ${
                  checked ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background text-foreground"
                }`}
              >
                <input
                  type="radio"
                  className="sr-only"
                  name={id}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onChange(storedOption(field, option))}
                />
                {labelOf(option)}
              </label>
            );
          })}
        </div>
      </FieldFrame>
    );
  }

  return (
    <FieldFrame id={id} label={label} required={required} messages={messages}>
      <select
        id={id}
        className={INPUT_CLASS}
        value={selectedIndex < 0 ? "" : String(selectedIndex)}
        disabled={disabled}
        onBlur={onBlur}
        onChange={(event) => {
          const option = options[Number(event.target.value)];
          onChange(event.target.value === "" || option === undefined ? undefined : storedOption(field, option));
        }}
        {...describedBy(id, messages)}
      >
        <option value="">{t("form.choose")}</option>
        {options.map((option, index) => (
          <option key={String(option)} value={String(index)}>
            {labelOf(option)}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}
