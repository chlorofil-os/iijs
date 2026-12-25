// AP-19 llm (specs/16 "## AP-19", LLD tests): fake transport; redaction; schema-invalid output
// rejected; caps enforced; flag off blocks the POL-04 path. The transport is the SDK's own client
// over a fake fetch that answers with Messages API server-sent events, so nothing leaves the
// process. Every value below is a made-up fixture.
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Secret } from "../config/index.js";
import type { Config, LlmConfig } from "../config/index.js";
import type { Fields, Logger } from "../observability/index.js";
import { CAPS, LlmLimitExceeded, LlmUnavailable, TIER_LIMITS, createLlm } from "./index.js";
import type { DocumentInput, DocumentPart, LlmOptions, LlmRequest } from "./index.js";
import { Limiter } from "./tiers.js";
import { unmaskableBlock } from "./redact.js";

const MOBILE = "9876543210";
const EMAIL = "asha.verma@example.in";
const PAN = "ABCPE1234F";
const API_KEY = "fixture-llm-key-3141";
const START = Date.parse("2026-12-23T10:00:00.000Z");

// ---------------------------------------------------------------------------------------------
// Fake transport
// ---------------------------------------------------------------------------------------------

interface Reply {
  text?: string;
  toolUse?: { id: string; name: string; input: Record<string, unknown> };
  stopReason?: Anthropic.StopReason;
  inputTokens?: number;
  outputTokens?: number;
}

/** `stall`: 200 headers and the first event, then the body never sends another byte. */
type Answer = Reply | { status: number; errorType: string } | { connectionFails: true } | { stall: true };

interface Sent {
  url: string;
  apiKey: string | null;
  body: Record<string, unknown>;
}

function sse(model: string, reply: Reply): string {
  const text = reply.text ?? "";
  const half = Math.ceil(text.length / 2);
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_fixture_01",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: reply.inputTokens ?? 11, output_tokens: 0 },
        },
      },
    ],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ];
  for (const chunk of [text.slice(0, half), text.slice(half)]) {
    if (chunk !== "") events.push(["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk } }]);
  }
  events.push(["content_block_stop", { type: "content_block_stop", index: 0 }]);
  if (reply.toolUse !== undefined) {
    const { id, name, input } = reply.toolUse;
    events.push(
      ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name, input: {} } }],
      ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }],
      ["content_block_stop", { type: "content_block_stop", index: 1 }],
    );
  }
  events.push(
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: reply.stopReason ?? (reply.toolUse === undefined ? "end_turn" : "tool_use"), stop_sequence: null },
        usage: { output_tokens: reply.outputTokens ?? 7 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  );
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

/** The key as sent: `x-api-key`, or `Authorization: Bearer` as SDK 1.x sends it. */
function keyOf(headers: Headers): string | null {
  return headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
}

