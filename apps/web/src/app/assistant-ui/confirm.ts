// WEB-12 assistant-ui (specs/19 "## WEB-12" purpose "what needs confirmation", behaviour 5
// "Destructive calls ask for confirmation"): which assistant calls the user confirms first. The
// registry asks only for a tool annotated `destructiveHint` (or with a `confirmWhen`), and every
// tool on the allow-list is annotated non-destructive by WEB-05, although several of them erase
// what the user entered: `clearAddons` removes every add-on, `setInput` of another class clears
// every input and a changed variant, fuel, subclass or age clears the controls after it, and
// `setVehicle` of another class drops fuel, band, zone and subclass. Their annotations are WEB-05's
// (and the framework is never patched), so this unit decides it per call instead: the call is run
// as a dry run on the card's data (the actions are pure), and a call that would remove or change a
// value it does not name asks the user through the shell's dialog (`registry.confirm`) before the
// loop may run it. A declined call runs as the refusal tool with the reason `declined`, which the
// loop treats as the registry's own decline (the rest of the response is not run).
// (confirm: the specs name no rule for what counts as destructive; this takes "erases or changes a
// value the call does not name". Clearing the named field itself (`value: null`) or overwriting it
// is what the call says and is not asked; every change stays undoable through the audit.)
import {
  type AnyCardAction,
  type CommandRegistry,
  type ConfirmRequest,
  isBatchAction,
  isPlainObject,
  type JsonValue,
} from "@chlorofil-os/core";
import { tf } from "../strings";
import { clientType } from "../types/quoting/client";
import { quoteType } from "../types/quoting/quote";
import { vehicleType } from "../types/quoting/vehicle";
import { FIGURE_KEYS } from "./tools";

/** The card types whose actions are on the allow-list, by type name. */
type Actions = Readonly<Record<string, AnyCardAction<unknown>>>;
const ACTIONS: Readonly<Record<string, Actions>> = {
  [quoteType.type]: (quoteType.actions ?? {}) as unknown as Actions,
  [vehicleType.type]: (vehicleType.actions ?? {}) as unknown as Actions,
  [clientType.type]: (clientType.actions ?? {}) as unknown as Actions,
};

/** Call arguments as the dry run reads them. */
type Args = Readonly<Record<string, unknown>>;

/** The card actions that are dry-run: those on the allow-list that edit what the user entered. */
const EDITING = new Set(["card.quote.setInput", "card.quote.clearAddons", "card.client.setContact", "card.vehicle.setVehicle"]);

/**
 * Members of card data an edit may drop or change without erasing anything the user entered: the
 * engine's figures (`calculate` writes them again) and the status and refusal they imply.
 */
const DERIVED: ReadonlySet<string> = new Set<string>([...FIGURE_KEYS, "status", "problem"]);

/** `setInput` field paths (as the form names them) → the members of quote data they set. */
const QUOTE_FIELD_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  vehicle_class: ["vehicleClass"],
  policy_variant: ["variant"],
  insurer_id: ["insurerId", "insurerName"],
  rounding: ["rounding"],
};

/** The data paths the call `tool(args)` names, so changing them is what it asks for. */
export function namedPaths(tool: string, args: Args): string[] {
  const { cardId: _cardId, ...rest } = args;
  if (tool !== "card.quote.setInput") return Object.keys(rest);
  const field = rest["field"];
  if (typeof field !== "string") return [];
  const members = QUOTE_FIELD_MEMBERS[field];
  if (members !== undefined) return [...members];
  // An add-on value names its whole add-on entry: clearing one value clears the entry (WEB-04).
  const addon = /^inputs\.addons\.[^.]+/.exec(field);
  return addon === null ? [field] : [addon[0]];
}

/** Every leaf of `value` as a dotted path (an empty object is a leaf), with its value. */
export function leaves(value: unknown, path = ""): [string, unknown][] {
  if (!isPlainObject(value)) return path === "" ? [] : [[path, value]];
  const entries = Object.entries(value);
  if (entries.length === 0) return path === "" ? [] : [[path, value]];
  return entries.flatMap(([key, inner]) => leaves(inner, path === "" ? key : `${path}.${key}`));
}

