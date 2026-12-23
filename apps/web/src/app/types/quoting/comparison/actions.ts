// WEB-05 quoting (specs/19 "## WEB-05" behaviour 8; CC-10 `calculateAll`): the `comparison`
// card's actions. `calculateAll` runs the engine once per insurer column with that insurer's
// override card or the base tariff; one failing column does not fail the others. Pure.
import { isRoundingPolicy, calculateAll } from "@calc-v2/calc-core";
import { type CardActionDef, cardAction } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { canSetRounding, explicitRounding } from "../access";
import { getBundle, istToday } from "../../../tariff-cache";
import { applyInput, problemOf, requestOf, snapshotOfResult } from "../quote";
import { type ComparisonColumn, type ComparisonData, MAX_COLUMNS } from "./data";

/** `next` as edited: the previews are stale. */
function edited(next: ComparisonData): ComparisonData {
  const { columns: _columns, problem: _problem, ...rest } = next;
  return rest;
}

const setInsurers = cardAction({
  title: "Set the insurers to compare",
  description: "Sets the insurer columns of the comparison (one to four insurer ids, in column order) and their display names.",
  inputSchema: {
    type: "object",
    properties: {
      insurerIds: { type: "array", items: { type: "string", minLength: 1 }, maxItems: MAX_COLUMNS, uniqueItems: true },
      names: { type: "object", description: "Display name by insurer id." },
    },
    required: ["insurerIds"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: ComparisonData, args) {
    const names: Record<string, string> = {};
    for (const id of args.insurerIds) {
      const given = args.names?.[id];
      const held = data.insurerNames?.[id];
      if (typeof given === "string") names[id] = given;
      else if (held !== undefined) names[id] = held;
    }
    const next: ComparisonData = edited({ ...data, insurerIds: [...args.insurerIds], insurerNames: names });
    const changed = JSON.stringify(next) !== JSON.stringify(data);
    return { data: changed ? next : data, result: { changed } };
  },
});

const setInput = cardAction({
  title: "Set a comparison input",
  description:
    "Sets one shared input of the comparison by its field path (vehicle_class, policy_variant or inputs.<name>); null clears it.",
  inputSchema: {
    type: "object",
    properties: {
      field: { type: "string", minLength: 1 },
      value: { description: "The new value; null clears the field." },
    },
    required: ["field"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: ComparisonData, args) {
    if (args.field === "rounding") throw new Error(t("quote.error.badRounding"));
    if (args.field === "insurer_id") throw new Error(t("comparison.useSetInsurers"));
    const { draft, ignored } = applyInput(data, args.field, args.value ?? null, getBundle());
    if (ignored || JSON.stringify(draft) === JSON.stringify(data)) return { data, result: { changed: false, ignored } };
    return { data: edited(draft), result: { changed: true, ignored: false } };
  },
});

const setRounding = cardAction({
  title: "Set rounding for one insurer",
  description:
    "Overrides the rounding of this column (tariff and super admins only). Omit rounding to use the published policy.",
  inputSchema: {
    type: "object",
    properties: { insurerId: { type: "string" }, rounding: { type: "string" } },
    required: ["insurerId"], additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: ComparisonData, args) {
    if (!data.insurerIds.includes(args.insurerId)) throw new Error(t("quote.error.badInsurer"));
    if (args.rounding !== undefined && !canSetRounding()) throw new Error(t("quote.error.roundingStaffOnly"));
    const roundingByInsurer = { ...data.roundingByInsurer };
    if (args.rounding === undefined) delete roundingByInsurer[args.insurerId];
    else if (isRoundingPolicy(args.rounding)) roundingByInsurer[args.insurerId] = args.rounding;
    else throw new Error(t("quote.error.badRounding"));
    return { data: edited({ ...data, roundingByInsurer }), result: { changed: true } };
  },
});

const calculateAllAction = cardAction({
  title: "Calculate every column",
  description: "Prices the shared inputs once per insurer column on the device (previews; a column's final figure comes when it is saved).",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: ComparisonData) {
    const base = getBundle();
    if (base === undefined) throw new Error(t("quote.refusal.noRates"));
    if (data.insurerIds.length === 0) throw new Error(t("comparison.noInsurers"));
    const request = requestOf(data, base);
    const outcomes = calculateAll(
      request,
      data.insurerIds.map((id) => {
        const rounding = explicitRounding(data.roundingByInsurer?.[id]);
        return { insurer_id: id, ...(rounding ? { rounding } : {}) };
      }),
      (insurerId) => getBundle(insurerId) ?? base,
      { asOf: istToday() },
    );
    const columns: ComparisonColumn[] = outcomes.map((outcome, index) => {
      const insurerId = data.insurerIds[index] ?? "";
      return outcome.ok
        ? { insurerId, preview: snapshotOfResult(outcome.result) }
        : { insurerId, problem: problemOf(outcome.error) };
    });
    const { problem: _problem, ...rest } = data;
    const next: ComparisonData = { ...rest, columns };
    return {
      data: JSON.stringify(next) === JSON.stringify(data) ? data : next,
      result: columns.map((c) => ({
        insurerId: c.insurerId,
        final_premium: c.preview?.totals.final_premium ?? null,
        problem: c.problem?.message ?? null,
      })),
    };
  },
});

export const comparisonActions: Readonly<Record<string, CardActionDef<ComparisonData>>> = {
  setInsurers,
  setRounding,
  setInput,
  calculateAll: calculateAllAction,
};
