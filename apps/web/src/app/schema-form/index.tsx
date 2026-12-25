// WEB-04 schema-form (specs/19 "## WEB-04"; doc 07 §1, §3; quote-flow-rules §2 to §4): one form
// renderer for every vehicle class. It is driven by the class schema (CC-05 `toClassSchema`,
// served by `GET /vehicle-classes/{slug}/schema` or built from the tariff bundle), so no class has
// a screen of its own. Controls appear in the order of disclosure, stale answers are reset, hidden
// ones are never submitted, and errors are shown inline under the field they belong to.
import { type ReactNode, useId, useMemo, useState } from "react";
import type { ClassSchema, FieldSchema, OptionLists } from "@calc-v2/calc-core";
import { t } from "../strings";
import { AddonInput } from "./inputs/AddonInput";
import { BooleanInput } from "./inputs/BooleanInput";
import { EnumInput } from "./inputs/EnumInput";
import { NumberInput } from "./inputs/NumberInput";
import { fieldLabel } from "./inputs/shared";
import { resetDependents } from "./reset";
import { labelText } from "./text";
import { type FieldErrors, validateForm } from "./validate";
import { isRequired, shownFields } from "./visibility";
import { addonEntryOf, type FieldId, type FormValue, getPath, setPath } from "./value";

export { fill, humanise, labelText } from "./text";
export { cleanNumber, type FieldErrors, validateForm } from "./validate";
export { pruneHidden, resetDependents, toRequest } from "./reset";
export { firstMissing, holds, isOffered, isRequired, visibleFields } from "./visibility";
export {
  cloneJson,
  emptyFormValue,
  type FieldId,
  type FormValue,
  getPath,
  isAnswered,
  isObject,
  setPath,
} from "./value";
export { fieldLabel, optionLabel } from "./inputs/shared";

/**
 * (confirm: specs/19 names the props `capability value onChange errors`; the class schema served
 * for the capability (`ClassSchema`, which holds it) is passed as `schema`, since the option lists
 * and the gating are in the schema. `lists`, `submitted`, `disabled` and `choices` are what
 * behaviour 7 and 8 need from the caller: the card's option lists for `validateRequest`, the save
 * press for the "required" hint, and the band ranges of the card.)
 */
export interface SchemaFormProps {
  /** The class schema; its capability names the class. */
  readonly schema: ClassSchema;
  /** The card's option lists; without them (no tariff loaded) the form does not validate. */
  readonly lists?: OptionLists | undefined;
  readonly value: FormValue;
  /** The value after a change and its resets, and the path of the control that changed. */
  readonly onChange: (next: FormValue, field: FieldId) => void;
  /** Server field errors (`422` `errors[field]`), shown under the same field keys. */
  readonly errors?: FieldErrors | undefined;
  /** Save was pressed: every "required" hint shows, not only those of controls left. */
  readonly submitted?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  /**
   * Number fields drawn as a list of labelled choices instead of a box to type in, by field path
   * (the engine capacity and motor power bands: the band code is stored, the range is shown).
   */
  readonly choices?: Readonly<Record<FieldId, readonly FieldChoice[]>> | undefined;
}

/** One labelled choice of a number field. */
export interface FieldChoice {
  readonly value: number;
  readonly label: string;
}

/** The section a control belongs to (doc 07 §3): policy, vehicle, value, adjustments, covers. */
function sectionOf(path: FieldId): string {
  if (path === "policy_variant") return "policy";
  if (["inputs.insured_value", "inputs.ncb_transfer", "inputs.ncb_pct"].includes(path)) return "value";
  if (path.startsWith("inputs.adjustment") || path === "inputs.voluntary_deductible") return "adjustments";
  if (
    ["inputs.zone", "inputs.fuel", "inputs.subclass", "inputs.vehicle_age", "inputs.miscd_type"].includes(path) ||
    ["inputs.cc_band", "inputs.kw_band", "inputs.gvw_kg"].includes(path)
  ) {
    return "vehicle";
  }
  return "covers";
}

/** The messages of `path` and of its nested paths (`inputs.addons.zero_dep.amount` under the add-on). */
function messagesOf(errors: FieldErrors, path: FieldId): string[] {
  const out: string[] = [];
  for (const [key, list] of Object.entries(errors)) {
    if (key === path || key.startsWith(`${path}.`)) out.push(...list);
  }
  return [...new Set(out)];
}

/**
 * The calculator form of one class. Controlled: `value` in, `onChange` out. Client errors come
 * from `validateRequest` (CC-06) with `lists`; a "required" hint shows only after the control
 * was left or on save; server `errors` win for the fields they name. A malformed value never
 * breaks the screen: inputs clean what they take, and validation never throws.
 */
