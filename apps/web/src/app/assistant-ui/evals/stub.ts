// WEB-12 assistant-ui evals: a scripted stand-in for the model (specs/19 "## WEB-12" Tests:
// "scripted evals (stubbed model)"). Each turn plays the next scripted response and records the
// request it was given, so a test sees what the model would have been offered.
import type { JsonObject } from "@chlorofil-os/core";
import type { AssistantEvent, ModelProvider, TurnRequest } from "@chlorofil-os/core/assistant/provider.js";

export interface StubModel extends ModelProvider {
  /** The requests the model was asked, in order. */
  readonly requests: TurnRequest[];
}

/** A provider that answers turn n with `responses[n]` (the last one again once they run out). */
export function stubModel(responses: readonly (readonly AssistantEvent[])[]): StubModel {
  const requests: TurnRequest[] = [];
  return {
    id: "stub",
    label: "Scripted model",
    requests,
    async *turn(request: TurnRequest): AsyncIterable<AssistantEvent> {
      const response = responses[Math.min(requests.length, responses.length - 1)] ?? [];
      requests.push(request);
      for (const event of response) yield event;
    },
  };
}

/** The context the loop builds for an assistant under a card of `type` (framework spec 08-assistant §3), cut to what the rules read. */
export function contextUnder(type: string, id = "scope-1"): JsonObject {
  return {
    assistant: { id: "assistant-1" },
    card: { id, type, number: "", childCount: 0, card: { untrusted: true, source: `card:${id}`, content: { title: "Book" } } },
    children: [],
  };
}

/** A turn request in `context` offering `tools`. */
export function turnRequest(context: JsonObject, tools: TurnRequest["tools"]): TurnRequest {
  return { system: "", messages: [{ role: "user", content: "Quote please" }], tools, context, signal: new AbortController().signal };
}

/** Every event of one turn of `provider`. */
export async function playTurn(provider: ModelProvider, request: TurnRequest): Promise<AssistantEvent[]> {
  const events: AssistantEvent[] = [];
  for await (const event of provider.turn(request)) events.push(event);
  return events;
}
