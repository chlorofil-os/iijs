// AP-19 llm, redaction (specs/16 "## AP-19", behaviours 3 and 5; LLD test "redaction"): message
// text masked before sending, masked and shortened previews for logs. Every value is a fixture.
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { redactText } from "./index.js";
import { lastUserText, preview, redactMessages } from "./redact.js";

const MOBILE = "9876543210";
const EMAIL = "asha.verma@example.in";
const PAN = "ABCPE1234F";
const AADHAAR = "2345 6789 0123";

describe("redactText", () => {
  it("masks mobile, e-mail, PAN and Aadhaar numbers and keeps the rest", () => {
    const masked = redactText(`Mobile ${MOBILE}, mail ${EMAIL}, PAN ${PAN}, Aadhaar ${AADHAAR}; IDV 450000.00`);
    for (const value of [MOBILE, EMAIL, PAN, AADHAAR]) expect(masked).not.toContain(value);
    expect(masked).toContain("Mobile ");
    expect(masked).toContain("IDV 450000.00");
  });
});

describe("redactMessages", () => {
  it("masks string content, text blocks and text tool results, and returns a copy", () => {
    const messages: Anthropic.MessageParam[] = [
      { role: "user", content: `My mobile is ${MOBILE}` },
      { role: "assistant", content: [{ type: "text", text: `Saved ${EMAIL}` }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_fixture_01", content: [{ type: "text", text: `PAN ${PAN}` }] },
          { type: "tool_result", tool_use_id: "toolu_fixture_02", content: `Mobile ${MOBILE}` },
        ],
      },
    ];
    const original = JSON.stringify(messages);
    const redacted = redactMessages(messages);

    const sent = JSON.stringify(redacted);
    for (const value of [MOBILE, EMAIL, PAN]) expect(sent).not.toContain(value);
    expect(JSON.stringify(messages)).toBe(original);
    expect(redacted.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  });

  it("leaves a document or image block as it is (it cannot be masked here)", () => {
    const pdf: Anthropic.DocumentBlockParam = { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK" } };
    const [message] = redactMessages([{ role: "user", content: [pdf] }]);
    expect(message?.content).toEqual([pdf]);
  });
});

describe("log previews", () => {
  it("are masked", () => {
    expect(preview(`Write to ${EMAIL}`)).not.toContain(EMAIL);
  });

  it("are shortened, with the full length noted", () => {
    const long = "a".repeat(1_000);
    const shown = preview(long);
    expect(shown.length).toBeLessThan(long.length);
    expect(shown).toContain("[1000 chars]");
  });

  it("show the last user message, with non-text blocks named by type", () => {
    const text = lastUserText([
      { role: "user", content: "first question" },
      { role: "assistant", content: "an answer" },
      {
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK" } },
          { type: "text", text: "second question" },
        ],
      },
    ]);
    expect(text).toBe("[document] second question");
    expect(lastUserText([])).toBe("");
  });
});
