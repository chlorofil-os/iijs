// WEB-04 schema-form: a cover that is on or off (pillion PA, paid driver, IMT-23, geo extension…).
// Unticked is the field's default and is not sent.
import { describedBy } from "./shared";

export interface BooleanInputProps {
  readonly id: string;
  readonly label: string;
  readonly value: unknown;
  readonly messages: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (next: boolean | undefined) => void;
  readonly onBlur: () => void;
}

export function BooleanInput({ id, label, value, messages, disabled, onChange, onBlur }: BooleanInputProps) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="flex min-h-12 cursor-pointer items-center gap-3 text-sm text-foreground">
        <input
          id={id}
          type="checkbox"
          className="h-5 w-5 rounded border-input"
          checked={value === true}
          disabled={disabled}
          onBlur={onBlur}
          onChange={(event) => onChange(event.target.checked ? true : undefined)}
          {...describedBy(id, messages)}
        />
        {label}
      </label>
      {messages.length === 0 ? null : (
        <ul id={`${id}-error`} className="mt-1 text-sm text-destructive" aria-live="polite">
          {messages.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
