/**
 * POL-04 policy-extraction without a database (specs/18 "## POL-04" tests): masking of each identifier with the
 * Verhoeff check and its false positives, the draft checked field by field (dropped, never repaired), identifiers
 * discarded from the output, and the AP-19 gate: text parts only, masking failure sends nothing. The model is the
 * SDK client over a fake fetch; the sidecar a stub. Every value below is a made-up fixture.
 */
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { Config } from "../../platform/config/index.js";
import { Secret } from "../../platform/config/index.js";
import type { Pdfprep } from "../../platform/documents/index.js";
import { LlmUnavailable, createLlm } from "../../platform/llm/index.js";
import type { Fields, Logger } from "../../platform/observability/index.js";
import { runExtraction } from "./extract.js";
import {
  EXTRACTION_PURPOSE, MaskingError, containsIdentifier, createDocumentPreparer, maskDocumentText, modelSchema, normaliseAmount, normaliseDate, toDraft,
  verhoeffCheckDigit, verhoeffValid,
} from "./index.js";
import type { ModelOutput } from "./index.js";

const withCheck = (digits: string): string => digits + verhoeffCheckDigit(digits);
const AADHAAR = withCheck("23456789012");
const NOT_AADHAAR = AADHAAR.slice(0, 11) + String((Number(AADHAAR[11]) + 1) % 10);
const PAN = "ABCPE1234F";
const IFSC = "HDFC0001234";

describe("Verhoeff", () => {
  it("gives the known check digit and validates it", () => {
    expect(verhoeffCheckDigit("236")).toBe("3");
    expect(verhoeffValid("2363")).toBe(true);
    expect(verhoeffValid("2364")).toBe(false);
    expect(verhoeffValid(AADHAAR)).toBe(true);
    expect(verhoeffValid(NOT_AADHAAR)).toBe(false);
  });
});

describe("masking", () => {
  it("masks an Aadhaar number that passes the check, written in groups or not", () => {
    const grouped = `${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}`;
    const { text, counts } = maskDocumentText(`UID ${AADHAAR}\nAadhaar: ${grouped}`);
    expect(text).toBe("UID [aadhaar]\nAadhaar: [aadhaar]");
    expect(counts.aadhaar).toBe(2);
  });

  it("keeps twelve digits that fail the check (a policy or an engine number)", () => {
    expect(maskDocumentText(`Engine No ${NOT_AADHAAR}`).text).toBe(`Engine No ${NOT_AADHAAR}`);
  });

  it("masks a PAN and an IFSC, and keeps look-alikes", () => {
    expect(maskDocumentText(`PAN ${PAN} / IFSC ${IFSC}`).text).toBe("PAN [pan] / IFSC [ifsc]");
    // The fourth letter of a PAN is the holder type: D is none. A registration number is no PAN.
    expect(maskDocumentText("Ref ABCDE1234F, vehicle OD02AB1234").text).toBe("Ref ABCDE1234F, vehicle OD02AB1234");
  });

  it("masks an account number on its label's line or the line after, and keeps other long numbers", () => {
    expect(maskDocumentText("Bank A/c No: 001234567890").text).toBe("Bank A/c No: [account]");
    expect(maskDocumentText("Account Number\n\n50100012345678").text).toBe("Account Number\n\n[account]");
    expect(maskDocumentText("Policy No 1234567890123\nNet premium 1234567890.50").text).toBe("Policy No 1234567890123\nNet premium 1234567890.50");
  });

  it("removes the nominee details and the line after their label", () => {
    const { text, counts } = maskDocumentText("Nominee Details\nRavi Kumar  Son  34\n\nVehicle Make: Maruti");
    expect(text).toBe("[nominee details removed]\n[nominee details removed]\n\nVehicle Make: Maruti");
    expect(counts.nominee).toBe(2);
  });

  it("fails closed on what it cannot mask", () => {
    expect(() => maskDocumentText(42 as unknown as string)).toThrow(MaskingError);
  });

  it("flags an output value that carries an identifier", () => {
    expect(containsIdentifier(`Asha ${PAN}`)).toBe(true);
    expect(containsIdentifier(AADHAAR)).toBe(true);
    expect(containsIdentifier("[account]")).toBe(true);
    expect(containsIdentifier("Asha Rao")).toBe(false);
  });
});

