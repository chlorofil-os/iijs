// WS-03 stream: the L3 routes of the ChloroFilOS contract (operations syncStream and
// createStreamTicket, `@chlorofil-os/core` dist/contract/openapi.d.ts), registered by AP-00 in
// the encapsulated contract scope (wiring/contract.ts), so the scope's error handler answers a
// CSRF failure. Unlike the other WS handlers these know Fastify: a stream takes over the reply.
//
//  - GET  /workspaces/{ws}/sync/stream: a cookie session (or a bearer header from a client that
//    can send one) authenticates directly; `?ticket=` from an EventSource of a bearer client
//    (behaviour 1). Resume with `Last-Event-ID` or `lastEventId`; the header wins.
//  - POST /workspaces/{ws}/sync/stream-ticket: 201 StreamTicket for the caller's session.
// Both routes authenticate with IAM-04 `sessionWithoutActivity`: a stream open, and each
// automatic EventSource reconnect after STREAM_MAX_SECONDS, is not user activity, so it never
// slides a cookie session's idle expiry (doc 08 S3).
// Errors are contract problems: 401 without a session or with a missing, spent or expired
// ticket, 403 for a blocked login or a missing second factor, 404 for an unknown workspace and
// for one the caller does not reach.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Principal } from "../../platform/authz/index.js";
import type { Authenticator } from "../../iam/sessions/index.js";
import { forbidden, json, notFound, unauthenticated, workspaceIdOf } from "../http.js";
import type { HandlerResponse } from "../http.js";
import { UNKNOWN_CHECKPOINT, admitted } from "./sse.js";
import type { StreamService, StreamSession } from "./sse.js";

export interface StreamRouteOptions {
  stream: StreamService;
  /** IAM-04: the session of a request, without counting it as user activity. */
  authenticator: Pick<Authenticator, "sessionWithoutActivity">;
  /** AP-05 CSRF check of a cookie request (a no-op for bearer). */
  csrf: (request: FastifyRequest) => Promise<void>;
}

/** A checkpoint this server issues (decimal change sequence, as WS-02 pull). */
const CHECKPOINT = /^[0-9]{1,18}$/;

function send(reply: FastifyReply, response: HandlerResponse): FastifyReply {
  void reply.code(response.status);
  for (const [name, value] of Object.entries(response.headers)) void reply.header(name, value);
  void reply.header("cache-control", "no-store, no-transform");
  return reply.send(JSON.stringify(response.body));
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value.join(", ") : value;
}

function queryOf(request: FastifyRequest): URLSearchParams {
  return new URL(request.url, "http://localhost").searchParams;
}

/** The resume position: null without one, UNKNOWN_CHECKPOINT for one this server did not issue. */
export function resumeOf(lastEventIdHeader: string | undefined, lastEventIdQuery: string | null): bigint | null {
  const value = lastEventIdHeader !== undefined && lastEventIdHeader !== "" ? lastEventIdHeader : lastEventIdQuery;
  if (value === null || value === "") return null;
  return CHECKPOINT.test(value) ? BigInt(value) : UNKNOWN_CHECKPOINT;
}

/**
 * The `revalidate` port of the stream service from IAM-04: the session is looked up by id, so
 * its revocation, idle and absolute expiry and the user's status are checked as on any request,
 * but the lookup never slides the idle expiry (an open stream is not user activity).
 */
export function revalidateWith(authenticator: Pick<Authenticator, "principalOfSession">): (sessionId: string) => Promise<Principal | null> {
  return (sessionId) => authenticator.principalOfSession(sessionId);
}

/** Registers the two L3 routes on the contract scope. */
export function registerStreamRoutes(scope: FastifyInstance, options: StreamRouteOptions): void {
  const { stream, authenticator, csrf } = options;

  scope.route({
    method: "GET",
    url: "/workspaces/:ws/sync/stream",
    compress: false,
    handler: async (request, reply) => {
      const ws = workspaceIdOf((request.params as Record<string, string>)["ws"]);
      if (ws === null) return send(reply, notFound());
      const query = queryOf(request);
      const ticket = query.get("ticket");
      let principal: Principal;
      let session: StreamSession;
      if (ticket !== null) {
        const redeemed = await stream.redeemStreamTicket(ticket, ws);
        if (redeemed === null) return send(reply, unauthenticated());
        principal = redeemed;
        session = { via: "ticket" };
      } else {
        const found = await authenticator.sessionWithoutActivity(request);
        if (found === null) return send(reply, unauthenticated());
        principal = found.principal;
        session = { via: found.kind };
      }
      if (!admitted(principal)) return send(reply, forbidden("Sign-in incomplete or blocked"));
      if (!(await stream.canStream(principal, ws))) return send(reply, notFound());
      stream.openStream(principal, ws, resumeOf(header(request, "last-event-id"), query.get("lastEventId")), reply, session);
      return reply;
    },
  });

  scope.route({
    method: "POST",
    url: "/workspaces/:ws/sync/stream-ticket",
    compress: false,
    handler: async (request, reply) => {
      const found = await authenticator.sessionWithoutActivity(request);
      if (found === null) return send(reply, unauthenticated());
      if (!admitted(found.principal)) return send(reply, forbidden("Sign-in incomplete or blocked"));
      await csrf(request);
      const ws = workspaceIdOf((request.params as Record<string, string>)["ws"]);
      if (ws === null || !(await stream.canStream(found.principal, ws))) return send(reply, notFound());
      const issued = await stream.issueStreamTicket(found.principal, ws);
      return send(reply, json(201, issued));
    },
  });
}
