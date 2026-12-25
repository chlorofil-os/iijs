// WEB-05 quoting (specs/19 "## WEB-05" behaviour 8; quote-flow-rules §7.2, §7.3; doc 07 §2): the
// comparison's full view. The insurers (one to four, with the same searchable picker as the
// quote), the shared form, and one column per insurer with its lines side by side, recalculated
// 400 ms after the last change. Under each column's total, its rounding, read-only as in the
// quote (a tariff or super admin may override it there). Saving a column is a normal quote save
// (POST /quotes); the saved quote becomes a child `quote` card.
import { resolveRounding } from "@calc-v2/calc-core";
import { useEffect, useId, useState } from "react";
import { type FullContext, isRefusal, type JsonValue } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { isProblem, newIdempotencyKey } from "../../../api-client";
import { fieldLabel, fill, firstMissing, getPath, labelText, SchemaForm } from "../../../schema-form";
import { t } from "../../../strings";
import { getBundle } from "../../../tariff-cache";
import { canSaveQuote, explicitRounding } from "../access";
import { useBundleStatus, useInsurers, useMaySetRounding } from "../calculator/hooks";
import { InsurerSearch } from "../calculator/InsurerSearch";
import { ClassPicker, TariffBadge } from "../calculator/pickers";
import { RoundingNote, RoundingOverride, roundingSource } from "../calculator/rounding";
import { saveQuote } from "../calculator/save";
import { BUTTON_CLASS, ChildGrid } from "../parts";
import { adoptedData, amountText, classFormFor, QUOTE_TYPE, type QuoteData, type Snapshot } from "../quote";
import { gstLabel } from "../quote/summarize";
import { ContainerTile } from "../tile";
import { type ComparisonColumn, type ComparisonData, MAX_COLUMNS } from "./data";

const DEBOUNCE_MS = 400;

function lineAmount(snapshot: Snapshot | undefined, code: string): string | undefined {
  return snapshot?.lines.find((l) => l.code === code)?.amount;
}

