// WEB-12 assistant-ui: the live evals (specs/19 "## WEB-12" Tests "live evals (P4 exit)"). Each
// golden-vector case is sent as one user turn to a running WS-06 turn endpoint through the guarded
// provider, the tools' answers are played back, and the scorer of the scripted evals judges the
// calls the model proposed. Skipped unless CALC_ASSISTANT_EVAL_BASE names the contract surface.
// (confirm: the specs do not say how a live eval reaches WS-06; it takes the base URL, a workspace
// id (CALC_ASSISTANT_EVAL_WORKSPACE) and a bearer token (CALC_ASSISTANT_EVAL_TOKEN) from the
// environment. The two tools are declared here as the registry would offer them for one quote
// card, so a change to WEB-05's actions is not followed automatically.)
import type { AssistantMessage, ModelTool } from "@chlorofil-os/core/assistant/provider.js";
import { createHttpProvider } from "@chlorofil-os/core/browser/providers/http.js";
import { describe, expect, it } from "vitest";
import { guardedProvider } from "../scope";
import { fromModelName, toModelName } from "../tools";
import { EVAL_CASES } from "./cases";
import { type ProposedCall, scoreCase } from "./score";

const env = (globalThis as { process?: { env?: Readonly<Record<string, string | undefined>> } }).process?.env ?? {};
const BASE = env["CALC_ASSISTANT_EVAL_BASE"];
const WORKSPACE = env["CALC_ASSISTANT_EVAL_WORKSPACE"] ?? "";
const TOKEN = env["CALC_ASSISTANT_EVAL_TOKEN"];

/** Model responses one case may take before it is judged. */
const MAX_ROUNDS = 6;

const MUTATING = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };

const TOOLS: readonly ModelTool[] = [
  {
    name: toModelName("card.quote.setInput"),
    title: "Set a quote input",
    description:
      "Sets one input of the quote by its field path: vehicle_class, policy_variant, or inputs.<name> " +
      "(inputs.zone, inputs.fuel, inputs.vehicle_age, inputs.insured_value, inputs.ncb_pct …). Amounts are decimal strings.",
    inputSchema: {
      type: "object",
      properties: { cardId: { type: "string" }, field: { type: "string", minLength: 1 }, value: {} },
      required: ["cardId", "field"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: toModelName("card.quote.calculate"),
    title: "Calculate the premium",
    description: "Prices the quote on the device with the tariff in force today (a preview).",
    inputSchema: { type: "object", properties: { cardId: { type: "string" } }, required: ["cardId"], additionalProperties: false },
    annotations: MUTATING,
  },
];

/** A book holding one draft quote, `q1`, as the loop's context gives it (framework spec 08-assistant §3). */
const CONTEXT = {
  assistant: { id: "assistant-1" },
  card: { id: "book-1", type: "book", number: "", childCount: 1, card: { untrusted: true, source: "card:book-1", content: { title: "Book" } } },
  children: [
    { id: "q1", type: "quote", number: "", childCount: 0, card: { untrusted: true, source: "card:q1", content: { title: "Quote 1", summary: { status: "draft" } } } },
  ],
};

/** The calls the model proposes for `utterance` over up to `MAX_ROUNDS` responses, each answered as done. */
async function liveCalls(utterance: string): Promise<ProposedCall[]> {
  const http = createHttpProvider({ baseUrl: BASE ?? "", workspaceId: WORKSPACE, getToken: () => Promise.resolve(TOKEN ?? null) });
  const provider = guardedProvider(() => http, () => WORKSPACE, () => undefined);
  const messages: AssistantMessage[] = [{ role: "user", content: utterance }];
  const proposed: ProposedCall[] = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const calls: { id: string; name: string; args: ProposedCall["args"] }[] = [];
    let text = "";
    let reason = "stop";
    for await (const event of provider.turn({ system: "", messages: [...messages], tools: TOOLS, context: CONTEXT, signal: new AbortController().signal })) {
      if (event.type === "text-delta") text += event.text;
      else if (event.type === "tool-call") calls.push({ id: event.id, name: event.name, args: event.args });
      else reason = event.reason;
    }
    messages.push({ role: "assistant", content: text, ...(calls.length > 0 ? { toolCalls: calls } : {}) });
    for (const call of calls) {
      const tool = fromModelName(call.name);
      proposed.push({ tool, args: call.args });
      const content = tool === "card.quote.calculate" ? { ok: true, preview: true } : { changed: true };
      messages.push({ role: "tool", toolCallId: call.id, content: JSON.stringify({ untrusted: true, source: `tool:${tool}`, content }) });
    }
    if (reason !== "tool-calls" || calls.length === 0) break;
  }
  return proposed;
}

describe.skipIf(BASE === undefined)("live evals", () => {
  for (const evalCase of EVAL_CASES) {
    it(`${evalCase.id} (${evalCase.vector})`, async () => {
      const score = scoreCase(evalCase, await liveCalls(evalCase.utterance));
      expect(score).toMatchObject({ missing: [], wrong: [], extra: [], refused: [], offCard: [], failed: [], calculated: true });
    }, 120_000);
  }
});
