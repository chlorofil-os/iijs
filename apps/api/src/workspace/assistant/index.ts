// WS-06 assistant: public interface (specs/19 "## WS-06"). The assistant turn endpoint
// `POST /workspaces/{ws}/assistant/turns` of the ChloroFilOS contract (feature `assistant`):
// a stateless relay of one model turn through AP-19, which holds the key; the server never runs
// a tool. Owns no tables.
//
// Behind a flag that is off by default: AP-00 mounts the route and declares feature `assistant`
// with the limits `assistantMaxRequestBytes` and `assistantMaxTools` only when AP-19 has a driver
// and AP-11 `features.flags.ai_features` is on at start (`assistantOffered`); while off the route
// does not exist (404) and /capabilities does not offer it. A flag switched off after start
// answers 501 per turn. No provider is approved yet (OQ-47): the driver stays off. (confirm:
// the flag and the defaults, OQ-85)
//
// ChloroFilOS 0.5.0: a user message is a string or parts. Text parts are text, a card mention is a
// delimited reference (id and title, untrusted user data), and an attachment is refused with 422
// `unsupported-attachment`; /capabilities declares no L5 and no `assistantAttachmentMimes`, so the
// composer offers no attach control (OQ-91).
import type { Llm } from "../../platform/llm/index.js";
import { ASSISTANT_LIMITS } from "./policy.js";

export { ASSISTANT_LIMITS, SYSTEM_PROMPT } from "./policy.js";
export type { ToolDecl, TurnMessage, TurnRequest, TurnToolCall, UserPart } from "./policy.js";
export { createAssistant } from "./turn.js";
export type { Assistant, AssistantEvent, AssistantOptions, TurnSink } from "./turn.js";
export { registerAssistantRoutes, sseFrame } from "./routes.js";
export type { AssistantRouteOptions } from "./routes.js";

/** Whether the assistant is offered: a configured AP-19 driver and the flag on. */
export function assistantOffered(llm: Pick<Llm, "enabled">, flag: boolean): boolean {
  return llm.enabled && flag;
}

/** The contract Limits the capabilities document declares while the assistant is offered. */
export const ASSISTANT_CAPABILITY_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  assistantMaxRequestBytes: ASSISTANT_LIMITS.maxRequestBytes,
  assistantMaxTools: ASSISTANT_LIMITS.maxTools,
});
