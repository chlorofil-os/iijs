// WEB-12 assistant-ui tests (specs/19 "## WEB-12" Tests): a tool outside the allow-list is
// rejected, and no path lets the assistant call `adopt` or write a figure.
import { isRefusal, type JsonValue, ToolError, type ToolEnv } from "@chlorofil-os/core";
import type { AssistantEvent, ModelTool } from "@chlorofil-os/core/assistant/provider.js";
import { describe, expect, it } from "vitest";
import { t } from "../strings";
import {
  ALLOWED_TOOLS,
  allowedModelTools,
  fromModelName,
  isAllowedTool,
  REFUSED_TOOL,
  refusedToolDef,
  screenCall,
  screenEvent,
  toModelName,
} from "./tools";

const tool = (name: string): ModelTool => ({
  name: toModelName(name),
  title: name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
});

/** What the framework offers an assistant scoped to a book holding quotes, clients and comparisons. */
const OFFERED = [
  ...ALLOWED_TOOLS,
  "card.quote.adopt",
  "card.comparison.calculateAll",
  "card.comparison.setRounding",
  "workspace.card.delete",
  "workspace.card.move",
  "workspace.card.rename",
  "workspace.card.list",
  "workspace.import",
  "workspace.undo",
  "ui.card.dock",
].map(tool);

describe("the allow-list", () => {
  it("is the seven tools of the unit design, without adopt or any save", () => {
    expect([...ALLOWED_TOOLS]).toEqual([
      "card.quote.setInput",
      "card.quote.calculate",
      "card.quote.clearAddons",
      "card.client.setContact",
      "card.vehicle.setVehicle",
      "workspace.card.create",
      "workspace.card.query",
    ]);
    expect(isAllowedTool("card.quote.adopt")).toBe(false);
    expect(ALLOWED_TOOLS.some((name) => /adopt|save|quotation/i.test(name))).toBe(false);
  });

  it("offers the model the allowed tools only, under their model names", () => {
    const offered = allowedModelTools(OFFERED).map((offeredTool) => offeredTool.name);
    expect(offered).toEqual(ALLOWED_TOOLS.map(toModelName));
    expect(offered).not.toContain("card__quote__adopt");
    expect(offered).not.toContain("workspace__card__delete");
  });

  it("keeps each offered tool as the registry described it, annotations included", () => {
    const destructive = { ...tool("workspace.card.create"), annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false } };
    expect(allowedModelTools([destructive])).toEqual([destructive]);
  });

  it("maps registry names to model names and back", () => {
    expect(toModelName("workspace.card.create")).toBe("workspace__card__create");
    expect(fromModelName("card__quote__setInput")).toBe("card.quote.setInput");
    for (const name of ALLOWED_TOOLS) expect(fromModelName(toModelName(name))).toBe(name);
  });
});

describe("the screen of a proposed call", () => {
  it("rejects a tool outside the allow-list", () => {
    expect(screenCall("workspace.card.delete", { cardId: "q1" })).toBe("notAllowed");
    expect(screenCall("workspace.card.move", { cardId: "q1", newParentId: "c1" })).toBe("notAllowed");
    expect(screenCall("card.comparison.calculateAll", { cardId: "x" })).toBe("notAllowed");
    expect(screenCall("no.such.tool", {})).toBe("notAllowed");
  });

  it("rejects adopt whatever its arguments", () => {
    expect(screenCall("card.quote.adopt", { cardId: "q1", quote: {}, verifiedAt: "2026-12-23T10:00:00Z" })).toBe("notAllowed");
  });

  it("lets the allowed calls through", () => {
    expect(screenCall("card.quote.setInput", { cardId: "q1", field: "inputs.zone", value: "A" })).toBe(true);
    expect(screenCall("card.quote.calculate", { cardId: "q1" })).toBe(true);
    expect(screenCall("workspace.card.query", { types: ["quote"] })).toBe(true);
    expect(screenCall("workspace.card.create", { parentId: "b1", type: "quote" })).toBe(true);
    expect(
      screenCall("workspace.card.create", {
        parentId: "b1",
        type: "quote",
        data: { variant: "comprehensive", vehicleClass: "private-car", inputs: { zone: "A" }, status: "draft" },
      }),
    ).toBe(true);
  });

  it("refuses a create that would plant a premium or a saved quote", () => {
    const totals = { final_premium: "18314.78", net_premium: "15521.00", gst_total: "2793.78", disclosure_sections: [] };
    const planted: JsonValue[] = [
      { parentId: "b1", type: "quote", data: { inputs: {}, status: "draft", preview: { lines: [], totals } } },
      { parentId: "b1", type: "quote", data: { inputs: {}, snapshot: { lines: [], totals } } },
      { parentId: "b1", type: "quote", data: { inputs: {}, status: "verified", quoteId: "QT-1", verifiedAt: "2026-12-23T10:00:00Z" } },
      { parentId: "b1", type: "quote", data: { inputs: {}, status: "calculated" } },
      { parentId: "b1", type: "comparison", data: { inputs: {}, insurerIds: ["i1"], columns: [] } },
    ];
    for (const args of planted) expect(screenCall("workspace.card.create", args)).toBe("figures");
  });

  it("turns a refused call into the refusal tool with the same id, and passes everything else", () => {
    const adopt: AssistantEvent = { type: "tool-call", id: "call-1", name: "card__quote__adopt", args: { cardId: "q1" } };
    expect(screenEvent(adopt)).toEqual({
      type: "tool-call",
      id: "call-1",
      name: toModelName(REFUSED_TOOL),
      args: { tool: "card.quote.adopt", reason: "notAllowed" },
    });
    const setInput: AssistantEvent = { type: "tool-call", id: "call-2", name: "card__quote__setInput", args: { cardId: "q1", field: "inputs.zone", value: "A" } };
    expect(screenEvent(setInput)).toBe(setInput);
    const text: AssistantEvent = { type: "text-delta", text: "Setting the zone." };
    expect(screenEvent(text)).toBe(text);
    const end: AssistantEvent = { type: "end", reason: "tool-calls" };
    expect(screenEvent(end)).toBe(end);
  });
});

describe("the refusal tool", () => {
  const def = refusedToolDef();
  const env = {} as ToolEnv;
  const refusalOf = (args: { tool: string; reason: "notAllowed" | "figures" }) => {
    try {
      def.handler(args, env);
    } catch (error) {
      if (error instanceof ToolError) return error.refusal;
      throw error;
    }
    throw new Error("the refusal tool ran without refusing");
  };

  it("is the assistant's only, read-only, and never on the allow-list", () => {
    expect(def.name).toBe(REFUSED_TOOL);
    expect(def.exposedTo).toEqual(["assistant"]);
    expect(def.annotations.readOnlyHint).toBe(true);
    expect(isAllowedTool(REFUSED_TOOL)).toBe(false);
  });

  it("always refuses, worded for the user, naming the tool for the model", () => {
    const refusal = refusalOf({ tool: "card.quote.adopt", reason: "notAllowed" });
    expect(isRefusal(refusal)).toBe(true);
    expect(refusal.code).toBe("notExposed");
    expect(refusal.reason).toBe(t("assistant.refusal.notAllowed"));
    expect(refusal.params).toEqual({ tool: "card.quote.adopt" });
    expect(refusal.byType).toBe(true);
  });

  it("words a figure refusal apart", () => {
    const refusal = refusalOf({ tool: "workspace.card.create", reason: "figures" });
    expect(refusal.code).toBe("refused");
    expect(refusal.reason).toBe(t("assistant.refusal.figures"));
  });
});
