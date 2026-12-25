// WEB-12 assistant-ui tests (specs/19 "## WEB-12" behaviour 1, 2, 7; Errors): a turn runs only in
// a book, client or vehicle scope, the model is offered the allow-list only, a refused call reaches
// the loop as the refusal tool, and a refused turn asks no model and changes no card.
import type { CommandRegistry } from "@chlorofil-os/core";
import type { AssistantEvent, AssistantMessage, ModelProvider, ModelTool } from "@chlorofil-os/core/assistant/provider.js";
import { describe, expect, it, vi } from "vitest";
import { t } from "../strings";
import { contextUnder, playTurn, stubModel, turnRequest } from "./evals/stub";
import { guardedProvider, inQuotingScope, SCOPE_TYPES, scopeTypeOf } from "./scope";
import { ALLOWED_TOOLS, REFUSED_TOOL, toModelName } from "./tools";

const tool = (name: string): ModelTool => ({
  name: toModelName(name),
  title: name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
});

const OFFERED = [...ALLOWED_TOOLS, "card.quote.adopt", "workspace.card.delete", "workspace.card.move"].map(tool);

/** A registry double that records what is registered in it. */
function fakeRegistry() {
  const register = vi.fn((_def: unknown) => () => undefined);
  return { registry: { register } as unknown as CommandRegistry, register };
}

describe("the assistant's scope", () => {
  it("is a book, a client or a vehicle", () => {
    expect([...SCOPE_TYPES]).toEqual(["book", "client", "vehicle"]);
    for (const type of SCOPE_TYPES) expect(inQuotingScope(contextUnder(type))).toBe(true);
  });

  it("is no other card", () => {
    for (const type of ["quote", "comparison", "board", "desk", "tariff-root", "note"]) {
      expect(inQuotingScope(contextUnder(type))).toBe(false);
    }
    expect(inQuotingScope({})).toBe(false);
    expect(inQuotingScope({ card: "book" })).toBe(false);
  });

  it("reads the scope root's type from the context", () => {
    expect(scopeTypeOf(contextUnder("client"))).toBe("client");
    expect(scopeTypeOf({ card: { id: "x" } })).toBeUndefined();
  });
});

describe("the guarded provider", () => {
  it("refuses a turn outside the scope before the model is asked", async () => {
    const model = stubModel([[{ type: "tool-call", id: "c1", name: "card__quote__setInput", args: {} }]]);
    const { registry, register } = fakeRegistry();
    const provider = guardedProvider(() => model, () => "ws-1", () => registry);
    const events = await playTurn(provider, turnRequest(contextUnder("board"), OFFERED));
    expect(events).toEqual([{ type: "end", reason: "error", message: t("assistant.refusal.scope") }]);
    expect(model.requests).toHaveLength(0);
    expect(register).not.toHaveBeenCalled();
  });

  it("offers the model the allow-list only, whatever the loop offered", async () => {
    const model = stubModel([[{ type: "end", reason: "stop" }]]);
    const provider = guardedProvider(() => model, () => "ws-1", () => undefined);
    await playTurn(provider, turnRequest(contextUnder("book"), OFFERED));
    expect(model.requests[0]?.tools.map((offered) => offered.name)).toEqual(ALLOWED_TOOLS.map(toModelName));
  });

  it("hands the loop a refused call as the refusal tool, and the allowed ones as proposed", async () => {
    const response: AssistantEvent[] = [
      { type: "text-delta", text: "Saving it for you." },
      { type: "tool-call", id: "c1", name: "card__quote__setInput", args: { cardId: "q1", field: "inputs.zone", value: "A" } },
      { type: "tool-call", id: "c2", name: "card__quote__adopt", args: { cardId: "q1", quote: {}, verifiedAt: "2026-12-23T10:00:00Z" } },
      { type: "tool-call", id: "c3", name: "workspace__card__delete", args: { cardId: "q1" } },
      { type: "end", reason: "tool-calls" },
    ];
    const model = stubModel([response]);
    const provider = guardedProvider(() => model, () => "ws-1", () => undefined);
    const events = await playTurn(provider, turnRequest(contextUnder("vehicle"), OFFERED));
    expect(events[0]).toEqual(response[0]);
    expect(events[1]).toEqual(response[1]);
    expect(events[2]).toEqual({ type: "tool-call", id: "c2", name: toModelName(REFUSED_TOOL), args: { tool: "card.quote.adopt", reason: "notAllowed" } });
    expect(events[3]).toEqual({ type: "tool-call", id: "c3", name: toModelName(REFUSED_TOOL), args: { tool: "workspace.card.delete", reason: "notAllowed" } });
    expect(events[4]).toEqual(response[4]);
    const proposed = events.flatMap((event) => (event.type === "tool-call" ? [event.name] : []));
    expect(proposed).not.toContain("card__quote__adopt");
  });

  it("registers the refusal tool in the mounted registry once", async () => {
    const model = stubModel([[{ type: "end", reason: "stop" }]]);
    const { registry, register } = fakeRegistry();
    const provider = guardedProvider(() => model, () => "ws-1", () => registry);
    await playTurn(provider, turnRequest(contextUnder("book"), OFFERED));
    await playTurn(provider, turnRequest(contextUnder("client"), OFFERED));
    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0]?.[0]).toMatchObject({ name: REFUSED_TOOL, exposedTo: ["assistant"] });
  });

  it("asks the provider of the workspace open at the turn", async () => {
    const byWorkspace = new Map<string, ReturnType<typeof stubModel>>();
    const inner = (ws: string): ModelProvider => {
      const model = byWorkspace.get(ws) ?? stubModel([[{ type: "end", reason: "stop" }]]);
      byWorkspace.set(ws, model);
      return model;
    };
    let open = "ws-1";
    const provider = guardedProvider(inner, () => open, () => undefined);
    await playTurn(provider, turnRequest(contextUnder("book"), OFFERED));
    open = "ws-2";
    await playTurn(provider, turnRequest(contextUnder("book"), OFFERED));
    expect(byWorkspace.get("ws-1")?.requests).toHaveLength(1);
    expect(byWorkspace.get("ws-2")?.requests).toHaveLength(1);
  });

  it("hands a user message of parts (0.5.0: text and card mentions) and the card titles to the model unchanged", async () => {
    const model = stubModel([[{ type: "end", reason: "stop" }]]);
    const provider = guardedProvider(() => model, () => "ws-1", () => undefined);
    const messages: AssistantMessage[] = [{ role: "user", content: [{ type: "text", text: "Quote for" }, { type: "card", cardId: "client-1" }] }];
    const cardTitles = new Map([["client-1", "Client A"]]);
    await playTurn(provider, { ...turnRequest(contextUnder("book"), OFFERED), messages, cardTitles });
    expect(model.requests[0]?.messages).toEqual(messages);
    expect(model.requests[0]?.cardTitles).toBe(cardTitles);
  });
});
