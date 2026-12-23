// WEB-05 quoting: one insurer picker for the quote and the comparison. A search box over the
// insurer list (`GET /insurers`, motor only) with the choice shown as chips above it: one insurer
// or none (the base tariff) for a quote, up to four for a comparison. Keyboard: arrows move,
// Enter picks, Escape closes, Backspace in an empty box removes the last chip. ARIA combobox with
// a listbox (multi-select for the comparison).
import { type KeyboardEvent, useId, useMemo, useState } from "react";
import { fill } from "../../../schema-form";
import { t } from "../../../strings";
import { useInsurers } from "./hooks";

/** The base-tariff entry of a single picker: no insurer. */
const NONE = "";

export interface InsurerSearchProps {
  readonly id: string;
  readonly label: string;
  /** The chosen insurer ids, in order (empty: none). */
  readonly value: readonly string[];
  /** 1: one insurer or the base tariff; more: a multi-select of up to `max`. */
  readonly max: number;
  readonly disabled: boolean;
  /** The display name of a chosen id that may not be in the list (yet). */
  readonly nameOf: (insurerId: string) => string;
  /** The new choice and the names of the ids in it. */
  readonly onChange: (insurerIds: readonly string[], names: Readonly<Record<string, string>>) => void;
}

interface Entry {
  readonly id: string;
  readonly name: string;
}

const CHIP_CLASS =
  "inline-flex min-h-9 max-w-full items-center gap-1 rounded-full border border-primary/40 bg-primary/10 py-1 pl-3 pr-1 text-sm text-foreground";

function matches(name: string, slug: string, query: string): boolean {
  const hay = `${name} ${slug}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => hay.includes(word));
}

export function InsurerSearch({ id, label, value, max, disabled, nameOf, onChange }: InsurerSearchProps) {
  const listId = useId();
  const { insurers, problem, loading } = useInsurers();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const single = max <= 1;
  const full = !single && value.length >= max;

  const entries: readonly Entry[] = useMemo(() => {
    const found = insurers.filter((i) => matches(i.name, i.slug, query)).map((i) => ({ id: i.id, name: i.name }));
    return single && query.trim() === "" ? [{ id: NONE, name: t("insurer.none") }, ...found] : found;
  }, [insurers, query, single]);

  const displayName = (insurerId: string): string => insurers.find((i) => i.id === insurerId)?.name ?? nameOf(insurerId);
  const namesOf = (ids: readonly string[]): Record<string, string> => {
    const names: Record<string, string> = {};
    for (const insurerId of ids) names[insurerId] = displayName(insurerId);
    return names;
  };
  const isChosen = (entry: Entry) => (entry.id === NONE ? value.length === 0 : value.includes(entry.id));
  const isBlocked = (entry: Entry) => full && !isChosen(entry);

  const pick = (entry: Entry) => {
    if (single) {
      const ids = entry.id === NONE ? [] : [entry.id];
      onChange(ids, namesOf(ids));
      setOpen(false);
      setQuery("");
      return;
    }
    if (isBlocked(entry)) return;
    const ids = value.includes(entry.id) ? value.filter((v) => v !== entry.id) : [...value, entry.id];
    onChange(ids, namesOf(ids));
    setQuery("");
  };
  const remove = (insurerId: string) => {
    const ids = value.filter((v) => v !== insurerId);
    onChange(ids, namesOf(ids));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((n) => (entries.length === 0 ? 0 : (n + step + entries.length) % entries.length));
    } else if (event.key === "Enter") {
      const entry = entries[shownActive];
      if (open && entry !== undefined) {
        event.preventDefault();
        pick(entry);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
    } else if (event.key === "Backspace" && query === "" && value.length > 0) {
      const last = value[value.length - 1];
      if (last !== undefined) remove(last);
    }
  };

  const optionId = (index: number) => `${listId}-o${String(index)}`;
  const shownActive = Math.min(active, Math.max(entries.length - 1, 0));

  return (
    <div className="relative min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
        {single ? null : (
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {fill(t("insurer.chosen"), { n: value.length, max })}
          </span>
        )}
      </label>
      <div className="flex min-h-12 w-full flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring">
        {value.length === 0 && single ? (
          <span className="pl-1 text-sm text-muted-foreground">{t("quote.baseTariff")}</span>
        ) : null}
        {value.map((insurerId) => (
          <span key={insurerId} className={CHIP_CLASS}>
            <span className="truncate">{displayName(insurerId)}</span>
            <button
              type="button"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-primary/20 disabled:opacity-60"
              aria-label={fill(t("insurer.remove"), { name: displayName(insurerId) })}
              disabled={disabled}
              onClick={() => remove(insurerId)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </span>
        ))}
        <input
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          className="min-h-9 min-w-[8rem] flex-1 bg-transparent px-1 text-base text-foreground outline-none disabled:opacity-60"
          placeholder={t("insurer.search")}
          value={query}
          disabled={disabled || loading}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          {...(open && entries.length > 0 ? { "aria-activedescendant": optionId(shownActive) } : {})}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          aria-multiselectable={single ? undefined : true}
          className="absolute inset-x-0 z-20 mt-1 max-h-72 overflow-auto rounded-md border border-border bg-background p-1 shadow-lg"
        >
          {entries.length === 0 ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">{fill(t("insurer.noMatch"), { query: query.trim() })}</li>
          ) : (
            entries.map((entry, index) => {
              const chosen = isChosen(entry);
              const blocked = isBlocked(entry);
              return (
                <li
                  key={entry.id === NONE ? "none" : entry.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={chosen}
                  aria-disabled={blocked || undefined}
                  className={`flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded px-3 text-sm ${
                    index === shownActive ? "bg-muted" : ""
                  } ${blocked ? "cursor-not-allowed opacity-50" : ""} ${entry.id === NONE ? "text-muted-foreground" : ""}`}
                  // Keep the focus in the box: the pick happens on click, the list closes on blur.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => pick(entry)}
                >
                  <span className="min-w-0 truncate">{entry.name}</span>
                  {chosen ? (
                    <span aria-hidden="true" className="shrink-0 text-primary">
                      ✓
                    </span>
                  ) : null}
                </li>
              );
            })
          )}
        </ul>
      ) : null}
      {full ? <p className="mt-1 text-xs text-muted-foreground">{fill(t("insurer.limit"), { n: max })}</p> : null}
      {problem === undefined ? null : <p className="mt-1 text-xs text-muted-foreground">{t("quote.insurersUnavailable")}</p>}
    </div>
  );
}