function valueAt(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (!isPlainObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

const covered = (path: string, named: readonly string[]): boolean =>
  named.some((name) => path === name || path.startsWith(`${name}.`) || name.startsWith(`${path}.`));

/**
 * The paths of `before` that `after` removes or changes and that the call does not name (`named`),
 * leaving out the derived members (figures, status). Empty: the call erases nothing.
 */
export function erasedPaths(before: unknown, after: unknown, named: readonly string[]): string[] {
  return leaves(before)
    .filter(([path]) => !DERIVED.has(path.split(".")[0] ?? ""))
    .filter(([path]) => !covered(path, named))
    .filter(([path, value]) => {
      const now = valueAt(after, path);
      // An empty object that now holds members (the inputs, an add-on entry) lost nothing.
      if (isPlainObject(value) && Object.keys(value).length === 0) return !isPlainObject(now);
      return JSON.stringify(now) !== JSON.stringify(value);
    })
    .map(([path]) => path);
}

/** A card as a dry run reads it: its type, display number, title and data. */
export interface CardState {
  readonly type: string;
  readonly number: string;
  readonly title: string;
  /** Undefined when the registry sent the data truncated: it cannot be judged. */
  readonly data: unknown;
}

/** The card `id` as the assistant may read it, or undefined (unknown, or outside the scope). */
export function readCard(registry: CommandRegistry, id: string): CardState | undefined {
  try {
    const text = registry.readResource(`chlorofil://card/${encodeURIComponent(id)}`, "assistant").contents[0]?.text;
    if (text === undefined) return undefined;
    const parsed: unknown = JSON.parse(text);
    if (!isPlainObject(parsed)) return undefined;
    const { meta, data, dataTruncated } = parsed;
    if (!isPlainObject(meta)) return undefined;
    const { type, number, title } = meta;
    if (typeof type !== "string") return undefined;
    return {
      type,
      number: typeof number === "string" ? number : "",
      title: typeof title === "string" ? title : "",
      data: dataTruncated === true ? undefined : data,
    };
  } catch {
    return undefined;
  }
}

/** What a dry run of one call found: it erases `erased` (empty: nothing), and leaves `after`. */
export interface DryRun {
  readonly erased: readonly string[];
  readonly after: unknown;
  readonly title: string;
}

/**
 * The call `tool(args)` run on `card`'s data without dispatching (the actions are pure). Undefined
 * when it is not an editing card action of the allow-list, or when the action refuses the
 * arguments (the registry reports that itself and nothing changes). Truncated data cannot be
 * judged, so it counts as erasing (confirm: the safe side; a quote stays far below the 16 KB).
 */
export function dryRun(tool: string, args: Args, card: CardState): DryRun | undefined {
  if (!EDITING.has(tool)) return undefined;
  const [, type, name] = tool.split(".");
  if (type !== card.type || name === undefined) return undefined;
  const action = ACTIONS[type]?.[name];
  if (action === undefined || isBatchAction(action)) return undefined;
  if (card.data === undefined) return { erased: ["data"], after: undefined, title: action.title };
  const { cardId: _cardId, ...actionArgs } = args;
  let after: unknown;
  try {
    after = action.run(card.data, actionArgs as never).data;
  } catch {
    return undefined;
  }
  return { erased: erasedPaths(card.data, after, namedPaths(tool, args)), after, title: action.title };
}

/**
 * The calls of one model response as the dry runs see them: each card is read once from the
 * registry, and a call that passed is applied to the copy, so a later call of the same response is
 * judged on the data it will actually meet (the loop runs them in order after the response).
 */
export function confirmations(registry: CommandRegistry) {
  const cards = new Map<string, CardState | undefined>();
  const cardOf = (id: string): CardState | undefined => {
    if (!cards.has(id)) cards.set(id, readCard(registry, id));
    return cards.get(id);
  };
  return {
    /** Whether the call may go to the loop: true when it erases nothing, or the user confirmed it. */
    async allows(tool: string, args: JsonValue): Promise<boolean> {
      if (!isPlainObject(args)) return true;
      const cardId = args["cardId"];
      if (typeof cardId !== "string") return true;
      const card = cardOf(cardId);
      if (card === undefined) return true;
      const run = dryRun(tool, args, card);
      if (run === undefined) return true;
      if (run.erased.length > 0) {
        const request: ConfirmRequest = {
          tool,
          title: tf("assistant.confirm.erases", { title: run.title, fields: run.erased.join(", ") }),
          caller: "assistant",
          args,
          card: { id: cardId, number: card.number, title: card.title },
        };
        if (!(await registry.confirm(request))) return false;
      }
      if (run.after !== undefined) cards.set(cardId, { ...card, data: run.after });
      return true;
    },
  };
}
