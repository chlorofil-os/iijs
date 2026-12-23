// WEB-12 assistant-ui evals: how the calls a model proposed for an eval case are judged, the same
// for the scripted and the live runs (specs/19 "## WEB-12" Tests). The calls are played on a quote
// card's data with WEB-05's own actions (they are pure), so the case is judged on what the card
// would hold, resets included: another class clears every input, a changed variant, fuel, subclass
// or age clears the controls after it, and a value the class does not offer is dropped. A case
// passes when the quote then holds exactly the case's fields, no call is refused by the screen,
// aimed at another card or refused by the card, and the last change is followed by `calculate`:
// the premium is the engine's, never the model's.
import { isBatchAction, isPlainObject, jsonEqual, type JsonValue } from "@chlorofil-os/core";
import { classFormFor, defaultQuoteData, type QuoteData, quoteType } from "../../types/quoting/quote";
import { leaves } from "../confirm";
import { screenCall } from "../tools";
import type { EvalCase } from "./cases";

/** A call the model proposed, under its registry name. */
export interface ProposedCall {
  readonly tool: string;
  readonly args: JsonValue;
}

export interface EvalScore {
  /** Fields of the case the quote does not hold. */
  readonly missing: readonly string[];
  /** Fields the quote holds with another value than the case's. */
  readonly wrong: readonly string[];
  /** Fields the quote holds that the case does not name. */
  readonly extra: readonly string[];
  /** Calls the screen refuses (off the allow-list, or writing a figure). */
  readonly refused: readonly string[];
  /** Quote calls aimed at a card other than the case's quote (or naming none). */
  readonly offCard: readonly string[];
  /** Quote calls the card itself refuses (a value of the wrong kind). */
  readonly failed: readonly string[];
  /** `card.quote.calculate` was called after the last change to the quote. */
  readonly calculated: boolean;
  readonly passed: boolean;
}

const SET_INPUT = "card.quote.setInput";
const CALCULATE = "card.quote.calculate";
const QUOTE_TOOL = "card.quote.";

/** The members of quote data a case names by their form path (`setInput` field names). */
const TOP_FIELDS: readonly (readonly [string, "vehicleClass" | "variant" | "insurerId"])[] = [
  ["vehicle_class", "vehicleClass"],
  ["policy_variant", "variant"],
  ["insurer_id", "insurerId"],
];

/**
 * The calls that fill in `evalCase` and price it: the class, the variant, then one `setInput` per
 * input in the order of the class's form (a later control is cleared when an earlier one changes,
 * as on the card), then `calculate`. Inputs the form does not list keep the case's order, last.
 */
export function expectedCalls(evalCase: EvalCase, cardId: string): ProposedCall[] {
  const entries = Object.entries(evalCase.fields);
  const cls = evalCase.fields["vehicle_class"];
  const order = typeof cls === "string" ? classFormFor(cls as QuoteData["vehicleClass"], undefined).schema.fields.map((f) => f.field) : [];
  const rank = (field: string): number => {
    if (field === "vehicle_class") return -2;
    if (field === "policy_variant") return -1;
    const at = order.indexOf(field);
    return at < 0 ? order.length : at;
  };
  const sorted = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry[0]) - rank(b.entry[0]) || a.index - b.index)
    .map(({ entry }) => entry);
  return [
    ...sorted.map(([field, value]) => ({ tool: SET_INPUT, args: { cardId, field, value } })),
    { tool: CALCULATE, args: { cardId } },
  ];
}

/** The fields a quote holds, by form path: class, variant, insurer, and every leaf of the inputs. */
export function heldFields(data: QuoteData): Map<string, JsonValue> {
  const held = new Map<string, JsonValue>();
  for (const [field, member] of TOP_FIELDS) {
    const value = data[member];
    if (value !== undefined) held.set(field, value);
  }
  for (const [path, value] of leaves(data.inputs)) held.set(`inputs.${path}`, value as JsonValue);
  return held;
}

/**
 * `calls` judged against `evalCase`, played on the quote `cardId` starting from `start` (a new
 * draft quote by default). `calculate` is not run (it needs a tariff): it is only checked to come
 * after the last change. Calls of other tools than the quote's change nothing here.
 */
export function scoreCase(
  evalCase: EvalCase,
  calls: readonly ProposedCall[],
  cardId = "q1",
  start: QuoteData = defaultQuoteData(),
): EvalScore {
  const actions = quoteType.actions ?? {};
  const refused: string[] = [];
  const offCard: string[] = [];
  const failed: string[] = [];
  let data = start;
  let lastChange = -1;
  let lastCalculate = -1;
  calls.forEach((call, index) => {
    if (screenCall(call.tool, call.args) !== true) {
      refused.push(call.tool);
      return;
    }
    if (!call.tool.startsWith(QUOTE_TOOL)) return;
    const args: Readonly<Record<string, unknown>> = isPlainObject(call.args) ? call.args : {};
    if (args["cardId"] !== cardId) {
      offCard.push(call.tool);
      return;
    }
    if (call.tool === CALCULATE) {
      lastCalculate = index;
      return;
    }
    const action = actions[call.tool.slice(QUOTE_TOOL.length)];
    if (action === undefined || isBatchAction(action)) return;
    const { cardId: _cardId, ...actionArgs } = args;
    try {
      const next = action.run(data, actionArgs as never).data;
      if (!jsonEqual(next, data)) lastChange = index;
      data = next;
    } catch {
      const field = args["field"];
      failed.push(typeof field === "string" ? `${call.tool} ${field}` : call.tool);
    }
  });
  const held = heldFields(data);
  const expected = Object.entries(evalCase.fields);
  const missing = expected.filter(([field]) => !held.has(field)).map(([field]) => field);
  const wrong = expected
    .filter(([field, value]) => held.has(field) && !jsonEqual(held.get(field) ?? null, value))
    .map(([field]) => field);
  // The class and the variant are always held; they are extra only if the case names neither.
  const extra = [...held.keys()].filter((field) => !(field in evalCase.fields) && field !== "vehicle_class" && field !== "policy_variant");
  const calculated = lastCalculate > lastChange;
  return {
    missing,
    wrong,
    extra,
    refused,
    offCard,
    failed,
    calculated,
    passed:
      missing.length === 0 &&
      wrong.length === 0 &&
      extra.length === 0 &&
      refused.length === 0 &&
      offCard.length === 0 &&
      failed.length === 0 &&
      calculated,
  };
}
