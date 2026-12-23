// WEB-12 assistant-ui (specs/19 "## WEB-12" behaviour 1, 2, 7; doc 13 §9 AI-3, AI-4): the scope an
// assistant turn may run in and the provider that holds every turn to it. The framework's loop
// scopes a turn to the assistant card's parent subtree and builds its context from the cards'
// summaries and `describe()` (WEB-05 keeps each under 2 KB); this provider adds the quoting rules
// on top: a turn runs only under a book, a client or a vehicle, the model is offered the allow-list
// only, and a call it proposes outside the rules reaches the loop as a refusal. Tools still run in
// the client registry, never on the server (WS-06 relays the turn only).
import {
  type CommandRegistry,
  isPlainObject,
  type JsonObject,
} from "@chlorofil-os/core";
import type { AssistantEvent, ModelProvider, TurnRequest } from "@chlorofil-os/core/assistant/provider.js";
import { t } from "../strings";
import { confirmations } from "./confirm";
import { allowedModelTools, fromModelName, refusedCall, refusedToolDef, screenCall, screenEvent } from "./tools";

/**
 * The card types an assistant may be scoped to: its parent is one of them (doc 13 §9 AI-3).
 * (confirm: WEB-05's placement lets an assistant live under a `book` only; `client` and `vehicle`
 * do not accept one yet, so today the scope is the book.)
 */
export const SCOPE_TYPES = ["book", "client", "vehicle"] as const;

/** The type of the turn's scope root: the context's `card` (framework spec 08-assistant §3). */
export function scopeTypeOf(context: JsonObject): string | undefined {
  const card = context["card"];
  if (!isPlainObject(card)) return undefined;
  const type = card["type"];
  return typeof type === "string" ? type : undefined;
}

/** Whether a turn with this context runs in a scope the assistant may work in. */
export function inQuotingScope(context: JsonObject): boolean {
  const type = scopeTypeOf(context);
  return type !== undefined && (SCOPE_TYPES as readonly string[]).includes(type);
}

const withRefusalTool = new WeakSet<CommandRegistry>();

/** Registers `REFUSED_TOOL` in `registry` once, so a refused call has a tool to run as. */
function ensureRefusedTool(registry: CommandRegistry | undefined): void {
  if (registry === undefined || withRefusalTool.has(registry)) return;
  registry.register(refusedToolDef());
  withRefusalTool.add(registry);
}

/**
 * `inner` (the provider of the workspace a turn runs in, by its id) held to the assistant's rules:
 * - outside a book, client or vehicle the turn ends at once with a worded error, before the model
 *   is asked and with no card changed;
 * - the model is offered the allow-list only;
 * - each proposed call passes `screenEvent`, so a call off the allow-list (or one that would write
 *   a figure) runs as the refusal tool and its refusal is reported back to the model;
 * - a call that passes and would erase what the user entered (confirm.ts) asks the user first, in
 *   the shell's dialog; declined, it runs as the refusal tool with the reason `declined`.
 * `registry` is the mounted registry once the shell booted; the refusal tool is registered in it at
 * the first turn. Until then a refused call names a tool the registry does not know, which the loop
 * also reports as a failed call, so it never runs.
 */
export function guardedProvider(
  inner: (workspaceId: string) => ModelProvider,
  workspaceId: () => string,
  registry: () => CommandRegistry | undefined,
): ModelProvider {
  const probe = inner(workspaceId());
  return {
    id: probe.id,
    label: probe.label,
    async *turn(request: TurnRequest): AsyncIterable<AssistantEvent> {
      if (!inQuotingScope(request.context)) {
        yield { type: "end", reason: "error", message: t("assistant.refusal.scope") };
        return;
      }
      const mounted = registry();
      ensureRefusedTool(mounted);
      const confirming = mounted === undefined ? undefined : confirmations(mounted);
      const events = inner(workspaceId()).turn({ ...request, tools: allowedModelTools(request.tools) });
      for await (const event of events) {
        if (event.type !== "tool-call" || confirming === undefined || screenCall(fromModelName(event.name), event.args) !== true) {
          yield screenEvent(event);
          continue;
        }
        const tool = fromModelName(event.name);
        yield (await confirming.allows(tool, event.args)) ? event : refusedCall(event.id, tool, "declined");
      }
    },
  };
}
