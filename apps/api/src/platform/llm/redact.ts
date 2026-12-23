// AP-19 llm, PII minimisation (specs/16 "## AP-19", behaviours 3 and 5; doc 12 §5).
//
//  - Before sending: the text of every message (plain text, text blocks, text tool results) is
//    masked with the AP-15 patterns (mobile, e-mail, PAN, account and Aadhaar numbers, tokens,
//    codes) unless the caller says the task needs the identifiers (`redact: false`). A document or
//    image block cannot be masked here, so complete() and stream() refuse any block that is not
//    text (unmaskableBlock below): a document reaches the provider only through extractStructured,
//    behind the processing approval and masking gate (OQ-47, AI-1). Raw KYC is never sent.
//  - For logs: prompts and outputs appear only as a masked, shortened preview.
import type Anthropic from "@anthropic-ai/sdk";
import { maskText } from "../observability/index.js";

/** Characters of a prompt or an output kept in a log line. (confirm) */
const PREVIEW_CHARS = 300;

function redactToolResultContent(content: Anthropic.ToolResultBlockParam["content"]): Anthropic.ToolResultBlockParam["content"] {
  if (typeof content === "string") return maskText(content);
  if (content === undefined) return content;
  return content.map((block) => (block.type === "text" ? { ...block, text: maskText(block.text) } : block));
}

function redactBlock(block: Anthropic.ContentBlockParam): Anthropic.ContentBlockParam {
  switch (block.type) {
    case "text":
      return { ...block, text: maskText(block.text) };
    case "tool_result":
      return { ...block, content: redactToolResultContent(block.content) };
    default:
      return block;
  }
}

/** Block types whose content is text this module masks, or carries no document. */
const TEXT_BLOCK_TYPES: ReadonlySet<string> = new Set(["text", "tool_use", "tool_result", "thinking", "redacted_thinking"]);

/**
 * The type of the first block that carries content this module cannot mask (a document, an
 * image, a file, also inside a tool result), or null when every block is text. (confirm: the
 * allowed block types)
 */
export function unmaskableBlock(messages: readonly Anthropic.MessageParam[]): string | null {
  for (const message of messages) {
    if (typeof message.content === "string") continue;
    for (const block of message.content as readonly Anthropic.ContentBlockParam[]) {
      if (!TEXT_BLOCK_TYPES.has(block.type)) return block.type;
      if (block.type === "tool_result" && Array.isArray(block.content)) {
        for (const inner of block.content) if (inner.type !== "text") return `tool_result.${inner.type}`;
      }
    }
  }
  return null;
}

/** A copy of the messages with identifiers masked in their text. */
export function redactMessages(messages: readonly Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  return messages.map((message) => {
    if (typeof message.content === "string") return { ...message, content: maskText(message.content) } as Anthropic.MessageParam;
    // A text block stays a text block, so a message keeps the block types its role allows.
    return { ...message, content: (message.content as Anthropic.ContentBlockParam[]).map(redactBlock) } as Anthropic.MessageParam;
  });
}

export function redactText(text: string): string {
  return maskText(text);
}

/** A masked preview of a text for a log line. */
export function preview(text: string): string {
  const masked = maskText(text);
  return masked.length <= PREVIEW_CHARS ? masked : `${masked.slice(0, PREVIEW_CHARS)}… [${masked.length} chars]`;
}

/** The text of the last user message, for the log preview. */
export function lastUserText(messages: readonly Anthropic.MessageParam[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    return message.content
      .map((block) => (block.type === "text" ? block.text : `[${block.type}]`))
      .join(" ");
  }
  return "";
}