function ComparisonView({ ctx }: { ctx: FullContext<ComparisonData> }) {
  const id = useId();
  const data = ctx.data;
  const tariff = useBundleStatus();
  const maySetRounding = useMaySetRounding();
  const { insurers } = useInsurers();
  const bundle = getBundle();
  const { schema, lists, choices } = classFormFor(data.vehicleClass, bundle);
  const form = { vehicle_class: data.vehicleClass, policy_variant: data.variant, inputs: data.inputs };
  const missing = firstMissing(schema, form);
  const [saving, setSaving] = useState<string | undefined>();
  const [message, setMessage] = useState<string | undefined>();
  const ro = ctx.readOnly;

  const call = (name: string, args: JsonValue) => {
    const result = ctx.callAction(name, args);
    if (isRefusal(result)) ctx.notify({ level: "error", text: result.reason });
  };

  /** The override of a column, only for a user who may set one. */
  const explicitOf = (insurerId: string) => (maySetRounding ? explicitRounding(data.roundingByInsurer?.[insurerId]) : undefined);

  const overrides = data.insurerIds.map((insurerId) => explicitOf(insurerId) ?? null);
  const key = JSON.stringify([data.vehicleClass, data.variant, data.inputs, data.insurerIds, overrides]);
  const bundleKey = bundle?.rateCard.checksum ?? "";
  const stale = data.columns === undefined;
  useEffect(() => {
    if (ro || bundleKey === "" || !stale || missing !== undefined || data.insurerIds.length === 0) return undefined;
    const timer = window.setTimeout(() => {
      const result = ctx.callAction("calculateAll", {});
      if (isRefusal(result)) ctx.notify({ level: "error", text: result.reason });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [key, bundleKey, stale, missing, ro]);

  const nameOf = (insurerId: string) =>
    data.insurerNames?.[insurerId] ?? insurers.find((i) => i.id === insurerId)?.name ?? t("quote.insurerUnknown");

  const saveColumn = async (column: ComparisonColumn) => {
    setSaving(column.insurerId);
    setMessage(undefined);
    const hold = ctx.holdPage(t("quote.saving"));
    try {
      const rounding = explicitOf(column.insurerId);
      const draft: QuoteData = {
        ...(rounding ? { rounding } : {}),
        vehicleClass: data.vehicleClass,
        variant: data.variant,
        insurerId: column.insurerId,
        insurerName: nameOf(column.insurerId),
        inputs: data.inputs,
        status: "draft",
        ...(column.preview === undefined ? {} : { preview: column.preview }),
      };
      // (confirm: the quote card does not exist before the save, so the comparison card is sent
      // as the source card; the saved quote's card is created under it right after.)
      const quote = await saveQuote({ draft, cardId: ctx.id, key: newIdempotencyKey() });
      const { data: quoteData } = adoptedData(draft, quote, new Date().toISOString());
      const created = ctx.addChild(QUOTE_TYPE, quoteData);
      if (isRefusal(created)) setMessage(created.reason);
      else ctx.notify({ level: "success", text: t("quote.saved") });
    } catch (error) {
      setMessage(isProblem(error) ? error.message : String(error));
    } finally {
      hold.release();
      setSaving(undefined);
    }
  };

  const columns = data.columns ?? [];
  const allLines = columns.flatMap((c) => c.preview?.lines ?? []);
  const codes = [...new Set(allLines.map((l) => l.code))];
  const labelOf = (code: string) => labelText(`line.${code}`, allLines.find((l) => l.code === code)?.label ?? code);
  const priced = columns.flatMap((c) => (c.preview === undefined ? [] : [c.preview]));
  // GST by group when every priced column has its groups; otherwise the total alone.
  const byGroup = priced.length > 0 && priced.every((p) => p.totals.gst !== undefined && p.totals.gst.length > 0);
  const groupCount = Math.max(0, ...priced.map((p) => p.totals.gst?.length ?? 0));
  const groups = byGroup ? [...new Set(priced.flatMap((p) => (p.totals.gst ?? []).map((g) => g.group)))] : [];
  const groupOf = (snapshot: Snapshot | undefined, group: string) => snapshot?.totals.gst?.find((g) => g.group === group);
  const groupLabel = (group: string) => {
    const sample = priced.map((p) => groupOf(p, group)).find((g) => g !== undefined);
    return sample === undefined ? t("calc.gst") : gstLabel(sample, groupCount);
  };

  let placeholder: string;
  if (data.insurerIds.length === 0) placeholder = t("comparison.noInsurers");
  else if (bundle === undefined) placeholder = tariff.state === "loading" ? t("tariff.loading") : t("tariff.unavailable");
  else if (missing !== undefined) placeholder = fill(t("quote.complete"), { field: fieldLabel(missing, schema.capability.insuredValueBasis) });
  else placeholder = t("quote.calculating");

  const amountCell = (amount: string | undefined, insurerId: string) => (
    <td key={insurerId} className="py-1 pl-3 text-right tabular-nums">
      {amount === undefined ? "—" : amountText(amount)}
    </td>
  );

  return (
    <div className="flex w-full flex-col gap-4 p-4">
      <TariffBadge status={tariff} />
      <InsurerSearch
        id={`${id}-insurers`}
        label={t("comparison.chooseInsurers")}
        value={data.insurerIds}
        max={MAX_COLUMNS}
        disabled={ro}
        nameOf={nameOf}
        onChange={(insurerIds, names) => call("setInsurers", { insurerIds: [...insurerIds], names: { ...names } })}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,480px)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <ClassPicker
            id={`${id}-class`}
            value={data.vehicleClass}
            disabled={ro}
            onChange={(cls) => call("setInput", { field: "vehicle_class", value: cls })}
          />
          <SchemaForm
            schema={schema}
            lists={lists}
            choices={choices}
            value={form}
            errors={data.problem?.fields}
            disabled={ro}
            onChange={(next, field) => {
              const value = getPath(next, field);
              call("setInput", { field, value: value === undefined ? null : (value as JsonValue) });
            }}
          />
        </div>
        <div className="min-w-0 overflow-x-auto" aria-live="polite">
          {columns.length === 0 ? (
            <p className="text-sm text-muted-foreground">{placeholder}</p>
          ) : (
            <table className="w-full text-sm">
              <caption className="pb-2 text-left text-xs text-muted-foreground">{t("quote.previewBadge")}</caption>
              <thead>
                <tr>
                  <th scope="col" className="text-left font-medium">
                    {t("comparison.line")}
                  </th>
                  {columns.map((c) => (
                    <th key={c.insurerId} scope="col" className="pl-3 text-right font-semibold">
                      {nameOf(c.insurerId)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {codes.map((code) => (
                  <tr key={code} className="border-t border-border">
                    <th scope="row" className="py-1 text-left font-normal">
                      {labelOf(code)}
                    </th>
                    {columns.map((c) => amountCell(lineAmount(c.preview, code), c.insurerId))}
                  </tr>
                ))}
                <tr className="border-t border-border font-medium">
                  <th scope="row" className="py-1 text-left">
                    {t("calc.netPremium")}
                  </th>
                  {columns.map((c) => amountCell(c.preview?.totals.net_premium, c.insurerId))}
                </tr>
                {byGroup ? (
                  groups.map((group) => (
                    <tr key={group}>
                      <th scope="row" className="py-1 text-left font-normal">
                        {groupLabel(group)}
                      </th>
                      {columns.map((c) => amountCell(groupOf(c.preview, group)?.amount, c.insurerId))}
                    </tr>
                  ))
                ) : (
                  <tr>
                    <th scope="row" className="py-1 text-left font-normal">
                      {t("calc.gst")}
                    </th>
                    {columns.map((c) => amountCell(c.preview?.totals.gst_total, c.insurerId))}
                  </tr>
                )}
                <tr className="border-t border-border font-semibold">
                  <th scope="row" className="py-1 text-left align-top">
                    {t("calc.finalPremium")}
                  </th>
                  {columns.map((c) => {
                    const rates = getBundle(c.insurerId) ?? bundle;
                    const explicit = explicitOf(c.insurerId);
                    const resolved = rates === undefined ? undefined : resolveRounding(explicit, rates);
                    const policy = c.preview?.rounding;
                    return (
                      <td key={c.insurerId} className="py-1 pl-3 text-right align-top">
                        {c.preview === undefined ? (
                          <span className="text-xs font-normal text-destructive">{c.problem?.message ?? "—"}</span>
                        ) : (
                          <span className="tabular-nums">{amountText(c.preview.totals.final_premium)}</span>
                        )}
                        <div className="mt-1 flex flex-col items-end gap-1 font-normal">
                          {policy === undefined ? null : (
                            <RoundingNote policy={policy} source={policy === resolved ? roundingSource(explicit, rates) : undefined} />
                          )}
                          {maySetRounding && !ro ? (
                            <div className="w-full min-w-[10rem] text-left">
                              <RoundingOverride
                                id={`${id}-rounding-${c.insurerId}`}
                                label={fill(t("quote.rounding.overrideOf"), { insurer: nameOf(c.insurerId) })}
                                value={explicit}
                                published={rates === undefined ? undefined : resolveRounding(undefined, rates)}
                                disabled={ro}
                                onChange={(rounding) => call("setRounding", { insurerId: c.insurerId, ...(rounding ? { rounding } : {}) })}
                              />
                            </div>
                          ) : null}
                        </div>
                      </td>
                    );
                  })}
                </tr>
                <tr>
                  <td />
                  {columns.map((c) => (
                    <td key={c.insurerId} className="pl-3 pt-2 text-right">
                      <button
                        type="button"
                        className={BUTTON_CLASS}
                        disabled={!canSaveQuote() || ro || c.preview === undefined || saving !== undefined}
                        aria-busy={saving === c.insurerId}
                        onClick={() => void saveColumn(c)}
                      >
                        {saving === c.insurerId ? t("quote.saving") : t("comparison.save")}
                      </button>
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          )}
          {message === undefined ? null : (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {message}
            </p>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t("quote.disclaimer")}</p>
      <ChildGrid ctx={ctx} />
    </div>
  );
}

export const comparisonThumbnail = fromReact(ContainerTile);
export const comparisonFull = fromReact(ComparisonView);
