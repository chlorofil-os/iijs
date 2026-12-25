// WEB-05 quoting (specs/19 "## WEB-05"; doc 07 §3; quote-flow-rules §2 to §6): the calculator,
// the `quote` card's full view. Form on the left (one schema-driven form for every class, WEB-04),
// the live breakdown on the right; on a phone the form, then the result, with a sticky bar that
// shows the final premium. Every change goes through the card's `setInput` action; 400 ms after the
// last one the pure `calculate` action prices a preview on the tariff held in memory (WEB-03);
// until then the total is hidden as out of date. Get Quotation saves on the server, whose figure
// governs (ADR-05).
import { resolveRounding } from "@calc-v2/calc-core";
import { useEffect, useId, useState } from "react";
import type { FullContext, JsonValue } from "@chlorofil-os/core";
import { isRefusal } from "@chlorofil-os/core";
import { fieldLabel, type FieldErrors, fill, firstMissing, getPath, SchemaForm } from "../../../schema-form";
import { t } from "../../../strings";
import { getBundle } from "../../../tariff-cache";
import { amountText } from "../quote/summarize";
import { classFormFor } from "../quote/schema";
import { formValueOf, type QuoteData, shownSnapshot } from "../quote/data";
import { Breakdown } from "./Breakdown";
import { Documents } from "./Documents";
import { GetQuotation } from "./GetQuotation";
import { explicitRounding } from "../access";
import { useBundleStatus, useMaySetRounding } from "./hooks";
import { InsurerSearch } from "./InsurerSearch";
import { ClassPicker, TariffBadge } from "./pickers";
import { RoundingNote, RoundingOverride, roundingSource } from "./rounding";

/** Recalculate this long after the last change (doc 07 §1 item 2). */
const DEBOUNCE_MS = 400;

