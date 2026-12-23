// WEB-12 assistant-ui (specs/19 "## WEB-12" behaviour 3, 4, 5, 7; doc 13 §9 AI-3): the tools the
// assistant may call, and the screen every call the model proposes passes before the client runs
// it. The framework offers the assistant every tool exposed to it (`workspace.*` and the
// `card.<type>.*` actions of the types in scope); this unit narrows that to the allow-list, since
// the framework has no allow-list of its own and is never patched from here (doc 13 §8).
//
// What the screen does not repeat, because the registry already does it for every assistant call:
// arguments are checked against the tool's JSON Schema and created data against the type's
// `isValid`, a card outside the scope is `outsideScope`, a tool annotated destructive asks for
// confirmation (and the sixth change of a turn asks once for the rest), and every change is audited
// and undoable (behaviour 5, 7; framework spec 07-commands §4, 08-assistant §2, §6). No tool on the
// allow-list is annotated destructive, so the calls that erase what the user entered are found and
// confirmed by this unit itself (confirm.ts).
import { isPlainObject, type JsonValue, type RefusalCode, refuse, type ToolDef, ToolError } from "@chlorofil-os/core";
import type { AssistantEvent, ModelTool } from "@chlorofil-os/core/assistant/provider.js";
import { type StringKey, t } from "../strings";

/**
 * The only registry tools the assistant is offered and may run. Saving (Get Quotation) is not a
 * tool and `card.quote.adopt` is not here: the assistant sets inputs and calculates, the user saves
 * (behaviour 3, 4; ADR-05).
 */
export const ALLOWED_TOOLS = [
  "card.quote.setInput",
  "card.quote.calculate",
  "card.quote.clearAddons",
  "card.client.setContact",
  "card.vehicle.setVehicle",
  "workspace.card.create",
  "workspace.card.query",
] as const;

export type AllowedTool = (typeof ALLOWED_TOOLS)[number];

export const isAllowedTool = (name: string): name is AllowedTool => (ALLOWED_TOOLS as readonly string[]).includes(name);

/**
 * The registry tool that stands in for a refused call: the model's call is renamed to it, so the
 * loop runs it instead of the real tool and the refusal goes back to the model as the call's result
 * (behaviour 7). It is exposed to the assistant only, read-only, and never offered.
 */
export const REFUSED_TOOL = "calc.assistant.refused";

/**
 * Registry names travel to the model with `.` as `__` and come back the other way (framework spec
 * 07-commands §3; the registry refuses `__` in a name, so the mapping is reversible). The framework
 * does not export its own mapping, so it is repeated here.
 */
export const fromModelName = (name: string): string => name.replaceAll("__", ".");
export const toModelName = (name: string): string => name.replaceAll(".", "__");

/** The tools of a turn that the assistant is offered: those on the allow-list. */
export function allowedModelTools(tools: readonly ModelTool[]): readonly ModelTool[] {
  return tools.filter((tool) => isAllowedTool(fromModelName(tool.name)));
}

/**
 * The members of card data that hold an engine or server figure: a preview or saved snapshot, the
 * saved quote's id and time, the checksums of the cards it was priced on, its period fact, and a
 * comparison's priced columns. Only `calculate` and `adopt` write them (behaviour 3).
 */
export const FIGURE_KEYS = [
  "preview",
  "snapshot",
  "quoteId",
  "verifiedAt",
  "rateCardChecksum",
  "guidelineChecksum",
  "insurerOverrideChecksum",
  "quotedOn",
  "columns",
] as const;

/**
 * Whether the arguments of a `workspace.card.create` carry a figure: `data` with one of
 * `FIGURE_KEYS`, or a `status` other than `draft` (a card created as calculated or verified).
 * (confirm: the specs say the assistant "may not write totals, snapshots or adopt" but name no
 * rule for created data; the check is on the member names, whatever the card type.)
 */
function createsFigures(args: JsonValue): boolean {
  if (!isPlainObject(args)) return false;
  const data = args["data"];
  if (!isPlainObject(data)) return false;
  if (FIGURE_KEYS.some((key) => key in data)) return true;
  return data["status"] !== undefined && data["status"] !== "draft";
}

/**
 * Why a proposed call is refused: not on the allow-list, it would write a figure, or it would erase
 * what the user entered and the user declined it (confirm.ts).
 */
export type RefusalReason = "notAllowed" | "figures" | "declined";

/** Whether the assistant may make the call `tool(args)` (registry name); otherwise why not. */
export function screenCall(tool: string, args: JsonValue): true | Exclude<RefusalReason, "declined"> {
  if (!isAllowedTool(tool)) return "notAllowed";
  if (tool === "workspace.card.create" && createsFigures(args)) return "figures";
  return true;
}

/**
 * A provider event as the loop may see it: a tool call the screen refuses becomes a call of
 * `REFUSED_TOOL` naming the tool and the reason, with the same call id; every other event passes.
 */
export function screenEvent(event: AssistantEvent): AssistantEvent {
  if (event.type !== "tool-call") return event;
  const tool = fromModelName(event.name);
  const screened = screenCall(tool, event.args);
  if (screened === true) return event;
  return refusedCall(event.id, tool, screened);
}

/** The call `id` of `tool`, run instead as `REFUSED_TOOL` for `reason`. */
export function refusedCall(id: string, tool: string, reason: RefusalReason): AssistantEvent {
  return { type: "tool-call", id, name: toModelName(REFUSED_TOOL), args: { tool, reason } };
}

const REFUSED_SCHEMA = {
  type: "object",
  properties: {
    tool: { type: "string", minLength: 1 },
    reason: { type: "string", enum: ["notAllowed", "figures", "declined"] },
  },
  required: ["tool", "reason"],
  additionalProperties: false,
} as const;

/**
 * The refusal code of each reason. `declined` is the registry's own code for a call the user said
 * no to, so the loop stops the rest of the response as it does after the registry's dialog.
 */
const REFUSAL_CODE = { notAllowed: "notExposed", figures: "refused", declined: "declined" } as const satisfies Record<
  RefusalReason,
  RefusalCode
>;

const REFUSAL_TEXT = {
  notAllowed: "assistant.refusal.notAllowed",
  figures: "assistant.refusal.figures",
  declined: "assistant.refusal.declined",
} as const satisfies Record<RefusalReason, StringKey>;

/**
 * The definition of `REFUSED_TOOL`: it changes nothing and always ends in a refusal worded for the
 * user (the card-type wording wins over the shell's, `byType`), which the loop also hands the model.
 */
export function refusedToolDef(): ToolDef<typeof REFUSED_SCHEMA> {
  return {
    name: REFUSED_TOOL,
    title: t("assistant.refusedTitle"),
    description: t("assistant.refusedDescription"),
    inputSchema: REFUSED_SCHEMA,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    exposedTo: ["assistant"],
    sync: true,
    handler: ({ tool, reason }) => {
      throw new ToolError(refuse(REFUSAL_CODE[reason], t(REFUSAL_TEXT[reason]), { tool }, true));
    },
  };
}
