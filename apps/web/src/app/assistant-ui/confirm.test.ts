// WEB-12 assistant-ui tests (specs/19 "## WEB-12" purpose "what needs confirmation", behaviour 5):
// an assistant call that would erase what the user entered asks the user first, even though every
// tool on the allow-list is annotated non-destructive; a declined call reaches the loop as the
// refusal tool with the registry's `declined` code; a call that erases nothing asks nothing.
import { type CommandRegistry, type ConfirmRequest, isRefusal, type JsonValue, ToolError, type ToolEnv } from "@chlorofil-os/core";
import type { AssistantEvent } from "@chlorofil-os/core/assistant/provider.js";
import { describe, expect, it, vi } from "vitest";
import { t } from "../strings";
import { defaultQuoteData } from "../types/quoting/quote";
import { dryRun, erasedPaths, namedPaths } from "./confirm";
import { EVAL_CASES } from "./evals/cases";
import { expectedCalls } from "./evals/score";
import { contextUnder, playTurn, stubModel, turnRequest } from "./evals/stub";
import { guardedProvider } from "./scope";
import { ALLOWED_TOOLS, REFUSED_TOOL, refusedToolDef, toModelName } from "./tools";

const OFFERED = ALLOWED_TOOLS.map((name) => ({
  name: toModelName(name),
  title: name,
  description: name,
  inputSchema: { type: "object" as const, properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
}));

interface Card {
  readonly type: string;
  readonly data: unknown;
}

/** A quote the user filled in: a private car, comprehensive, with its inputs. */
const FILLED = {
  variant: "comprehensive",
  vehicleClass: "private-car",
  inputs: { zone: "A", fuel: "non-ev", cc_band: 2, insured_value: "500000" },
  status: "draft",
};

/** The same quote with an add-on chosen. */
const WITH_ADDON = { ...FILLED, inputs: { ...FILLED.inputs, addons: { zero_dep: {} } } };

/** A registry double: reads the cards of `cards` as the assistant would, answers the dialog with `answer`. */
function registryWith(cards: Readonly<Record<string, Card>>, answer = true) {
  const confirm = vi.fn((_request: ConfirmRequest) => Promise.resolve(answer));
  const registry = {
    register: vi.fn(() => () => undefined),
    confirm,
    readResource: (uri: string) => {
      const id = decodeURIComponent(uri.slice("chlorofil://card/".length));
      const card = cards[id];
      if (card === undefined) throw new Error(`Unknown resource ${uri}`);
      const text = JSON.stringify({ meta: { id, type: card.type, number: "1.1", title: `Card ${id}` }, data: card.data });
      return { contents: [{ uri, mimeType: "application/json", text }] };
    },
  } as unknown as CommandRegistry;
  return { registry, confirm };
}

const call = (id: string, tool: string, args: JsonValue): AssistantEvent => ({ type: "tool-call", id, name: toModelName(tool), args });

/** The events one guarded turn hands the loop when the model proposes `calls`. */
async function turnOf(registry: CommandRegistry, calls: readonly AssistantEvent[]): Promise<AssistantEvent[]> {
  const provider = guardedProvider(() => stubModel([[...calls, { type: "end", reason: "tool-calls" }]]), () => "ws-1", () => registry);
  const events = await playTurn(provider, turnRequest(contextUnder("book"), OFFERED));
  return events.filter((event) => event.type === "tool-call");
}

const declined = (id: string, tool: string): AssistantEvent => ({
  type: "tool-call",
  id,
  name: toModelName(REFUSED_TOOL),
  args: { tool, reason: "declined" },
});

describe("what an assistant call erases", () => {
  it("clearing the add-ons erases the add-ons", () => {
    const run = dryRun("card.quote.clearAddons", { cardId: "q1" }, { type: "quote", number: "", title: "", data: WITH_ADDON });
    expect(run?.erased).toEqual(["inputs.addons.zero_dep"]);
  });

  it("clearing the add-ons of a quote with none erases nothing", () => {
    const run = dryRun("card.quote.clearAddons", { cardId: "q1" }, { type: "quote", number: "", title: "", data: FILLED });
    expect(run?.erased).toEqual([]);
  });

  it("another class erases every input", () => {
    const run = dryRun(
      "card.quote.setInput",
      { cardId: "q1", field: "vehicle_class", value: "two-wheeler" },
      { type: "quote", number: "", title: "", data: FILLED },
    );
    expect(run?.erased).toEqual(expect.arrayContaining(["inputs.zone", "inputs.fuel", "inputs.cc_band", "inputs.insured_value"]));
  });

  it("setting or overwriting the field a call names erases nothing", () => {
    for (const value of ["B", null]) {
      const run = dryRun("card.quote.setInput", { cardId: "q1", field: "inputs.zone", value }, { type: "quote", number: "", title: "", data: FILLED });
      expect(run?.erased).toEqual([]);
    }
  });

  it("another vehicle class erases fuel, band, zone and subclass, but not a member the call names", () => {
    const vehicle = { vehicleClass: "private-car", fuel: "non-ev", band: 2, zone: "A", regNo: "KA01AB1234" };
    const card = { type: "vehicle", number: "", title: "", data: vehicle };
    expect(dryRun("card.vehicle.setVehicle", { cardId: "v1", vehicleClass: "two-wheeler" }, card)?.erased).toEqual(["fuel", "band", "zone"]);
    expect(dryRun("card.vehicle.setVehicle", { cardId: "v1", vehicleClass: "two-wheeler", fuel: "non-ev" }, card)?.erased).toEqual([
      "band",
      "zone",
    ]);
    expect(dryRun("card.vehicle.setVehicle", { cardId: "v1", zone: "B" }, card)?.erased).toEqual([]);
  });

  it("filling an empty object is not counted as erased", () => {
    expect(erasedPaths({ inputs: {} }, { inputs: { zone: "A" } }, [])).toEqual([]);
    expect(erasedPaths({ inputs: { addons: { rti: {} } } }, { inputs: {} }, [])).toEqual(["inputs.addons.rti"]);
  });

  it("a figure dropped by an edit is not counted as erased", () => {
    expect(erasedPaths({ status: "calculated", preview: { totals: {} }, inputs: { zone: "A" } }, { status: "draft", inputs: { zone: "B" } }, ["inputs.zone"])).toEqual([]);
  });

  it("names the members a setInput field sets", () => {
    expect(namedPaths("card.quote.setInput", { cardId: "q1", field: "vehicle_class" })).toEqual(["vehicleClass"]);
    expect(namedPaths("card.quote.setInput", { cardId: "q1", field: "inputs.addons.zero_dep.selected" })).toEqual(["inputs.addons.zero_dep"]);
    expect(namedPaths("card.client.setContact", { cardId: "c1", mobile: "" })).toEqual(["mobile"]);
  });

  it("does not judge a calculate, a read or a card of another type", () => {
    const card = { type: "quote", number: "", title: "", data: FILLED };
    expect(dryRun("card.quote.calculate", { cardId: "q1" }, card)).toBeUndefined();
    expect(dryRun("workspace.card.query", { cardId: "q1" }, card)).toBeUndefined();
    expect(dryRun("card.vehicle.setVehicle", { cardId: "q1", zone: "B" }, card)).toBeUndefined();
  });
});

describe("the guarded provider asks before an erasing call", () => {
  it("clearing the add-ons asks the user, naming the card; declined, it runs as the refusal tool", async () => {
    const { registry, confirm } = registryWith({ q1: { type: "quote", data: WITH_ADDON } }, false);
    const events = await turnOf(registry, [call("c1", "card.quote.clearAddons", { cardId: "q1" })]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      tool: "card.quote.clearAddons",
      caller: "assistant",
      card: { id: "q1", number: "1.1", title: "Card q1" },
    });
    expect(confirm.mock.calls[0]?.[0].title).toContain("inputs.addons.zero_dep");
    expect(events).toEqual([declined("c1", "card.quote.clearAddons")]);
  });

  it("confirmed, the call reaches the loop as proposed", async () => {
    const { registry, confirm } = registryWith({ q1: { type: "quote", data: WITH_ADDON } }, true);
    const proposed = call("c1", "card.quote.clearAddons", { cardId: "q1" });
    expect(await turnOf(registry, [proposed])).toEqual([proposed]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("another class on a filled-in quote asks; so does another vehicle class", async () => {
    const { registry, confirm } = registryWith(
      { q1: { type: "quote", data: FILLED }, v1: { type: "vehicle", data: { vehicleClass: "private-car", fuel: "non-ev", zone: "A" } } },
      false,
    );
    const events = await turnOf(registry, [
      call("c1", "card.quote.setInput", { cardId: "q1", field: "vehicle_class", value: "two-wheeler" }),
      call("c2", "card.vehicle.setVehicle", { cardId: "v1", vehicleClass: "two-wheeler" }),
    ]);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(events).toEqual([declined("c1", "card.quote.setInput"), declined("c2", "card.vehicle.setVehicle")]);
  });

  it("a call that erases nothing asks nothing", async () => {
    const { registry, confirm } = registryWith({ q1: { type: "quote", data: FILLED } });
    const proposed = [
      call("c1", "card.quote.setInput", { cardId: "q1", field: "inputs.zone", value: "B" }),
      call("c2", "card.quote.clearAddons", { cardId: "q1" }),
      call("c3", "card.quote.calculate", { cardId: "q1" }),
    ];
    expect(await turnOf(registry, proposed)).toEqual(proposed);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("judges a call on the data the earlier calls of the same response leave", async () => {
    const { registry, confirm } = registryWith({ q1: { type: "quote", data: { ...FILLED, inputs: {} } } }, false);
    const events = await turnOf(registry, [
      call("c1", "card.quote.setInput", { cardId: "q1", field: "inputs.addons.zero_dep", value: {} }),
      call("c2", "card.quote.clearAddons", { cardId: "q1" }),
    ]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(events[1]).toEqual(declined("c2", "card.quote.clearAddons"));
  });

  it("filling in a new quote from a golden-vector case asks nothing", async () => {
    for (const evalCase of EVAL_CASES) {
      const { registry, confirm } = registryWith({ q1: { type: "quote", data: defaultQuoteData() } });
      const proposed = expectedCalls(evalCase, "q1").map((c, index) => call(`c${String(index)}`, c.tool, c.args));
      expect(await turnOf(registry, proposed)).toEqual(proposed);
      expect(confirm).not.toHaveBeenCalled();
    }
  });

  it("a card it cannot read is left to the registry, which refuses it", async () => {
    const { registry, confirm } = registryWith({});
    const proposed = call("c1", "card.quote.clearAddons", { cardId: "elsewhere" });
    expect(await turnOf(registry, [proposed])).toEqual([proposed]);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("a declined call", () => {
  it("refuses with the registry's declined code and a worded reason", () => {
    const def = refusedToolDef();
    let thrown: unknown;
    try {
      void def.handler({ tool: "card.quote.clearAddons", reason: "declined" }, {} as ToolEnv);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ToolError);
    const refusal = (thrown as ToolError).refusal;
    expect(isRefusal(refusal)).toBe(true);
    expect(refusal).toMatchObject({ code: "declined", reason: t("assistant.refusal.declined") });
  });
});
