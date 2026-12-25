// WS-06 assistant: the route of the ChloroFilOS contract (operation createAssistantTurn,
// `@chlorofil-os/core` dist/contract/openapi.d.ts), registered by AP-00 in the encapsulated
// contract scope (wiring/contract.ts) only while the assistant is offered (index.ts). Like the
// WS-03 stream it takes over the reply: the answer is `text/event-stream`, one event per
// AssistantEvent (`event:` = its type, `data:` = the JSON object).
//
// Statuses before the stream opens: 400 an invalid request, 401 no session, 403 a blocked login
// or a missing second factor, 404 an unknown workspace or one the caller does not reach, 413 the
// request, the context, the card mentions or the tool calls of the turn over the limit, 422 an
// attachment (`unsupported-attachment`), 429 a quota (Retry-After),
// 501 the flag switched off since the route was mounted. A turn is user activity: IAM-04
// `sessionOf` slides the idle expiry, as any request does.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isStaff, toActor } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Authenticator } from "../../iam/sessions/index.js";
import { forbidden, notFound, unauthenticated, workspaceIdOf } from "../http.js";
import type { Caller, HandlerResponse } from "../http.js";
import type { Assistant, AssistantEvent, TurnSink } from "./turn.js";

export interface AssistantRouteOptions {
  assistant: Assistant;
  /** IAM-04: the session of a request. */
  authenticator: Pick<Authenticator, "sessionOf">;
  /** AP-05 CSRF check of a cookie request (a no-op for bearer). */
  csrf: (request: FastifyRequest) => Promise<void>;
}

function send(reply: FastifyReply, response: HandlerResponse): FastifyReply {
  void reply.code(response.status);
  for (const [name, value] of Object.entries(response.headers)) void reply.header(name, value);
  void reply.header("cache-control", "no-store, no-transform");
  return reply.send(JSON.stringify(response.body));
}

function admitted(principal: Principal): boolean {
  return principal.loginBlocked !== true && !(principal.authLevel === 1 && principal.multiFactorRequired === true);
}

function callerOf(principal: Principal, via: Caller["via"]): Caller {
  return { userId: principal.userId, roles: principal.roles, actor: toActor(principal), sessionId: principal.sessionId, staff: isStaff(principal), via };
}

/** One SSE event of the contract: `event:` the type, one `data:` line. */
export function sseFrame(event: AssistantEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** The SSE response of an open turn. */
function sinkOf(reply: FastifyReply): TurnSink {
  const raw = reply.raw;
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value !== undefined) headers[name] = typeof value === "number" ? String(value) : value;
  }
  reply.hijack();
  raw.writeHead(200, {
    ...headers,
    "content-type": "text/event-stream; charset=utf-8",
    // no-transform: a compressing proxy would buffer the stream.
    "cache-control": "no-store, no-transform",
  });
  let ended = false;
  return {
    event: (event) => {
      if (!ended) raw.write(sseFrame(event));
    },
    end: () => {
      if (ended) return;
      ended = true;
      raw.end();
    },
    onClose: (listener) => {
      raw.on("close", () => {
        const early = !ended;
        ended = true;
        if (early) listener();
      });
    },
  };
}

export function registerAssistantRoutes(scope: FastifyInstance, options: AssistantRouteOptions): void {
  const { assistant, authenticator, csrf } = options;
  scope.route({
    method: "POST",
    url: "/workspaces/:ws/assistant/turns",
    compress: false,
    handler: async (request, reply) => {
      const found = await authenticator.sessionOf(request);
      if (found === null) return send(reply, unauthenticated());
      if (!admitted(found.principal)) return send(reply, forbidden("Sign-in incomplete or blocked"));
      await csrf(request);
      const ws = workspaceIdOf((request.params as Record<string, string>)["ws"]);
      if (ws === null) return send(reply, notFound());
      const response = await assistant.handleTurn(callerOf(found.principal, found.kind), ws, request.body, () => sinkOf(reply));
      return response === null ? reply : send(reply, response);
    },
  });
}
