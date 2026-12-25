// WS-06 assistant, one turn (specs/19 "## WS-06"): read and limit the request, check the caller
// reaches the workspace, call AP-19 and relay its stream as contract AssistantEvents.
//
//  1. Stateless: nothing of the request or the answer is stored.
//  2. The server never executes a tool: a `tool_use` of the model is relayed as TOOL_CALL_* events
//     and the run ends with `outcome: tool-calls`; the client runs the tools and posts again.
//  3. Limits (policy.ts): the request, the context (16 KB) and the tool calls of the turn (25) are
//     refused with 413 before the model is called; the per-user turn and token caps, and AP-19's
//     caps, with 429.
//  4. The log line holds sizes, counts, tier, model, latency, tokens and the outcome; never the
//     messages, the context or the tool arguments (AP-19 logs its own masked previews).
//  5. Once the stream is open an upstream failure (an error, the AP-19 deadline) is a RUN_ERROR
//     event with a problem body; its cause is logged, never sent.
import { randomUUID } from "node:crypto";
import { LlmLimitExceeded, LlmUnavailable } from "../../platform/llm/index.js";
import type { Llm, LlmResult } from "../../platform/llm/index.js";
import { logger as rootLogger } from "../../platform/observability/index.js";
import type { Logger } from "../../platform/observability/index.js";
import { notFound, problem, unauthenticated, validationFailed } from "../http.js";
import type { Caller, HandlerResponse } from "../http.js";
import { reaches } from "../store/index.js";
import type { WorkspaceAccess } from "../store/index.js";
import { ASSISTANT_LIMITS, SYSTEM_PROMPT, TurnLimiter, byteLength, mentionCount, readTurn, tierOf, toModelMessages, toModelTools } from "./policy.js";

type ToolUseBlock = Extract<LlmResult["content"][number], { type: "tool_use" }>;

/** Contract AssistantEvent. */
export interface AssistantEvent {
  type:
    | "RUN_STARTED" | "TEXT_MESSAGE_START" | "TEXT_MESSAGE_CONTENT" | "TEXT_MESSAGE_END"
    | "TOOL_CALL_START" | "TOOL_CALL_ARGS" | "TOOL_CALL_END" | "RUN_FINISHED" | "RUN_ERROR";
  runId?: string;
  messageId?: string;
  toolCallId?: string;
  toolCallName?: string;
  delta?: string;
  outcome?: "stop" | "tool-calls" | "length";
  problem?: { type: string; title: string; status: number; detail?: string };
}

/** Where the events of an open turn go (the SSE response); `onClose` fires when the client leaves. */
export interface TurnSink {
  event(event: AssistantEvent): void;
  end(): void;
  onClose(listener: () => void): void;
}

export interface AssistantOptions {
  /** AP-19. */
  llm: Llm;
  /**
   * The feature flag (AP-11 `features.flags.ai_features`), read per turn before any transaction.
   * (confirm: the assistant's own flag, OQ-85)
   */
  enabled: () => Promise<boolean>;
  /** What a caller holds in a workspace (WS-01/WS-04, injected by AP-00); none in unit tests. */
  access?: WorkspaceAccess | undefined;
  log?: Logger;
  now?: () => number;
}

export interface Assistant {
  /**
   * Runs one turn. A refusal before the model is called is a response; once the stream is opened
   * (`open`) the answer is events and the result is null.
   */
  handleTurn(caller: Caller | null, ws: string, body: unknown, open: () => TurnSink): Promise<HandlerResponse | null>;
}

const RATE_LIMITED = "urn:chlorofil:problem:rate-limited";
const PAYLOAD_TOO_LARGE = "urn:chlorofil:problem:payload-too-large";
/** The upstream problem of a RUN_ERROR event. (confirm: type and status, OQ-85) */
const UPSTREAM_PROBLEM = "urn:calc-v2:problem:assistant-unavailable";

function rateLimited(retryAfter: number, detail: string): HandlerResponse {
  return {
    ...problem(429, RATE_LIMITED, "Assistant quota exceeded", { detail }),
    headers: { "content-type": "application/problem+json", "retry-after": String(retryAfter) },
  };
}

