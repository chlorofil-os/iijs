// WEB-05 quoting: the `quote` card's actions (specs/19 "## WEB-05"; doc 13 §4). All pure and
// synchronous, so the form, the assistant and the palette share one code path: `setInput`,
// `calculate` (a preview on the tariff bundle held in memory, WEB-03), `adopt` (the server's
// snapshot after Get Quotation) and `clearAddons`. Saving is not an action: it is the view's
// `POST /quotes` (async); the assistant can set inputs and calculate, never save.
import { type CardActionDef, cardAction, type JsonValue } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { getBundle, istToday } from "../../../tariff-cache";
import { applyInput, pricePreview, snapshotOfServerQuote } from "./calc";
import { type QuoteData, shownSnapshot, withoutUndefined } from "./data";

/** `data` back to an editable draft: the preview and the last refusal are stale. */
function edited(next: QuoteData): QuoteData {
  const { preview: _preview, problem: _problem, ...rest } = next;
  return { ...rest, status: "draft" };
}

const setInput = cardAction({
  title: "Set a quote input",
  description:
    "Sets one input of the quote by its field path: vehicle_class, policy_variant, insurer_id, or inputs.<name> " +
    "(inputs.zone, inputs.fuel, inputs.vehicle_age, inputs.insured_value, inputs.ncb_pct, inputs.addons.zero_dep …). " +
    "A null or missing value clears it. Later controls a change makes stale are cleared, as in the form.",
  inputSchema: {
    type: "object",
    properties: {
      field: { type: "string", minLength: 1, description: "Field path, e.g. inputs.zone." },
      value: { description: "The new value; null clears the field. Amounts are decimal strings." },
      label: { type: "string", description: "Display name of the insurer, with field insurer_id." },
    },
    required: ["field"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: QuoteData, args) {
    const { draft, ignored } = applyInput(data, args.field, args.value ?? null, getBundle(data.insurerId));
    let next: QuoteData = draft;
    if (args.field === "insurer_id") {
      const { insurerName: _name, ...rest } = next;
      next = draft.insurerId !== undefined && args.label !== undefined ? { ...rest, insurerName: args.label } : rest;
    }
    if (ignored || JSON.stringify(next) === JSON.stringify(data)) {
      return { data, result: { changed: false, ignored } };
    }
    return { data: edited(next), result: { changed: true, ignored: false } };
  },
});

const calculateAction = cardAction({
  title: "Calculate the premium",
  description:
    "Prices the quote on the device with the tariff in force today (a preview; the final figure comes on save). " +
    "Returns the final premium, or why there is none.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: QuoteData) {
    const bundle = getBundle(data.insurerId);
    // No tariff at all: a worded refusal, never a zero (WEB-03 behaviour 5).
    if (bundle === undefined) throw new Error(t("quote.refusal.noRates"));
    const outcome = pricePreview(data, bundle, istToday());
    if (!outcome.ok) {
      const { preview: _preview, ...rest } = data;
      const next: QuoteData = { ...rest, status: data.status === "verified" ? "verified" : "draft", problem: outcome.problem };
      return {
        data: JSON.stringify(next) === JSON.stringify(data) ? data : next,
        result: { ok: false, code: outcome.problem.code, message: outcome.problem.message },
      };
    }
    const { problem: _problem, insurerOverrideChecksum: _o, ...rest } = data;
    const next: QuoteData = withoutUndefined({
      ...rest,
      status: data.status === "verified" ? "verified" : "calculated",
      preview: outcome.snapshot,
      rateCardChecksum: outcome.rateCardChecksum,
      guidelineChecksum: outcome.guidelineChecksum,
      ...(outcome.insurerOverrideChecksum === undefined ? {} : { insurerOverrideChecksum: outcome.insurerOverrideChecksum }),
    });
    return {
      data: JSON.stringify(next) === JSON.stringify(data) ? data : next,
      result: {
        ok: true,
        final_premium: outcome.snapshot.totals.final_premium,
        pricing_source: outcome.snapshot.pricingSource ?? "base_tariff",
        preview: true,
      },
    };
  },
});

/**
 * The data of `data` after the server saved it as `quote` at `verifiedAt` (behaviour 4, 7): the
 * server's snapshot replaces the preview (a tampered or stale preview is overwritten), the card
 * points at the latest quote id. Also used by the comparison to create a saved quote card.
 */
export function adoptedData(
  data: QuoteData,
  quote: unknown,
  verifiedAt: string,
): { readonly data: QuoteData; readonly result: { [key: string]: JsonValue } } {
  const { snapshot, id, checksums } = snapshotOfServerQuote(quote);
  const previewFinal = shownSnapshot(data)?.totals.final_premium ?? null;
  const serverFinal = snapshot.totals.final_premium;
  const { problem: _problem, insurerOverrideChecksum: _o, guidelineChecksum: _g, ...rest } = data;
  const next: QuoteData = {
    ...rest,
    ...checksums,
    status: "verified",
    quoteId: id,
    verifiedAt,
    snapshot,
    preview: snapshot,
    quotedOn: `period.${verifiedAt.slice(0, 7)}`,
  };
  return {
    data: next,
    result: { quoteId: id, previewFinal, serverFinal, differs: previewFinal !== null && previewFinal !== serverFinal },
  };
}

const adopt = cardAction({
  title: "Adopt the saved quote",
  description: "Takes the server's saved quote (its snapshot and id) into the card after Get Quotation.",
  inputSchema: {
    type: "object",
    properties: {
      quote: { type: "object", description: "The saved quote as POST /quotes returned it." },
      verifiedAt: { type: "string", format: "date-time" },
    },
    required: ["quote", "verifiedAt"],
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  // Only the view adopts, after its own save: never the assistant or an external agent.
  exposedTo: ["ui"],
  run(data: QuoteData, args) {
    return adoptedData(data, args.quote, args.verifiedAt);
  },
});

const clearAddons = cardAction({
  title: "Clear the add-ons",
  description: "Removes every add-on cover from the quote.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: QuoteData) {
    if (data.inputs.addons === undefined) return { data, result: { changed: false } };
    const { addons: _addons, ...inputs } = data.inputs;
    return { data: edited({ ...data, inputs }), result: { changed: true } };
  },
});

export const quoteActions: Readonly<Record<string, CardActionDef<QuoteData>>> = {
  setInput,
  calculate: calculateAction,
  adopt,
  clearAddons,
};
