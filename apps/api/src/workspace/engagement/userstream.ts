// WS-05 engagement: the per-user stream (contract operations userStream and createUserStreamTicket,
// framing in the framework's asyncapi.yaml channel userStream; OQ-87). Built as WS-03's workspace
// stream is: the same SSE framing, tickets in the table every node shares, a poll of the shared
// feed, a heartbeat, a session re-check and a longest stream.
//
//  - GET /me/stream: the events of the caller's feed (userevents.ts, migration 0055), `id:` = the
//    position, `event:` = the CloudEvents type, `data:` = the CloudEvent (source `/me`). With
//    `Last-Event-ID` (or `lastEventId`; the header wins) it replays every event after it, then
//    follows; without one it starts at the head. A position it cannot replay from (not one it
//    issued, another user's, older than the 7 days kept) gives one `user.reset`
//    (`unknown-position`, its id the head), and the stream continues from the head.
//  - POST /me/stream-ticket: a single-use ticket (WS-03 store, no workspace) for EventSource
//    clients that authenticate by bearer token.
//  - The session is re-validated by id every REVALIDATE_SECONDS without sliding its idle expiry;
//    a revoked or expired session, or a blocked login, ends the stream. `: ping` every
//    HEARTBEAT_SECONDS; the stream ends after STREAM_MAX_SECONDS and the client reconnects.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Principal } from "../../platform/authz/index.js";
import { toActor } from "../../platform/authz/index.js";
import type { Authenticator } from "../../iam/sessions/index.js";
import { forbidden, json, unauthenticated } from "../http.js";
import type { HandlerResponse } from "../http.js";
import { HEARTBEAT_SECONDS, POLL_MILLISECONDS, REVALIDATE_SECONDS, STREAM_MAX_SECONDS, admitted, frame } from "../stream/index.js";
import type { StreamSession, StreamTickets, StreamTimings } from "../stream/index.js";
import type { EngagementRepository, UserEventRow } from "./types.js";

/** Events one poll reads at most. */
const PAGE = 200;
/** A position this server issues: a decimal event id (0 for an empty feed). */
const POSITION = /^(0|[1-9][0-9]{0,17})$/;

export interface UserStreamOptions {
  repository: EngagementRepository;
  /** IAM-04 `principalOfSession`: the principal of the session now, without sliding its idle expiry. */
  revalidate: (sessionId: string) => Promise<Principal | null>;
  tickets: StreamTickets;
  timings?: Partial<StreamTimings> | undefined;
  now?: (() => Date) | undefined;
}

export interface UserStreamService {
  /** Takes over `reply` and streams the caller's feed after `position` (null: from the head; any string the client sent). */
  openStream(principal: Principal, position: string | null, reply: FastifyReply, session: StreamSession): void;
  issueStreamTicket(principal: Principal): Promise<{ ticket: string; expiresAt: string }>;
  /** Spends a user-stream ticket: the principal of its session now, or null. */
  redeemStreamTicket(ticket: string): Promise<Principal | null>;
  /** Ends every open stream of this node (AP-00 stop). */
  closeAll(): void;
}

/** The CloudEvent of a user stream event. */
export function userCloudEvent(id: string, type: string, data: unknown, time: string): Record<string, unknown> {
  return { specversion: "1.0", id, source: "/me", type, time, datacontenttype: "application/json", data };
}

function headersOf(reply: FastifyReply): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value === undefined) continue;
    out[name] = typeof value === "number" ? String(value) : value;
  }
  return out;
}