export function SchemaForm({ schema, lists, value, onChange, errors, submitted, disabled, choices }: SchemaFormProps) {
  const baseId = useId();
  const [touched, setTouched] = useState<ReadonlySet<FieldId>>(new Set());
  const shown = shownFields(schema, value);
  const client = useMemo(
    () => (lists === undefined ? undefined : validateForm(schema, lists, value)),
    [schema, lists, value],
  );

  const touch = (path: FieldId) => {
    if (!touched.has(path)) setTouched(new Set([...touched, path]));
  };
  const change = (path: FieldId, next: unknown) => {
    onChange(resetDependents(schema, value, setPath(value, path, next)), path);
  };
  const messages = (path: FieldId): string[] => {
    const server = errors === undefined ? [] : messagesOf(errors, path);
    if (server.length > 0) return server;
    if (client === undefined) return [];
    const isLeft = submitted === true || touched.has(path);
    const shownErrors: Record<FieldId, readonly string[]> = {};
    for (const [key, list] of Object.entries(client.errors)) {
      if (isLeft || !client.required.has(key)) shownErrors[key] = list;
    }
    return messagesOf(shownErrors, path);
  };

  const rendered = new Set<FieldId>();
  const items: ReactNode[] = [];
  let section = "";
  for (const field of shown) {
    const entry = addonEntryOf(field.field);
    const path = entry ?? field.field;
    if (rendered.has(path)) continue;
    rendered.add(path);

    const nextSection = sectionOf(path);
    if (nextSection !== section) {
      section = nextSection;
      items.push(
        <h3 key={`section-${section}-${path}`} className="pt-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground 2xl:col-span-2">
          {labelText(`form.section.${section}`, section)}
        </h3>,
      );
    }
    const id = `${baseId}-${path.replace(/\./g, "-")}`;
    const isDisabled = disabled === true;
    if (entry !== undefined) {
      items.push(
        <div key={path} className="2xl:col-span-2">
          <AddonInput
            id={id}
            entry={entry}
            label={labelText(`form.field.${entry}`, fieldLabel(entry))}
            fields={schema.fields.filter((f: FieldSchema) => addonEntryOf(f.field) === entry)}
            value={getPath(value, entry)}
            messages={messages(entry)}
            disabled={isDisabled}
            onChange={change}
            onBlur={touch}
          />
        </div>,
      );
      continue;
    }
    const common = {
      id,
      label: fieldLabel(field.field, schema.capability.insuredValueBasis),
      value: getPath(value, field.field),
      messages: messages(field.field),
      disabled: isDisabled,
      onBlur: () => touch(field.field),
    };
    const listed = field.type === "integer" ? choices?.[field.field] : undefined;
    if (listed !== undefined && listed.length > 0) {
      const labels: Record<string, string> = {};
      for (const choice of listed) labels[String(choice.value)] = choice.label;
      items.push(
        <EnumInput
          key={path}
          {...common}
          field={{ ...field, type: "enum", options: listed.map((choice) => choice.value) }}
          labels={labels}
          asList
          required={isRequired(field, value)}
          onChange={(next) => change(field.field, next)}
        />,
      );
      continue;
    }
    switch (field.type) {
      case "enum":
        // A row of three buttons takes the whole width on a wide screen, so a long label stays on one line.
        items.push(
          <div key={path} className={field.options?.length === 3 ? "2xl:col-span-2" : undefined}>
            <EnumInput
              {...common}
              field={field}
              required={isRequired(field, value)}
              onChange={(next) => change(field.field, next)}
            />
          </div>,
        );
        break;
      case "boolean":
        items.push(<BooleanInput key={path} {...common} onChange={(next) => change(field.field, next)} />);
        break;
      case "integer":
      case "decimal":
        items.push(
          <NumberInput
            key={path}
            {...common}
            field={field}
            required={isRequired(field, value)}
            onChange={(next) => change(field.field, next)}
          />,
        );
        break;
    }
  }

  const formLevel = [...(errors?.["request"] ?? []), ...(client?.errors["request"] ?? [])];
  return (
    <div className="grid gap-4 2xl:grid-cols-2 2xl:gap-x-6" aria-label={t("form.label")} role="group">
      {formLevel.length === 0 ? null : (
        <p role="alert" className="text-sm text-destructive 2xl:col-span-2">
          {formLevel.join(" ")}
        </p>
      )}
      {items}
    </div>
  );
}
export { INPUT_CLASS } from "./inputs/shared";