// ---------------------------------------------------------------- the draft

const empty = Object.fromEntries(Object.keys(modelSchema.shape).map((key) => [key, { value: null, page: null }])) as ModelOutput;
const output = (fields: Partial<Record<keyof ModelOutput, string>>, page = 1): ModelOutput =>
  ({ ...empty, ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { value, page }])) }) as ModelOutput;
const slugs = async (name: string): Promise<string | null> => (name.toLowerCase() === "fixture general" ? "fixture-general" : null);

describe("the draft", () => {
  it("normalises dates, amounts, labels and the insurer", async () => {
    const draft = await toDraft({
      output: output({ insurer_name: "Fixture General", insurer_policy_number: " pol/123-a ", line_of_business: "Private Car", policy_start_on: "01/12/2026",
        policy_end_on: "30-Nov-2027", issued_on: "2026-11-29", net_premium_amount: "Rs. 10,000.75", own_damage_premium_amount: "7000.5", third_party_premium_amount: "₹3,000.25",
        cover_type: "Package Policy", vehicle_class: "Private Car", fuel_type: "CNG", vehicle_registration_number: "od-02-ab-1234", vehicle_make: "Maruti", vehicle_model: "Swift",
        policyholder_name: "Asha Rao", policyholder_mobile: "+91 98765 43210" }, 2),
      confidence: { insurer_name: 0.9, "net_premium_amount.value": 0.8 }, pageCount: 3, insurerSlug: slugs,
    });
    expect(draft).toMatchObject({
      insurer_slug: { value: "fixture-general", confidence: "0.90", source_page: 2 }, insurer_policy_number: { value: "POL/123-A" }, line_of_business: { value: "motor" },
      policy_start_on: { value: "2026-12-01" }, policy_end_on: { value: "2027-11-30" }, issued_on: { value: "2026-11-29" },
      net_premium_amount: { value: "10000.75", confidence: "0.80" }, own_damage_premium_amount: { value: "7000.50" }, third_party_premium_amount: { value: "3000.25" },
      motor: { cover_type: { value: "comprehensive" }, vehicle_class_code: { value: "private-car" }, fuel_type: { value: "cng_lpg" }, vehicle_registration_number: { value: "OD02AB1234" } },
      policyholder: { full_name: { value: "Asha Rao" }, mobile_number: { value: "9876543210" } },
    });
    expect(draft.warnings).toEqual([]);
  });

  it("drops each value that does not check, with a warning naming the field and never the value", async () => {
    const draft = await toDraft({
      output: output({ insurer_name: "Unknown Mutual", policy_start_on: "31/02/2026", net_premium_amount: "about 10k", policyholder_mobile: "12345", vehicle_class: "spaceship" }),
      confidence: { policy_start_on: 0.99 }, pageCount: 1, insurerSlug: slugs,
    });
    expect(draft.insurer_slug).toEqual({ confidence: "0.00" });
    expect(draft.policy_start_on).toEqual({ confidence: "0.00" });
    expect(draft.net_premium_amount.value).toBeUndefined();
    expect(draft.policyholder.mobile_number.value).toBeUndefined();
    expect(draft.motor?.vehicle_class_code.value).toBeUndefined();
    expect(draft.warnings).toEqual(expect.arrayContaining(["insurer_slug: left out, the insurer is not in the catalogue", expect.stringMatching(/^policy_start_on: /)]));
    expect(JSON.stringify(draft.warnings)).not.toMatch(/Unknown Mutual|31\/02|about 10k|12345|spaceship/);
  });

  it("discards identifiers in the output, and members the schema does not ask for", async () => {
    const parsed = modelSchema.parse({ ...output({ policyholder_name: `Asha Rao ${PAN}`, vehicle_make: AADHAAR }), aadhaar_number: { value: AADHAAR, page: 1 } });
    expect(parsed).not.toHaveProperty("aadhaar_number");
    const draft = await toDraft({ output: parsed, confidence: {}, pageCount: 1, insurerSlug: slugs });
    expect(draft.policyholder.full_name.value).toBeUndefined();
    expect(draft.motor?.vehicle_make.value).toBeUndefined();
    expect(JSON.stringify(draft)).not.toContain(PAN);
    expect(JSON.stringify(draft)).not.toContain(AADHAAR);
  });

  it("adds consistency hints without fixing anything", async () => {
    const draft = await toDraft({
      output: output({ net_premium_amount: "100.00", own_damage_premium_amount: "60.00", third_party_premium_amount: "50.00", policy_start_on: "2026-12-01", policy_end_on: "2026-11-30" }),
      confidence: {}, pageCount: 1, insurerSlug: slugs,
    });
    expect(draft.net_premium_amount.value).toBe("100.00");
    expect(draft.warnings).toEqual(["net_premium_amount: own damage plus third party is not the net premium", "policy_end_on: not after the start date"]);
  });

  it("reads amounts and dates by string rules only", () => {
    expect(normaliseAmount("1,23,456.7")).toBe("123456.70");
    expect(normaliseAmount("INR 0099")).toBe("99.00");
    expect(normaliseAmount("12.345")).toBeUndefined();
    expect(normaliseDate("5 March 2027")).toBe("2027-03-05");
    expect(normaliseDate("2027-13-01")).toBeUndefined();
  });

  it("keeps an empty field with a warning when the whole answer failed its schema, never a crash", async () => {
    const llm = { extractStructured: async () => ({ ok: false as const, reason: "schema_invalid" as const, issues: ["value.insurer_name"], usage: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }) };
    const outcome = await runExtraction({ llm, file: { bytes: new Uint8Array([1]), mediaType: "application/pdf" }, userId: "u", insurerSlug: slugs });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("unreachable");
    expect(outcome.draft.insurer_slug).toEqual({ confidence: "0.00" });
    expect(outcome.draft.warnings[0]).toMatch(/did not match the draft/);
  });

  it("answers extraction_failed for an upstream failure and feature_disabled for a closed gate", async () => {
    const failing = (reason: string) => ({ extractStructured: async () => { throw new LlmUnavailable(reason); } });
    const file = { bytes: new Uint8Array([1]), mediaType: "application/pdf" };
    expect(await runExtraction({ llm: failing("timeout"), file, userId: "u", insurerSlug: slugs })).toEqual({ ok: false, code: "extraction_failed", reason: "timeout" });
    expect(await runExtraction({ llm: failing("document_processing_denied"), file, userId: "u", insurerSlug: slugs })).toEqual({ ok: false, code: "feature_disabled", reason: "document_processing_denied" });
  });
});