export function createUserStreamService(options: UserStreamOptions): UserStreamService {
  const { repository, revalidate, tickets } = options;
  const now = options.now ?? (() => new Date());
  const timings: StreamTimings = {
    heartbeatMs: HEARTBEAT_SECONDS * 1000,
    maxMs: STREAM_MAX_SECONDS * 1000,
    revalidateMs: REVALIDATE_SECONDS * 1000,
    pollMs: POLL_MILLISECONDS,
    ...options.timings,
  };
  const open = new Set<() => void>();

  function openStream(principal: Principal, position: string | null, reply: FastifyReply, _session: StreamSession): void {
    const userId = principal.userId;
    const feed = repository.as(toActor(principal));
    let checkpoint: string | null = null;
    let ended = false;
    const running = new Set<"feed" | "session">();
    const timers: NodeJS.Timeout[] = [];
    const raw = reply.raw;

    reply.hijack();
    raw.writeHead(200, { ...headersOf(reply), "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform" });

    function write(chunk: string): void {
      if (!ended) raw.write(chunk);
    }

    function end(): void {
      if (ended) return;
      ended = true;
      for (const timer of timers) clearInterval(timer);
      open.delete(end);
      raw.end();
    }

    function send(event: UserEventRow): void {
      write(frame(event.id, event.type, userCloudEvent(event.id, event.type, event.data, event.at)));
    }

    async function catchUp(): Promise<void> {
      for (;;) {
        if (ended || checkpoint === null) return;
        const after = checkpoint;
        const page = await feed.run(null, (tx) => tx.userEventsAfter(userId, after, PAGE));
        if (ended) return;
        for (const event of page) send(event);
        const last = page.at(-1);
        if (last !== undefined) checkpoint = last.id;
        if (page.length < PAGE) return;
      }
    }

    function serial(kind: "feed" | "session", step: () => Promise<void>): void {
      if (running.has(kind) || ended) return;
      running.add(kind);
      void step().then(
        () => { running.delete(kind); },
        () => { running.delete(kind); end(); },
      );
    }

    async function recheck(): Promise<void> {
      const current = await revalidate(principal.sessionId);
      if (current === null || current.sessionId !== principal.sessionId || current.userId !== userId || !admitted(current)) end();
    }

    open.add(end);
    raw.on("close", end);
    write(": open\n\n");
    timers.push(
      setInterval(() => write(": ping\n\n"), timings.heartbeatMs),
      setInterval(() => serial("feed", catchUp), timings.pollMs),
      setInterval(() => serial("session", recheck), timings.revalidateMs),
    );
    timers.push(setTimeout(end, timings.maxMs));

    serial("feed", async () => {
      const start = await feed.run(null, async (tx) => {
        const head = await tx.userEventHead(userId);
        if (position === null) return { head, replay: false };
        const kept = POSITION.test(position) && BigInt(position) <= BigInt(head) && (await tx.userEventKept(userId, position));
        return { head, replay: kept };
      });
      if (position === null) {
        checkpoint = start.head;
        return;
      }
      if (!start.replay) {
        write(frame(start.head, "user.reset", userCloudEvent(start.head, "user.reset", { reason: "unknown-position" }, now().toISOString())));
        checkpoint = start.head;
        return;
      }
      checkpoint = position;
      await catchUp();
    });
  }

  return {
    openStream,

    issueStreamTicket: (principal) => tickets.issue({ ws: null, sessionId: principal.sessionId, userId: principal.userId }),

    async redeemStreamTicket(ticket) {
      const grant = await tickets.redeem(ticket, null);
      if (grant === null) return null;
      const current = await revalidate(grant.sessionId);
      if (current === null || current.sessionId !== grant.sessionId || current.userId !== grant.userId) return null;
      return current;
    },

    closeAll() {
      for (const end of [...open]) end();
    },
  };
}

export interface UserStreamRouteOptions {
  stream: UserStreamService;
  authenticator: Pick<Authenticator, "sessionWithoutActivity">;
  csrf: (request: FastifyRequest) => Promise<void>;
}

function sendProblem(reply: FastifyReply, response: HandlerResponse): FastifyReply {
  void reply.code(response.status);
  for (const [name, value] of Object.entries(response.headers)) void reply.header(name, value);
  void reply.header("cache-control", "no-store, no-transform");
  return reply.send(JSON.stringify(response.body));
}

/** Registers `GET /me/stream` and `POST /me/stream-ticket` on the contract scope (AP-00). */
export function registerUserStreamRoutes(scope: FastifyInstance, options: UserStreamRouteOptions): void {
  const { stream, authenticator, csrf } = options;

  scope.route({
    method: "GET",
    url: "/me/stream",
    compress: false,
    handler: async (request, reply) => {
      const query = new URL(request.url, "http://localhost").searchParams;
      const ticket = query.get("ticket");
      let principal: Principal;
      let session: StreamSession;
      if (ticket !== null) {
        const redeemed = await stream.redeemStreamTicket(ticket);
        if (redeemed === null) return sendProblem(reply, unauthenticated());
        principal = redeemed;
        session = { via: "ticket" };
      } else {
        const found = await authenticator.sessionWithoutActivity(request);
        if (found === null) return sendProblem(reply, unauthenticated());
        principal = found.principal;
        session = { via: found.kind };
      }
      if (!admitted(principal)) return sendProblem(reply, forbidden("Sign-in incomplete or blocked"));
      const header = request.headers["last-event-id"];
      const fromHeader = Array.isArray(header) ? header.join(", ") : header;
      const fromQuery = query.get("lastEventId");
      const position = fromHeader !== undefined && fromHeader !== "" ? fromHeader : fromQuery !== null && fromQuery !== "" ? fromQuery : null;
      stream.openStream(principal, position, reply, session);
      return reply;
    },
  });

  scope.route({
    method: "POST",
    url: "/me/stream-ticket",
    compress: false,
    handler: async (request, reply) => {
      const found = await authenticator.sessionWithoutActivity(request);
      if (found === null) return sendProblem(reply, unauthenticated());
      if (!admitted(found.principal)) return sendProblem(reply, forbidden("Sign-in incomplete or blocked"));
      await csrf(request);
      return sendProblem(reply, json(201, await stream.issueStreamTicket(found.principal)));
    },
  });
}