export function Calculator({ ctx }: { ctx: FullContext<QuoteData> }) {
  const id = useId();
  const data = ctx.data;
  const tariff = useBundleStatus();
  const bundle = getBundle(data.insurerId);
  const { schema, lists, choices } = classFormFor(data.vehicleClass, bundle);
  const form = formValueOf(data);
  const missing = firstMissing(schema, form);
  const [serverErrors, setServerErrors] = useState<FieldErrors | undefined>();
  const [submitted, setSubmitted] = useState(false);
  const readOnly = ctx.readOnly;
  const maySetRounding = useMaySetRounding();
  const explicit = maySetRounding ? explicitRounding(data.rounding) : undefined;

  const set = (field: string, value: unknown, label?: string) => {
    const args: { [key: string]: JsonValue } = { field, value: value === undefined ? null : (value as JsonValue) };
    if (label !== undefined) args["label"] = label;
    const result = ctx.callAction("setInput", args);
    if (isRefusal(result)) ctx.notify({ level: "error", text: result.reason });
    setServerErrors(undefined);
  };

  // The preview follows the inputs: 400 ms after the last change, while the quote is a draft.
  const inputsKey = JSON.stringify([data.vehicleClass, data.variant, data.insurerId ?? null, explicit ?? null, data.inputs]);
  const bundleKey = bundle === undefined ? "" : `${bundle.rateCard.checksum}|${bundle.insurerOverride?.checksum ?? ""}`;
  const hasProblem = data.problem !== undefined;
  useEffect(() => {
    if (readOnly || bundleKey === "" || data.status !== "draft" || hasProblem || missing !== undefined) return undefined;
    const timer = window.setTimeout(() => {
      const result = ctx.callAction("calculate", {});
      if (isRefusal(result)) ctx.notify({ level: "error", text: result.reason });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // ctx.callAction and ctx.notify keep their identity for the life of the mount.
  }, [inputsKey, bundleKey, data.status, hasProblem, missing, readOnly]);

  const snapshot = data.status === "draft" ? undefined : shownSnapshot(data);
  const errors: FieldErrors | undefined = serverErrors ?? data.problem?.fields;
  const verified = data.status === "verified" && data.quoteId !== undefined;
  const resolved = bundle === undefined ? undefined : resolveRounding(explicit, bundle);

  let placeholder: string;
  if (bundle === undefined) placeholder = tariff.state === "loading" ? t("tariff.loading") : t("tariff.unavailable");
  else if (missing !== undefined) placeholder = fill(t("quote.complete"), { field: fieldLabel(missing, schema.capability.insuredValueBasis) });
  else if (hasProblem) placeholder = t("quote.noFigure");
  else placeholder = t("quote.calculating");

  return (
    <div className="grid w-full gap-6 p-4 pb-24 lg:grid-cols-[minmax(0,1fr)_minmax(320px,420px)] 2xl:grid-cols-[minmax(0,1fr)_minmax(400px,520px)] lg:pb-4">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <ClassPicker id={`${id}-class`} value={data.vehicleClass} disabled={readOnly} onChange={(cls) => set("vehicle_class", cls)} />
          <InsurerSearch
            id={`${id}-insurer`}
            label={t("quote.insurer")}
            value={data.insurerId === undefined ? [] : [data.insurerId]}
            max={1}
            disabled={readOnly}
            nameOf={(insurerId) => (insurerId === data.insurerId ? data.insurerName : undefined) ?? t("quote.insurerUnknown")}
            onChange={(ids, names) => {
              const chosen = ids[0];
              set("insurer_id", chosen, chosen === undefined ? undefined : names[chosen]);
            }}
          />
        </div>
        <TariffBadge status={tariff} />
        <SchemaForm
          schema={schema}
          lists={lists}
          choices={choices}
          value={form}
          errors={errors}
          submitted={submitted}
          disabled={readOnly}
          onChange={(next, field) => set(field, getPath(next, field))}
        />
      </div>

      <aside id={`${id}-result`} className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:self-start" aria-live="polite">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold">{t("quote.result")}</h3>
          {snapshot === undefined ? null : verified ? (
            <span className="rounded bg-chlorofil-success/15 px-1.5 py-0.5 text-xs text-chlorofil-success">{t("quote.status.verified")}</span>
          ) : (
            <span className="rounded bg-chlorofil-info/15 px-1.5 py-0.5 text-xs text-chlorofil-info">{t("quote.previewBadge")}</span>
          )}
          {snapshot?.pricingSource === undefined ? null : (
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {t(snapshot.pricingSource === "insurer_override" ? "quote.pricing.insurer_override" : "quote.pricing.base_tariff")}
            </span>
          )}
        </div>
        {data.problem === undefined ? null : (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
            {data.problem.message}
          </p>
        )}
        {snapshot === undefined ? (
          <p className="text-sm text-muted-foreground">{placeholder}</p>
        ) : (
          <>
            <Breakdown snapshot={snapshot} />
            {snapshot.rounding === undefined ? null : (
              <RoundingNote
                policy={snapshot.rounding}
                source={!verified && snapshot.rounding === resolved ? roundingSource(explicit, bundle) : undefined}
              />
            )}
          </>
        )}
        {maySetRounding && !readOnly && !verified ? (
          <RoundingOverride
            id={`${id}-rounding`}
            label={t("quote.rounding.override")}
            value={explicit}
            published={bundle === undefined ? undefined : resolveRounding(undefined, bundle)}
            disabled={readOnly}
            onChange={(value) => set("rounding", value)}
          />
        ) : null}
        <GetQuotation
          ctx={ctx}
          ready={missing === undefined && bundle !== undefined && !hasProblem}
          onNotReady={() => setSubmitted(true)}
          onFieldErrors={setServerErrors}
        />
        {verified && data.quoteId !== undefined ? <Documents quoteId={data.quoteId} title={ctx.meta.title} /> : null}
        <p className="text-xs text-muted-foreground">{t("quote.disclaimer")}</p>
      </aside>

      <div className="fixed inset-x-0 bottom-0 z-10 flex items-center justify-between gap-3 border-t border-border bg-background p-3 lg:hidden print:hidden">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{t("quote.finalPremium")}</p>
          <p className="text-lg font-semibold tabular-nums">
            {snapshot === undefined ? "—" : amountText(snapshot.totals.final_premium)}
          </p>
        </div>
        {/* A button, not an anchor: the card URL lives in the hash and must not change. */}
        <button
          type="button"
          className="min-h-12 rounded-md border border-input px-4 text-sm"
          onClick={() => document.getElementById(`${id}-result`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
        >
          {t("quote.showBreakdown")}
        </button>
      </div>
    </div>
  );
}