// ---------------------------------------------------------------- the AP-19 gate

function captureLog(): { log: Logger; lines: { msg: string; fields: Fields }[] } {
  const lines: { msg: string; fields: Fields }[] = [];
  const make = (bound: Fields): Logger => ({
    info: (msg, fields) => lines.push({ msg, fields: { ...bound, ...fields } }), warn: (msg, fields) => lines.push({ msg, fields: { ...bound, ...fields } }),
    error: (msg, fields) => lines.push({ msg, fields: { ...bound, ...fields } }), child: (fields) => make({ ...bound, ...fields }),
  });
  return { log: make({}), lines };
}

/** The Messages API over a fake fetch: answers one JSON text, records each request body. */
function fakeModel(answer: string) {
  const sent: string[] = [];
  const fetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    sent.push(String(init?.body));
    const events: [string, unknown][] = [
      ["message_start", { type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", model: "fixture-capable", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: answer } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } }],
      ["message_stop", { type: "message_stop" }],
    ];
    return new Response(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { client: new Anthropic({ apiKey: "fixture-key", maxRetries: 0, fetch }), sent };
}

const config = { llm: { driver: "claude", apiKey: new Secret("fixture-key"), models: { fast: "fixture-fast", capable: "fixture-capable" } } } as unknown as Config;
const answer = JSON.stringify({ value: output({ insurer_policy_number: "POL-77" }), confidence: [{ field: "insurer_policy_number", confidence: 0.7 }] });

describe("the document gate", () => {
  const page = `Policy No POL-77 / 2301003112345678\nInsured Asha Rao, Mobile 9876543210, Reg OD02AB1234\nInsured PAN ${PAN}, Aadhaar ${AADHAAR}\nBank A/c 001234567890 IFSC ${IFSC}\nNominee: Ravi Kumar (Son)`;
  const reader = (text: unknown): Pdfprep & { received: Uint8Array[] } => {
    const received: Uint8Array[] = [];
    return { received, extract: async (bytes) => { received.push(bytes); return [{ text: text as string }]; } };
  };

  it("sends the masked text of each page and never the file", async () => {
    const model = fakeModel(answer);
    const stub = reader(page);
    const { log, lines } = captureLog();
    const llm = createLlm(config, { client: model.client, log, prepareDocument: createDocumentPreparer({ reader: stub, approved: async () => true, log }) });
    const outcome = await runExtraction({ llm, file: { bytes: new TextEncoder().encode("%PDF-1.4 fixture"), mediaType: "application/pdf" }, userId: "u", insurerSlug: slugs });

    expect(outcome).toMatchObject({ ok: true, draft: { insurer_policy_number: { value: "POL-77", confidence: "0.70" } } });
    expect(new TextDecoder().decode(stub.received[0])).toBe("%PDF-1.4 fixture");
    const body = JSON.parse(model.sent[0] ?? "{}") as { messages: { content: { type: string; text?: string }[] }[] };
    const blocks = body.messages[0]?.content ?? [];
    expect(blocks.every((block) => block.type === "text")).toBe(true);
    expect(blocks[0]?.text).toMatch(/^Page 1:\nPolicy No POL-77/);
    for (const secret of [PAN, AADHAAR, IFSC, "001234567890", "Ravi Kumar"]) expect(model.sent[0]).not.toContain(secret);
    // POL-04's masking is the authority: what the draft needs is not masked again by AP-19.
    for (const kept of ["2301003112345678", "9876543210", "Asha Rao", "OD02AB1234"]) expect(model.sent[0]).toContain(kept);
    expect(JSON.stringify(lines)).not.toMatch(/2301003112345678|9876543210/);
    expect(JSON.stringify(lines)).not.toContain("POL-77");
    expect(lines.find((line) => line.msg === "policy document prepared")?.fields).toMatchObject({ pages: 1, masked_identifiers: 5 });
  });

  it("refuses when masking fails, and sends nothing", async () => {
    const model = fakeModel(answer);
    const { log } = captureLog();
    const llm = createLlm(config, { client: model.client, log, prepareDocument: createDocumentPreparer({ reader: reader(42), approved: async () => true, log }) });
    const outcome = await runExtraction({ llm, file: { bytes: new Uint8Array([1]), mediaType: "application/pdf" }, userId: "u", insurerSlug: slugs });
    expect(outcome).toEqual({ ok: false, code: "extraction_failed", reason: "document_masking_failed" });
    expect(model.sent).toHaveLength(0);
  });

  it("refuses a file with no readable text, and sends nothing", async () => {
    const model = fakeModel(answer);
    const { log } = captureLog();
    const llm = createLlm(config, { client: model.client, log, prepareDocument: createDocumentPreparer({ reader: reader("  \n "), approved: async () => true, log }) });
    expect(await runExtraction({ llm, file: { bytes: new Uint8Array([1]), mediaType: "image/png" }, userId: "u", insurerSlug: slugs })).toMatchObject({ ok: false, code: "extraction_failed" });
    expect(model.sent).toHaveLength(0);
  });

  it("answers nothing while AI-1 is off or for another purpose: the reader is never asked", async () => {
    const stub = reader(page);
    const { log } = captureLog();
    const off = createDocumentPreparer({ reader: stub, approved: async () => false, log });
    expect(await off({ purpose: EXTRACTION_PURPOSE, instructions: "", parts: [{ kind: "pdf", base64: "JVBERg==" }] }, "https://api.anthropic.com")).toBeNull();
    const on = createDocumentPreparer({ reader: stub, approved: async () => true, log });
    expect(await on({ purpose: "assistant.turn", instructions: "", parts: [{ kind: "pdf", base64: "JVBERg==" }] }, "https://api.anthropic.com")).toBeNull();
    expect(stub.received).toHaveLength(0);
  });
});