export function createAssistant(options: AssistantOptions): Assistant {
  const { llm, enabled, access } = options;
  const log = (options.log ?? rootLogger).child({ unit: "assistant" });
  const now = options.now ?? Date.now;
  const limiter = new TurnLimiter(now);

  return {
    async handleTurn(caller, ws, body, open) {
      if (caller === null) return unauthenticated();
      // The flag is read before anything else of the request (and outside any transaction).
      if (!llm.enabled || !(await enabled())) {
        return problem(501, "urn:chlorofil:problem:not-implemented", "The assistant is not enabled");
      }
      if (access !== undefined && !reaches(await access.view(caller, ws))) return notFound();

      const read = readTurn(body);
      if (!read.ok) {
        if (read.kind === "invalid") return validationFailed(read.errors);
        if (read.kind === "attachment") {
          log.info("assistant turn refused", { user_id: caller.userId, workspace_id: ws, outcome: "attachment" });
          return problem(422, "urn:chlorofil:problem:unsupported-attachment", "Attachment not supported", { detail: read.detail });
        }
        log.info("assistant turn refused", { user_id: caller.userId, workspace_id: ws, outcome: "too_large", request_bytes: byteLength(body) });
        return problem(413, PAYLOAD_TOO_LARGE, "Payload too large", { detail: read.detail });
      }
      const request = read.request;

      const cap = limiter.admit(caller.userId);
      if (cap !== null) {
        log.info("assistant turn refused", { user_id: caller.userId, workspace_id: ws, outcome: cap.cap });
        return rateLimited(cap.retryAfter, "Too many assistant turns; try again later");
      }

      const tier = tierOf(request);
      const started = now();
      const fields: Record<string, unknown> = {
        user_id: caller.userId,
        workspace_id: ws,
        tier,
        request_bytes: byteLength(body),
        context_bytes: request.contextBytes,
        messages: request.messages.length,
        mentions: mentionCount(request.messages),
        tools: request.tools.length,
      };

      let stream: ReturnType<Llm["stream"]>;
      try {
        stream = llm.stream({
          tier,
          system: SYSTEM_PROMPT,
          messages: toModelMessages(request),
          tools: toModelTools(request),
          maxOutputTokens: ASSISTANT_LIMITS.maxOutputTokens,
          purpose: "assistant.turn",
          userId: caller.userId,
        });
      } catch (error) {
        if (error instanceof LlmLimitExceeded) {
          log.info("assistant turn refused", { ...fields, outcome: error.cap });
          return rateLimited(60, "The assistant is busy; try again later");
        }
        if (error instanceof LlmUnavailable) {
          log.warn("assistant turn failed", { ...fields, outcome: error.reason, latency_ms: now() - started });
          return problem(501, "urn:chlorofil:problem:not-implemented", "The assistant is not available");
        }
        throw error;
      }

      const sink = open();
      const runId = `run_${randomUUID()}`;
      let closed = false;
      sink.onClose(() => {
        if (closed) return;
        closed = true;
        stream.abort();
      });
      const emit = (event: AssistantEvent): void => {
        if (!closed) sink.event(event);
      };

      emit({ type: "RUN_STARTED", runId });
      let messageId: string | null = null;
      let result: LlmResult;
      try {
        for await (const delta of stream) {
          if (delta === "") continue;
          if (messageId === null) {
            messageId = `msg_${randomUUID()}`;
            emit({ type: "TEXT_MESSAGE_START", messageId });
          }
          emit({ type: "TEXT_MESSAGE_CONTENT", messageId, delta });
        }
        result = await stream.final();
      } catch (error) {
        if (messageId !== null) emit({ type: "TEXT_MESSAGE_END", messageId });
        const reason = error instanceof LlmUnavailable ? error.reason : closed ? "aborted" : "error";
        log.warn("assistant turn failed", { ...fields, outcome: reason, latency_ms: now() - started, ...(error instanceof LlmUnavailable ? {} : { error_name: error instanceof Error ? error.name : typeof error }) });
        emit({
          type: "RUN_ERROR",
          runId,
          problem: {
            type: UPSTREAM_PROBLEM,
            title: "The assistant could not answer",
            status: 503,
            detail: reason === "timeout" ? "The model took too long to answer" : "The model could not be reached",
          },
        });
        closed = true;
        sink.end();
        return null;
      }
      if (messageId !== null) emit({ type: "TEXT_MESSAGE_END", messageId });
      limiter.spend(caller.userId, result.usage.inputTokens + result.usage.outputTokens);

      const calls = result.content.filter((block): block is ToolUseBlock => block.type === "tool_use");
      const budget = ASSISTANT_LIMITS.maxToolCallsPerTurn - request.toolCallsSoFar;
      const outcomeFields = {
        ...fields,
        model: result.model,
        latency_ms: now() - started,
        input_tokens: result.usage.inputTokens,
        output_tokens: result.usage.outputTokens,
        cache_read_input_tokens: result.usage.cacheReadInputTokens,
        tool_calls: calls.length,
        stop_reason: result.stopReason,
      };
      if (calls.length > budget) {
        // Over the framework budget: the calls are not relayed and the turn ends here.
        log.info("assistant turn", { ...outcomeFields, outcome: "tool_budget" });
        emit({
          type: "RUN_ERROR",
          runId,
          problem: { type: PAYLOAD_TOO_LARGE, title: "Tool call budget reached", status: 413, detail: `the turn has used its ${ASSISTANT_LIMITS.maxToolCallsPerTurn} tool calls` },
        });
        closed = true;
        sink.end();
        return null;
      }
      for (const call of calls) {
        emit({ type: "TOOL_CALL_START", toolCallId: call.id, toolCallName: call.name });
        emit({ type: "TOOL_CALL_ARGS", toolCallId: call.id, delta: JSON.stringify(call.input ?? {}) });
        emit({ type: "TOOL_CALL_END", toolCallId: call.id });
      }
      const outcome = calls.length > 0 ? "tool-calls" : result.stopReason === "max_tokens" ? "length" : "stop";
      log.info("assistant turn", { ...outcomeFields, outcome });
      emit({ type: "RUN_FINISHED", runId, outcome });
      closed = true;
      sink.end();
      return null;
    },
  };
}
