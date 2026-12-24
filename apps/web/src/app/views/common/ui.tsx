// Shared by the first-party views (WEB-06, WEB-09, WEB-10): small controls on the shell's theme
// tokens (shadcn names from the chlorofil Tailwind preset). Texts come from the callers, which take
// them from strings.ts. Touch targets are at least 48 px high on phones (doc 07 §1.5).
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useId, useRef } from "react";
import { t } from "../../strings";
import { problemMessage } from "./problem";

type Variant = "primary" | "secondary" | "danger" | "ghost";

const VARIANTS: Readonly<Record<Variant, string>> = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  secondary: "border border-input bg-background hover:bg-muted",
  danger: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
  ghost: "hover:bg-muted",
};

export function Button({
  variant = "secondary",
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium disabled:pointer-events-none disabled:opacity-50 sm:min-h-10 ${VARIANTS[variant]} ${className}`}
      {...rest}
    />
  );
}

const INPUT = "block w-full rounded-md border border-input bg-background px-3 py-2 text-sm min-h-12 sm:min-h-10";

/** A labelled text input with its field errors. */
export function TextField({
  label,
  value,
  onChange,
  errors = [],
  hint,
  type = "text",
  autoComplete,
  inputMode,
  disabled,
  required,
  autoFocus,
  inputClassName,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  errors?: readonly string[];
  hint?: string;
  type?: string;
  autoComplete?: string;
  inputMode?: "text" | "numeric" | "email" | "tel" | "decimal";
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  /** Classes added to the input itself, after the shared ones (a code field centres its characters). */
  inputClassName?: string;
}) {
  const id = useId();
  const described = errors.length > 0 || hint !== undefined ? `${id}-note` : undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        className={inputClassName === undefined ? INPUT : `${INPUT} ${inputClassName}`}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={errors.length > 0}
        {...(described === undefined ? {} : { "aria-describedby": described })}
        {...(autoComplete === undefined ? {} : { autoComplete })}
        {...(inputMode === undefined ? {} : { inputMode })}
        {...(disabled === undefined ? {} : { disabled })}
        {...(required === undefined ? {} : { required })}
        {...(autoFocus === undefined ? {} : { autoFocus })}
      />
      {described === undefined ? null : (
        <div id={described} className="text-xs">
          {hint === undefined ? null : <p className="text-muted-foreground">{hint}</p>}
          {errors.map((message) => (
            <p key={message} className="text-destructive">
              {message}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** A labelled select. */
export function SelectField<V extends string>({
  label,
  value,
  options,
  onChange,
  errors = [],
  disabled,
}: {
  label: string;
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (value: V) => void;
  errors?: readonly string[];
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        className={INPUT}
        value={value}
        onChange={(e) => onChange(e.target.value as V)}
        aria-invalid={errors.length > 0}
        {...(disabled === undefined ? {} : { disabled })}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {errors.map((message) => (
        <p key={message} className="text-xs text-destructive">
          {message}
        </p>
      ))}
    </div>
  );
}

/** A labelled checkbox. */
export function CheckField({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex min-h-12 items-center gap-2 text-sm sm:min-h-10">
      <input
        type="checkbox"
        className="h-4 w-4 rounded border-input"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        {...(disabled === undefined ? {} : { disabled })}
      />
      {label}
    </label>
  );
}

/** The message of a failed call, or nothing. */
export function ProblemBanner({ error }: { error: unknown }) {
  if (error === undefined || error === null) return null;
  return (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {problemMessage(error)}
    </p>
  );
}

export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "success" | "warning" }) {
  const tones = {
    info: "border-border bg-muted text-foreground",
    success: "border-emerald-600/40 bg-emerald-600/10 text-foreground",
    warning: "border-amber-500/50 bg-amber-500/10 text-foreground",
  } as const;
  return (
    <div role="status" className={`rounded-md border px-3 py-2 text-sm ${tones[tone]}`}>
      {children}
    </div>
  );
}

export function Loading() {
  return (
    <p aria-busy="true" className="p-4 text-sm text-muted-foreground">
      {t("common.loading")}
    </p>
  );
}

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-lg border border-border p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {actions === undefined ? null : <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

const TONES: Readonly<Record<Tone, string>> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  success: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  warning: "bg-amber-500/20 text-amber-800 dark:text-amber-300",
  danger: "bg-destructive/15 text-destructive",
};

export function Chip({ label, tone = "neutral" }: { label: string; tone?: Tone }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}>{label}</span>;
}

export interface Column<R> {
  readonly key: string;
  readonly label: string;
  readonly render: (row: R) => ReactNode;
  readonly align?: "left" | "right";
}

/** A plain table; `rowClass` marks rows (flagged cells, violations). */
export function DataTable<R>({
  columns,
  rows,
  rowKey,
  empty,
  rowClass,
}: {
  columns: readonly Column<R>[];
  rows: readonly R[];
  rowKey: (row: R, index: number) => string;
  empty: string;
  rowClass?: (row: R) => string;
}) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left">
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`px-2 py-2 font-medium ${c.align === "right" ? "text-right" : ""}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={rowKey(row, index)} className={`border-b border-border ${rowClass?.(row) ?? ""}`}>
              {columns.map((c) => (
                <td key={c.key} className={`px-2 py-2 align-top ${c.align === "right" ? "text-right tabular-nums" : ""}`}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Tabs as a tablist; only the active panel is rendered by the caller. */
export function Tabs<K extends string>({ tabs, active, onChange, label }: { tabs: readonly { key: K; label: string }[]; active: K; onChange: (key: K) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-1 border-b border-border">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={tab.key === active}
          className={`min-h-12 px-3 text-sm sm:min-h-10 ${tab.key === active ? "border-b-2 border-primary font-semibold" : "text-muted-foreground hover:text-foreground"}`}
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** A modal dialog: Escape and the backdrop close it; focus moves into it when it opens. For the step-up prompt alone; a form uses `Panel`. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.querySelector<HTMLElement>("input, button, select, textarea")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        className="max-h-full w-full max-w-md space-y-4 overflow-y-auto rounded-lg bg-background p-6 text-foreground shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

/**
 * A form that opens inside its card, where it was asked for (CONTRIBUTING.md: forms open inside
 * their card; `Modal` is for the step-up prompt alone). It scrolls into view and takes the focus,
 * which goes back where it was when it closes; Escape inside it closes it and goes no further.
 */
export function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.scrollIntoView({ block: "nearest" });
    box.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      ref={box}
      aria-labelledby={id}
      className="max-w-2xl space-y-4 rounded-lg border border-primary/60 bg-background p-4 text-foreground"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <h3 id={id} className="text-base font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Copies `text` to the clipboard; false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
