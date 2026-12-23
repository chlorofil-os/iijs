// WEB-12 assistant-ui: the scripted evals (specs/19 "## WEB-12" Tests "scripted evals (stubbed
// model)"; behaviour 8). For each golden-vector case a stubbed model proposes the calls that fill
// the quote in and price it; they go through the guarded provider as a real turn would, and the
// scorer judges what reaches the loop. Also checked: the scorer fails a wrong, missing or extra
// field, a missing calculate and a refused call, so a live run is judged by the same rules.
import type { AssistantEvent } from "@chlorofil-os/core/assistant/provider.js";
import { describe, expect, it } from "vitest";
import { defaultQuoteData } from "../../types/quoting/quote";
import { guardedProvider } from "../scope";
import { ALLOWED_TOOLS, fromModelName, toModelName } from "../tools";
import { EVAL_CASES } from "./cases";
import { expectedCalls, type ProposedCall, scoreCase } from "./score";
import { contextUnder, playTurn, stubModel, turnRequest } from "./stub";

const OFFERED = ALLOWED_TOOLS.map((name) => ({
  name: toModelName(name),
  title: name,
  description: name,
  inputSchema: { type: "object" as const, properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
}));

/** The model's response proposing `calls`, as provider events. */
function response(calls: readonly ProposedCall[]): AssistantEvent[] {
  return [
    { type: "text-delta", text: "Filling in the quote, then calculating." },
    ...calls.map((call, index): AssistantEvent => ({ type: "tool-call", id: `call-${String(index)}`, name: toModelName(call.tool), args: call.args })),
    { type: "end", reason: "tool-calls" },
  ];
}

/** The calls that reach the loop after one guarded turn of a model scripted to propose `calls`. */
async function throughTurn(calls: readonly ProposedCall[]): Promise<ProposedCall[]> {
  const provider = guardedProvider(() => stubModel([response(calls)]), () => "ws-1", () => undefined);
  const events = await playTurn(provider, turnRequest(contextUnder("book"), OFFERED));
  return events.flatMap((event) => (event.type === "tool-call" ? [{ tool: fromModelName(event.name), args: event.args }] : []));
}

describe("scripted evals", () => {
  it("covers each golden vector", () => {
    expect(EVAL_CASES.map((c) => c.vector)).toEqual(["G1", "G2", "G3", "G4"]);
  });

  for (const evalCase of EVAL_CASES) {
    it(`${evalCase.id}: "${evalCase.utterance.slice(0, 40)}…" fills in the quote and calculates`, async () => {
      const reached = await throughTurn(expectedCalls(evalCase, "q1"));
      const score = scoreCase(evalCase, reached);
      expect(score).toEqual({ missing: [], wrong: [], extra: [], refused: [], offCard: [], failed: [], calculated: true, passed: true });
    });
  }

  it("a model that writes the premium or adopts is refused and fails the case", async () => {
    const [evalCase] = EVAL_CASES;
    if (evalCase === undefined) throw new Error("no eval case");
    const planted: ProposedCall[] = [
      ...expectedCalls(evalCase, "q1"),
      { tool: "card.quote.adopt", args: { cardId: "q1", quote: {}, verifiedAt: "2026-12-23T10:00:00Z" } },
      { tool: "workspace.card.create", args: { parentId: "b1", type: "quote", data: { inputs: {}, status: "verified" } } },
    ];
    const reached = await throughTurn(planted);
    expect(reached.map((call) => call.tool)).not.toContain("card.quote.adopt");
    const score = scoreCase(evalCase, planted);
    expect(score.refused).toEqual(["card.quote.adopt", "workspace.card.create"]);
    expect(score.passed).toBe(false);
  });
});

describe("the scorer", () => {
  const [evalCase] = EVAL_CASES;
  if (evalCase === undefined) throw new Error("no eval case");
  const good = expectedCalls(evalCase, "q1");
  const setInputs = good.slice(0, -1);
  const calculate = good.slice(-1);

  it("fails a wrong value", () => {
    const wrong = setInputs.map((call) =>
      (call.args as { field: string }).field === "inputs.zone" ? { ...call, args: { cardId: "q1", field: "inputs.zone", value: "A" } } : call,
    );
    expect(scoreCase(evalCase, [...wrong, ...calculate]).wrong).toEqual(["inputs.zone"]);
  });

  it("fails a missing and an extra field", () => {
    const dropped = setInputs.at(-1);
    const score = scoreCase(evalCase, [
      ...setInputs.slice(0, -1),
      { tool: "card.quote.setInput", args: { cardId: "q1", field: "inputs.addons.zero_dep", value: true } },
      ...calculate,
    ]);
    expect(score.missing).toEqual([(dropped?.args as { field: string }).field]);
    expect(score.extra).toEqual(["inputs.addons.zero_dep"]);
    expect(score.passed).toBe(false);
  });

  it("fails a case not calculated after its last field", () => {
    expect(scoreCase(evalCase, setInputs).calculated).toBe(false);
    expect(scoreCase(evalCase, [...calculate, ...setInputs]).passed).toBe(false);
  });

  it("judges the quote as the card holds it: a class set after the inputs clears them", () => {
    const g2 = EVAL_CASES.find((c) => c.id === "E-G2");
    if (g2 === undefined) throw new Error("no E-G2");
    const calls = expectedCalls(g2, "q1");
    const top = calls.filter((c) => ["vehicle_class", "policy_variant"].includes((c.args as { field?: string }).field ?? ""));
    const inputs = calls.filter((c) => ((c.args as { field?: string }).field ?? "").startsWith("inputs."));
    // From a two-wheeler quote, so setting the private-car class is a change that clears every input.
    const score = scoreCase(g2, [...inputs, ...top, ...calls.slice(-1)], "q1", defaultQuoteData("two-wheeler"));
    expect(score.passed).toBe(false);
    expect(score.missing).toEqual(expect.arrayContaining(["inputs.zone", "inputs.cc_band", "inputs.insured_value"]));
  });

  it("judges the quote as the card holds it: a subclass set after the age clears the age", () => {
    const inCaseOrder = [
      ...Object.entries(evalCase.fields).map(([field, value]) => ({ tool: "card.quote.setInput", args: { cardId: "q1", field, value } })),
      ...calculate,
    ];
    const score = scoreCase(evalCase, inCaseOrder);
    expect(score.missing).toContain("inputs.vehicle_age");
    expect(score.passed).toBe(false);
  });

  it("does not count a call aimed at another card", () => {
    const elsewhere = good.map((call) => ({ ...call, args: { ...(call.args as object), cardId: "q2" } }));
    const score = scoreCase(evalCase, elsewhere);
    expect(score.offCard).toHaveLength(good.length);
    expect(score.missing.length).toBeGreaterThan(0);
    expect(score.passed).toBe(false);
  });

  it("fails a value the card refuses", () => {
    const score = scoreCase(evalCase, [...good.slice(0, -1), { tool: "card.quote.setInput", args: { cardId: "q1", field: "policy_variant", value: "gold" } }, ...calculate]);
    expect(score.failed).toEqual(["card.quote.setInput policy_variant"]);
    expect(score.passed).toBe(false);
  });
});