function fakeTransport(answers: Answer[] | (() => Answer)) {
  const sent: Sent[] = [];
  const next = (): Answer => {
    if (typeof answers === "function") return answers();
    const answer = answers.shift();
    if (answer === undefined) throw new Error("the fake transport has no answer left");
    return answer;
  };
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ url: String(input instanceof Request ? input.url : input), apiKey: keyOf(new Headers(init?.headers)), body });
    const answer = next();
    if ("connectionFails" in answer) throw new TypeError("fetch failed");
    if ("stall" in answer) {
      const first = sse(String(body.model), { text: "" }).split("\n\n")[0] ?? "";
      const stalled = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`${first}\n\n`));
          // Like a real fetch body, it errors only when the request is aborted.
          init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
        },
      });
      return new Response(stalled, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if ("status" in answer) {
      return new Response(JSON.stringify({ type: "error", error: { type: answer.errorType, message: "fixture upstream error" } }), {
        status: answer.status,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(sse(String(body.model), answer), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const client = new Anthropic({ apiKey: API_KEY, maxRetries: 0, fetch });
  return { client, sent };
}

// ---------------------------------------------------------------------------------------------
// Config, logger, clock
// ---------------------------------------------------------------------------------------------

function config(driver: "claude" | "off" = "claude"): Config {
  const llm: LlmConfig =
    driver === "off" ? { driver: "off" } : { driver: "claude", apiKey: new Secret(API_KEY), models: { fast: "fixture-fast-model", capable: "fixture-capable-model" } };
  // Only `llm` is read by this unit.
  return { llm } as unknown as Config;
}

interface Line {
  level: "info" | "warn" | "error";
  msg: string;
  fields: Fields;
}

function captureLog(): { log: Logger; lines: Line[] } {
  const lines: Line[] = [];
  const make = (bound: Fields): Logger => ({
    info: (msg, fields) => lines.push({ level: "info", msg, fields: { ...bound, ...fields } }),
    warn: (msg, fields) => lines.push({ level: "warn", msg, fields: { ...bound, ...fields } }),
    error: (msg, fields) => lines.push({ level: "error", msg, fields: { ...bound, ...fields } }),
    child: (fields) => make({ ...bound, ...fields }),
  });
  return { log: make({}), lines };
}

function setup(answers: Answer[] | (() => Answer), options: Omit<LlmOptions, "client" | "log" | "now"> = {}, driver: "claude" | "off" = "claude") {
  const transport = fakeTransport(answers);
  const { log, lines } = captureLog();
  const clock = { now: START };
  const llm = createLlm(config(driver), { ...options, client: transport.client, log, now: () => clock.now });
  return { llm, sent: transport.sent, lines, clock };
}

/** A timer the test fires by hand, standing in for the call deadline. */
function manualTimer() {
  const timers: Array<{ callback: () => void; ms: number; cancelled: boolean }> = [];
  const setTimer = (callback: () => void, ms: number): (() => void) => {
    const timer = { callback, ms, cancelled: false };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  const fire = (): void => {
    for (const timer of timers) if (!timer.cancelled) timer.callback();
  };
  return { timers, setTimer, fire };
}

function request(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    tier: "fast",
    system: "You answer questions about motor insurance quotes.",
    messages: [{ role: "user", content: "Which add-ons suit a five year old car?" }],
    maxOutputTokens: 512,
    purpose: "assistant.turn",
    userId: "0193a1b2-c3d4-7e5f-8a6b-0123456789ab",
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

// ---------------------------------------------------------------------------------------------
// Fake transport: model per tier, complete, stream, tools, errors
// ---------------------------------------------------------------------------------------------

describe("complete over the fake transport", () => {
  it("sends the model the config maps the tier to, with the backend's key, and returns text, stop reason and usage", async () => {
    const { llm, sent } = setup([{ text: "Zero depreciation and engine protect.", inputTokens: 40, outputTokens: 9 }]);
    const result = await llm.complete(request({ tier: "capable" }));

    expect(llm.enabled).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toMatch(/\/v1\/messages$/);
    expect(sent[0]?.apiKey).toBe(API_KEY);
    expect(sent[0]?.body).toMatchObject({
      model: "fixture-capable-model",
      max_tokens: 512,
      stream: true,
      system: "You answer questions about motor insurance quotes.",
      messages: [{ role: "user", content: "Which add-ons suit a five year old car?" }],
    });
    expect(sent[0]?.body).not.toHaveProperty("tools");
    expect(result).toMatchObject({
      model: "fixture-capable-model",
      text: "Zero depreciation and engine protect.",
      stopReason: "end_turn",
      usage: { inputTokens: 40, outputTokens: 9, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
    });
  });

  it("uses the fast model for the fast tier", async () => {
    const { llm, sent } = setup([{ text: "Yes." }]);
    await llm.complete(request({ tier: "fast" }));
    expect(sent[0]?.body.model).toBe("fixture-fast-model");
  });

  it("passes tool definitions and hands a tool_use block back to the caller without running it", async () => {
    const tool: Anthropic.Tool = {
      name: "open_quote_card",
      description: "Opens a quote card on the client.",
      input_schema: { type: "object", properties: { cardId: { type: "string" } }, required: ["cardId"] },
    };
    const { llm, sent } = setup([{ text: "Opening it.", toolUse: { id: "toolu_fixture_01", name: "open_quote_card", input: { cardId: "card-7" } } }]);
    const result = await llm.complete(request({ tools: [tool] }));

    expect(sent).toHaveLength(1);
    expect(sent[0]?.body.tools).toEqual([tool]);
    expect(result.stopReason).toBe("tool_use");
    const block = result.content.find((item) => item.type === "tool_use");
    expect(block).toMatchObject({ type: "tool_use", id: "toolu_fixture_01", name: "open_quote_card", input: { cardId: "card-7" } });
    // One request, no follow-up turn: nothing ran the tool on the server.
    expect(sent).toHaveLength(1);
  });

  it("logs tier, model, token counts, latency and outcome of a call", async () => {
    const { llm, lines, clock } = setup([{ text: "Done.", inputTokens: 21, outputTokens: 3 }]);
    const pending = llm.complete(request({ tier: "capable" }));
    clock.now += 250;
    await pending;

    const call = lines.find((line) => line.msg === "llm call");
    expect(call?.level).toBe("info");
    expect(call?.fields).toMatchObject({
      unit: "llm",
      purpose: "assistant.turn",
      tier: "capable",
      model: "fixture-capable-model",
      outcome: "ok",
      stop_reason: "end_turn",
      input_tokens: 21,
      output_tokens: 3,
      latency_ms: 250,
    });
  });
});

describe("stream over the fake transport", () => {
  it("yields the text deltas as they arrive and resolves final() to the whole result", async () => {
    const { llm, sent } = setup([{ text: "Third party cover is mandatory.", outputTokens: 6 }]);
    const stream = llm.stream(request());
    const deltas: string[] = [];
    for await (const delta of stream) deltas.push(delta);

    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe("Third party cover is mandatory.");
    const result = await stream.final();
    expect(result.text).toBe("Third party cover is mandatory.");
    expect(result.usage.outputTokens).toBe(6);
    expect(sent[0]?.body.stream).toBe(true);
  });

  it("reports an upstream failure while iterating as LlmUnavailable", async () => {
    const { llm } = setup([{ status: 529, errorType: "overloaded_error" }]);
    const stream = llm.stream(request());
    const error = await rejection(
      (async () => {
        for await (const _delta of stream) {
          // nothing arrives
        }
      })(),
    );
    expect(error).toBeInstanceOf(LlmUnavailable);
    expect(await rejection(stream.final())).toBeInstanceOf(LlmUnavailable);
  });
});

describe("LlmUnavailable", () => {
  it("is a 503 problem when the driver is off, and nothing is sent", async () => {
    const { llm, sent } = setup([], {}, "off");
    expect(llm.enabled).toBe(false);
    const error = await rejection(llm.complete(request()));
    expect(error).toBeInstanceOf(LlmUnavailable);
    expect(error).toMatchObject({ status: 503, code: "llm_unavailable", reason: "disabled" });
    expect(thrown(() => llm.stream(request()))).toBeInstanceOf(LlmUnavailable);
    expect(sent).toHaveLength(0);
  });

  it.each([
    [{ status: 529, errorType: "overloaded_error" } as Answer, "upstream_529"],
    [{ status: 500, errorType: "api_error" } as Answer, "upstream_500"],
    [{ status: 429, errorType: "rate_limit_error" } as Answer, "upstream_rate_limited"],
    [{ connectionFails: true } as Answer, "connection"],
  ])("maps an upstream failure to LlmUnavailable and logs the outcome", async (answer, reason) => {
    const { llm, lines } = setup([answer]);
    const error = await rejection(llm.complete(request()));
    expect(error).toBeInstanceOf(LlmUnavailable);
    expect(error).toMatchObject({ status: 503, reason });
    expect(lines.find((line) => line.msg === "llm call")?.fields).toMatchObject({ outcome: reason, tier: "fast", model: "fixture-fast-model" });
  });

  it("does not fall back to another tier or model when the call fails", async () => {
    const { llm, sent } = setup([{ status: 529, errorType: "overloaded_error" }]);
    await rejection(llm.complete(request({ tier: "capable" })));
    expect(sent.map((item) => item.body.model)).toEqual(["fixture-capable-model"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------------------------

describe("redaction", () => {
  const pii = `Call me on ${MOBILE} or write to ${EMAIL}; my PAN is ${PAN}.`;

  it("masks identifiers in every message text before sending", async () => {
    const { llm, sent } = setup([{ text: "Noted." }]);
    await llm.complete(
      request({
        messages: [
          { role: "user", content: pii },
          { role: "assistant", content: [{ type: "text", text: `I have ${EMAIL} on file.` }] },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "toolu_fixture_01", content: `Client mobile ${MOBILE}` },
              { type: "text", text: `Quote for PAN ${PAN}, please.` },
            ],
          },
        ],
      }),
    );

    const body = JSON.stringify(sent[0]?.body);
    for (const value of [MOBILE, EMAIL, PAN]) expect(body).not.toContain(value);
    // The rest of the text is kept, and the block types are unchanged.
    expect(body).toContain("Call me on");
    expect(body).toContain("Quote for PAN");
    const messages = sent[0]?.body.messages as Array<{ content: unknown }>;
    expect((messages[2]?.content as Array<{ type: string }>).map((block) => block.type)).toEqual(["tool_result", "text"]);
  });

  it("sends the identifiers only when the caller states the task needs them", async () => {
    const { llm, sent } = setup([{ text: "Noted." }]);
    await llm.complete(request({ messages: [{ role: "user", content: pii }], redact: false }));
    expect(JSON.stringify(sent[0]?.body)).toContain(MOBILE);
  });

  it("logs prompt and output as masked previews only", async () => {
    const { llm, lines } = setup([{ text: `Sure, I will mail ${EMAIL} and text ${MOBILE}.` }]);
    // Even a call that sends identifiers on purpose never logs them.
    await llm.complete(request({ messages: [{ role: "user", content: pii }], redact: false }));

    const logged = JSON.stringify(lines);
    for (const value of [MOBILE, EMAIL, PAN]) expect(logged).not.toContain(value);
    const call = lines.find((line) => line.msg === "llm call");
    expect(call?.fields.prompt_preview).toEqual(expect.stringContaining("Call me on"));
    expect(call?.fields.output_preview).toEqual(expect.stringContaining("Sure, I will mail"));
  });
});

// ---------------------------------------------------------------------------------------------
// extractStructured: schema-checked output, the document gate (AI-1 flag)
// ---------------------------------------------------------------------------------------------

const policySchema = z.object({
  policyNumber: z.string().nullable(),
  insurerName: z.string().nullable(),
  premiumAmount: z.string().nullable(),
});

function document(overrides: Partial<DocumentInput> = {}): DocumentInput {
  return {
    purpose: "policy.extract",
    instructions: "Read the policy schedule and extract the booking fields.",
    parts: [
      { kind: "pdf", base64: "JVBERi0xLjQKJWZpeHR1cmUK" },
      { kind: "text", text: `Proposer mobile ${MOBILE}, e-mail ${EMAIL}.` },
    ],
    userId: "0193a1b2-c3d4-7e5f-8a6b-0123456789ab",
    ...overrides,
  };
}

/** The approved, masking gate of POL-04: passes the parts through. */
const approved = async (input: DocumentInput): Promise<DocumentPart[]> => input.parts;

const validOutput = JSON.stringify({
  value: { policyNumber: "POL-FIX-0001", insurerName: "Fixture General Insurance", premiumAmount: "12450.00" },
  confidence: [
    { field: "policyNumber", confidence: 0.98 },
    { field: "premiumAmount", confidence: 0.9 },
  ],
});

describe("extractStructured", () => {
  it("returns the schema-valid value with a confidence per field", async () => {
    const { llm, sent } = setup([{ text: validOutput }], { prepareDocument: approved });
    const result = await llm.extractStructured(policySchema, document(), "capable");

    expect(result).toMatchObject({
      ok: true,
      value: { policyNumber: "POL-FIX-0001", insurerName: "Fixture General Insurance", premiumAmount: "12450.00" },
      confidence: { policyNumber: 0.98, premiumAmount: 0.9 },
    });
    const body = sent[0]?.body as unknown as { model: string; output_config: { format: { type: string; schema: unknown } }; messages: Array<{ content: Array<Record<string, unknown>> }> };
    expect(body.model).toBe("fixture-capable-model");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.output_config.format.schema).toBeTypeOf("object");
    const blocks = body.messages[0]?.content ?? [];
    expect(blocks[0]).toMatchObject({ type: "document", source: { type: "base64", media_type: "application/pdf" } });
  });

  it("sends the text parts as the gate returned them: the gate's masking is the authority", async () => {
    const masking = async (input: DocumentInput): Promise<DocumentPart[]> =>
      input.parts.map((part) => (part.kind === "text" ? { kind: "text", text: part.text.replace(EMAIL, "[email]") } : part));
    const { llm, sent, lines } = setup([{ text: validOutput }], { prepareDocument: masking });
    await llm.extractStructured(policySchema, document({ previews: false }), "fast");
    const body = JSON.stringify(sent[0]?.body);
    expect(body).toContain(`Proposer mobile ${MOBILE}`);
    expect(body).not.toContain(EMAIL);
    expect(JSON.stringify(lines)).not.toContain(MOBILE);
  });

  it("still masks the text of a call outside the gate", async () => {
    const { llm, sent } = setup([{ text: "ok" }]);
    await llm.complete(request({ messages: [{ role: "user", content: `Proposer mobile ${MOBILE}` }] }));
    expect(JSON.stringify(sent[0]?.body)).not.toContain(MOBILE);
  });

  it("rejects a schema-invalid output as a typed result, not an exception, and logs the paths only", async () => {
    const invalid = JSON.stringify({
      value: { policyNumber: 4521, insurerName: `Contact ${EMAIL}`, premiumAmount: "12450.00" },
      confidence: [{ field: "policyNumber", confidence: 3 }],
    });
    const { llm, lines } = setup([{ text: invalid }], { prepareDocument: approved });
    const result = await llm.extractStructured(policySchema, document(), "capable");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.reason).toBe("schema_invalid");
    expect(result.issues).toEqual(expect.arrayContaining(["value.policyNumber", "confidence.0.confidence"]));
    const warn = lines.find((line) => line.msg === "llm output failed its schema");
    expect(warn?.fields).toMatchObject({ purpose: "policy.extract", tier: "capable" });
    // The warning names the failing paths, not their values; the call line has the masked preview.
    expect(JSON.stringify(warn?.fields)).not.toContain("4521");
    expect(JSON.stringify(lines)).not.toContain(EMAIL);
  });

  it("rejects an output that is not JSON as schema_invalid", async () => {
    const { llm } = setup([{ text: "The policy number is POL-FIX-0001." }], { prepareDocument: approved });
    const result = await llm.extractStructured(policySchema, document(), "fast");
    expect(result).toMatchObject({ ok: false, reason: "schema_invalid", issues: ["(not JSON)"] });
  });

  it("returns a refused or truncated output as a typed result", async () => {
    const { llm } = setup(
      [
        { text: "", stopReason: "refusal" },
        { text: '{"value": {"policyNumber": "POL-', stopReason: "max_tokens" },
      ],
      { prepareDocument: approved },
    );
    expect(await llm.extractStructured(policySchema, document(), "fast")).toMatchObject({ ok: false, reason: "refused" });
    expect(await llm.extractStructured(policySchema, document(), "fast")).toMatchObject({ ok: false, reason: "truncated" });
  });
});

describe("AI-1 flag off blocks the POL-04 path", () => {
  it("refuses extraction when no document gate is wired, and sends nothing", async () => {
    const { llm, sent } = setup([{ text: validOutput }]);
    const error = await rejection(llm.extractStructured(policySchema, document(), "capable"));
    expect(error).toBeInstanceOf(LlmUnavailable);
    expect(error).toMatchObject({ status: 503, reason: "disabled" });
    expect(sent).toHaveLength(0);
  });

  it("refuses extraction when the gate does not approve the processing path (flag off), and sends nothing", async () => {
    const destinations: string[] = [];
    const flagOff = async (_input: DocumentInput, destination: string): Promise<DocumentPart[] | null> => {
      destinations.push(destination);
      return null;
    };
    const { llm, sent } = setup([{ text: validOutput }], { prepareDocument: flagOff });
    const error = await rejection(llm.extractStructured(policySchema, document(), "capable"));
    expect(error).toBeInstanceOf(LlmUnavailable);
    expect(error).toMatchObject({ reason: "document_processing_denied" });
    expect(destinations).toEqual(["https://api.anthropic.com"]);
    expect(sent).toHaveLength(0);
  });

  it("rejects the request when masking fails, and sends nothing", async () => {
    const failing = async (): Promise<DocumentPart[] | null> => {
      throw new Error(`could not mask ${PAN}`);
    };
    const { llm, sent, lines } = setup([{ text: validOutput }], { prepareDocument: failing });
    const error = await rejection(llm.extractStructured(policySchema, document(), "capable"));
    expect(error).toBeInstanceOf(LlmUnavailable);
    expect(error).toMatchObject({ reason: "document_masking_failed" });
    expect(String((error as Error).message)).not.toContain(PAN);
    expect(JSON.stringify(lines)).not.toContain(PAN);
    expect(sent).toHaveLength(0);
  });

  it("refuses extraction when the driver is off, before the gate is asked", async () => {
    let asked = false;
    const gate = async (input: DocumentInput): Promise<DocumentPart[]> => {
      asked = true;
      return input.parts;
    };
    const { llm, sent } = setup([], { prepareDocument: gate }, "off");
    expect(await rejection(llm.extractStructured(policySchema, document(), "fast"))).toBeInstanceOf(LlmUnavailable);
    expect(asked).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Caps
// ---------------------------------------------------------------------------------------------

describe("caps", () => {
  it("cuts maxOutputTokens to the tier's limit", async () => {
    const { llm, sent } = setup(() => ({ text: "ok" }));
    await llm.complete(request({ tier: "fast", maxOutputTokens: TIER_LIMITS.fast.maxOutputTokens * 10 }));
    await llm.complete(request({ tier: "capable", maxOutputTokens: TIER_LIMITS.capable.maxOutputTokens + 1 }));
    expect(sent.map((item) => item.body.max_tokens)).toEqual([TIER_LIMITS.fast.maxOutputTokens, TIER_LIMITS.capable.maxOutputTokens]);
  });

  it("refuses a maxOutputTokens below 1 or not whole, before sending", async () => {
    const { llm, sent } = setup(() => ({ text: "ok" }));
    expect(await rejection(llm.complete(request({ maxOutputTokens: 0 })))).toBeInstanceOf(RangeError);
    expect(await rejection(llm.complete(request({ maxOutputTokens: 1.5 })))).toBeInstanceOf(RangeError);
    expect(sent).toHaveLength(0);
  });

  it("enforces the per-user rate cap as a 429 problem, per user, per minute", async () => {
    const { llm, sent, clock } = setup(() => ({ text: "ok" }));
    const asha = "0193a1b2-c3d4-7e5f-8a6b-00000000000a";
    const ravi = "0193a1b2-c3d4-7e5f-8a6b-00000000000b";
    for (let index = 0; index < CAPS.perUserCallsPerMinute; index += 1) await llm.complete(request({ userId: asha }));

    const error = await rejection(llm.complete(request({ userId: asha })));
    expect(error).toBeInstanceOf(LlmLimitExceeded);
    expect(error).toMatchObject({ status: 429, code: "llm_limit_exceeded", cap: "user_rate" });
    expect(thrown(() => llm.stream(request({ userId: asha })))).toBeInstanceOf(LlmLimitExceeded);
    expect(sent).toHaveLength(CAPS.perUserCallsPerMinute);

    // Another user is not affected; the first is admitted again once the minute has passed.
    await llm.complete(request({ userId: ravi }));
    clock.now += 60_001;
    await llm.complete(request({ userId: asha }));
    expect(sent).toHaveLength(CAPS.perUserCallsPerMinute + 2);
  });

  it("enforces the daily token (cost) cap until the next UTC day", async () => {
    const { llm, sent, clock } = setup([{ text: "ok", inputTokens: CAPS.globalTokensPerDay, outputTokens: 1 }, { text: "ok" }]);
    await llm.complete(request());

    const error = await rejection(llm.complete(request({ userId: "0193a1b2-c3d4-7e5f-8a6b-00000000000c" })));
    expect(error).toMatchObject({ status: 429, cap: "daily_tokens" });
    expect(sent).toHaveLength(1);

    clock.now = Date.parse("2026-12-24T00:00:01.000Z");
    await llm.complete(request());
    expect(sent).toHaveLength(2);
  });

  it("logs a refused call with its cap, and the refusal does not hold a slot", async () => {
    const { llm, lines } = setup(() => ({ text: "ok" }));
    const user = "0193a1b2-c3d4-7e5f-8a6b-00000000000d";
    for (let index = 0; index < CAPS.perUserCallsPerMinute; index += 1) await llm.complete(request({ userId: user }));
    await rejection(llm.complete(request({ userId: user })));
    expect(lines.find((line) => line.msg === "llm call refused by a cap")?.fields).toMatchObject({ cap: "user_rate" });
  });
});

describe("call timeout", () => {
  it("fails a call whose body stalls after the headers as LlmUnavailable(timeout) at the tier's deadline, and logs it", async () => {
    const timer = manualTimer();
    const { llm, sent, lines } = setup([{ stall: true }], { setTimer: timer.setTimer });
    const pending = rejection(llm.complete(request({ tier: "capable" })));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(timer.timers.map((item) => item.ms)).toEqual([TIER_LIMITS.capable.timeoutMs]);

    timer.fire();
    const error = await pending;
    expect(error).toBeInstanceOf(LlmUnavailable);
    expect(error).toMatchObject({ status: 503, reason: "timeout" });
    expect(lines.find((line) => line.msg === "llm call")?.fields).toMatchObject({ outcome: "timeout", tier: "capable" });
  });

  it("frees the concurrency slots of timed-out calls", async () => {
    const timer = manualTimer();
    let calls = 0;
    const { llm, sent } = setup(() => (calls++ < CAPS.maxConcurrent ? { stall: true } : { text: "ok" }), { setTimer: timer.setTimer });
    const stalled = Array.from({ length: CAPS.maxConcurrent }, () => rejection(llm.complete(request({ userId: undefined }))));
    await vi.waitFor(() => expect(sent).toHaveLength(CAPS.maxConcurrent));
    expect(await rejection(llm.complete(request({ userId: undefined })))).toMatchObject({ cap: "concurrency" });

    timer.fire();
    for (const error of await Promise.all(stalled)) expect(error).toMatchObject({ reason: "timeout" });
    expect((await llm.complete(request({ userId: undefined }))).text).toBe("ok");
  });

  it("times out a stalled stream while the caller iterates", async () => {
    const timer = manualTimer();
    const { llm, sent } = setup([{ stall: true }], { setTimer: timer.setTimer });
    const stream = llm.stream(request());
    const iterating = rejection(
      (async () => {
        for await (const _delta of stream) {
          // nothing arrives
        }
      })(),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    timer.fire();
    expect(await iterating).toMatchObject({ reason: "timeout" });
    expect(await rejection(stream.final())).toMatchObject({ reason: "timeout" });
  });

  it("cancels the deadline of a call that finished", async () => {
    const timer = manualTimer();
    const { llm } = setup([{ text: "ok" }], { setTimer: timer.setTimer });
    await llm.complete(request());
    expect(timer.timers.map((item) => item.cancelled)).toEqual([true]);
  });

  it("passes a caller's own abort through, not as a timeout", async () => {
    const timer = manualTimer();
    const { llm, sent } = setup([{ stall: true }], { setTimer: timer.setTimer });
    const stream = llm.stream(request());
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    stream.abort();
    expect(await rejection(stream.final())).toBeInstanceOf(Anthropic.APIUserAbortError);
  });
});

describe("documents outside extractStructured", () => {
  const pdf: Anthropic.DocumentBlockParam = { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQKJWZpeHR1cmUK" } };
  const image: Anthropic.ImageBlockParam = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } };

  it.each([
    ["a document block", [{ role: "user", content: [pdf, { type: "text", text: "Read this policy." }] }]],
    ["an image block", [{ role: "user", content: [image] }]],
    ["an image inside a tool result", [{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fixture_01", content: [image] }] }]],
  ] as Array<[string, Anthropic.MessageParam[]]>)("complete() refuses %s, also with redact false, and sends nothing", async (_name, messages) => {
    const { llm, sent } = setup(() => ({ text: "ok" }), { prepareDocument: approved });
    for (const redact of [true, false]) {
      const error = await rejection(llm.complete(request({ messages, redact })));
      expect(error).toBeInstanceOf(LlmUnavailable);
      expect(error).toMatchObject({ status: 503, reason: "document_processing_denied" });
    }
    expect(sent).toHaveLength(0);
  });

  it("stream() refuses a document block before sending, and the refusal holds no slot", async () => {
    const { llm, sent } = setup(() => ({ text: "ok" }));
    for (let index = 0; index < CAPS.maxConcurrent + 1; index += 1) {
      expect(thrown(() => llm.stream(request({ userId: undefined, messages: [{ role: "user", content: [pdf] }] })))).toMatchObject({ reason: "document_processing_denied" });
    }
    expect(sent).toHaveLength(0);
    expect((await llm.complete(request({ userId: undefined }))).text).toBe("ok");
  });

  it("unmaskableBlock names the first block that is not text", () => {
    expect(unmaskableBlock([{ role: "user", content: "plain" }, { role: "user", content: [{ type: "text", text: "t" }] }])).toBeNull();
    expect(unmaskableBlock([{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fixture_01", content: "r" }] }])).toBeNull();
    expect(unmaskableBlock([{ role: "user", content: [pdf] }])).toBe("document");
    expect(unmaskableBlock([{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fixture_01", content: [image] }] }])).toBe("tool_result.image");
  });
});

describe("Limiter", () => {
  it("enforces the global rate cap across users", () => {
    let now = START;
    const limiter = new Limiter(() => now);
    for (let index = 0; index < CAPS.globalCallsPerMinute; index += 1) {
      expect(limiter.acquire(`user-${index}`)).toBeNull();
      limiter.release(1);
    }
    expect(limiter.acquire("user-late")).toBe("global_rate");
    expect(limiter.acquire(undefined)).toBe("global_rate");
    now += 60_001;
    expect(limiter.acquire("user-late")).toBeNull();
  });

  it("enforces the concurrency cap and frees a slot on release", () => {
    const limiter = new Limiter(() => START);
    for (let index = 0; index < CAPS.maxConcurrent; index += 1) expect(limiter.acquire(undefined)).toBeNull();
    expect(limiter.acquire(undefined)).toBe("concurrency");
    limiter.release(0);
    expect(limiter.acquire(undefined)).toBeNull();
  });

  it("frees the slot of a failed call", async () => {
    const { llm } = setup(() => ({ status: 529, errorType: "overloaded_error" }));
    for (let index = 0; index < CAPS.maxConcurrent + 2; index += 1) {
      expect(await rejection(llm.complete(request({ userId: undefined })))).toBeInstanceOf(LlmUnavailable);
    }
  });
});
