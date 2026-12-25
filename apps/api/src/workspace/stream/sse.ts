// WS-03 stream: the L3 Server-Sent Events stream of workspace changes (specs/19 "## WS-03";
// contract operation syncStream, framing in the framework's asyncapi.yaml).
//
//  - Framing: one event per change, `id:` = the checkpoint after it (a valid pull checkpoint),
//    `event:` = the CloudEvents type, `data:` = the CloudEvent in structured JSON mode on one
//    line. A live card is `card.upserted`, a tombstone `card.deleted`.
//  - On open (behaviour 2): from `fromCheckpoint` the stream replays every change after it
//    through WS-02 `pull`, then follows the feed; without one it starts at the current head. A
//    checkpoint the feed cannot continue from (pull's 410: not issued here, ahead of the feed)
//    gives one `workspace.reset` and the stream continues from the head.
//  - Events for cards the caller cannot read are not sent (WS-02 `visibleChanges`, L4).
//  - Behaviour 3: the session is re-validated through IAM-04 every REVALIDATE_SECONDS, and the
//    caller's access with it; a revoked or expired session, or a lost grant, ends the stream.
//    The check is by session id and never slides the session's idle expiry (IAM-04
//    `principalOfSession`): an open stream is not user activity, so it does not keep an idle
//    session alive (doc 08 S3). A bearer stream is checked as a session, not by its 15-minute
//    access token, so it is not cut each time the client refreshes.
//  - Behaviour 4: a `: ping` comment every HEARTBEAT_SECONDS (the contract asks for at least
//    every 25 s). The stream ends after STREAM_MAX_SECONDS (contract limits.streamMaxSeconds);
//    the client reconnects with its last event id.
//  - Behaviour 5: the stream carries notices only; a client that misses events pulls.
//  - With feature `activity` (AP-00 gives the WS-05 `activity` port): each activity entry
//    recorded with the writes of a change the stream has reached is one `activity.appended`
//    after that page's changes, its `id` the checkpoint it is sent at (asyncapi: no card change
//    of its own), cut to the cards the caller can read and not sent when none is left. A resumed
//    stream replays the entries after its checkpoint as it replays the changes (OQ-87).
//
// The connection registry is in memory, per node. A change committed on any node reaches the
// streams of every node because each stream reads the shared change feed (the database).
// (confirm: specs/19 WS-02 behaviour 5 leaves "LISTEN/NOTIFY or polling" open. WS-02 sends a
// NOTIFY on CHANGE_CHANNEL at commit, but AP-02 offers no dedicated connection to LISTEN on and
// is the only unit that may touch a pool, so each stream polls the feed every
// POLL_MILLISECONDS; a LISTEN source would only shorten the wait, not change what is sent.)
import type { FastifyReply } from "fastify";
import { isStaff, toActor } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Caller } from "../http.js";
import { DOCUMENT_LIMITS, OWNER_VIEW, reaches } from "../store/index.js";
import type { AccessView, WorkspaceAccess, WorkspaceRepository } from "../store/index.js";
import { pull, visibleChanges } from "../sync/index.js";
import type { StreamTickets } from "./ticket.js";

/** Heartbeat comment interval. (confirm: the contract says "at least every 25 s"; 15 s as the reference server.) */
export const HEARTBEAT_SECONDS = 15;
/** The longest a stream stays open (declared as limits.streamMaxSeconds). (confirm: no spec names a value.) */
export const STREAM_MAX_SECONDS = 300;
/** Session and access re-validation interval (behaviour 3). (confirm: no spec names a value.) */
export const REVALIDATE_SECONDS = 60;
/** How often an open stream reads the change feed. (confirm: no spec names a value.) */
export const POLL_MILLISECONDS = 1000;

/**
 * The resume position of a `Last-Event-ID` / `lastEventId` this server did not issue (not a
 * decimal checkpoint): the stream answers it with `workspace.reset`.
 */
export const UNKNOWN_CHECKPOINT = -1n;

/** How the stream request authenticated; the session itself is `principal.sessionId`. */
export interface StreamSession {
  readonly via: "cookie" | "bearer" | "ticket";
}

export interface StreamTimings {
  heartbeatMs: number;
  maxMs: number;
  revalidateMs: number;
  pollMs: number;
}

/**
 * WS-05 activity for the stream: the contract ActivityEntry of each entry whose writes reached a
 * change sequence after `after` and at most `upTo`, oldest first, as `caller` (with `view`) may
 * read it (dropped when nothing of it is left).
 */
export type StreamActivity = (input: {
  caller: Caller;
  repository: WorkspaceRepository;
  view: AccessView;
  ws: string;
  after: string;
  upTo: string;
}) => Promise<Record<string, unknown>[]>;

export interface StreamOptions {
  repository: WorkspaceRepository;
  /** WS-05 activity entries as `activity.appended` (feature activity); without it none is sent. */
  activity?: StreamActivity | undefined;
  /** What a caller holds (WS-07, WS-04); without it every caller is an owner. */
  access?: WorkspaceAccess | undefined;
  /**
   * IAM-04: the principal of the session now (`Authenticator.principalOfSession`), null when
   * the session is revoked, expired or the user is no longer active. Must not slide the idle
   * expiry.
   */
  revalidate: (sessionId: string) => Promise<Principal | null>;
  /** The ticket store every node shares (`createStreamTickets`). */
  tickets: StreamTickets;
  /** Overrides of the intervals (tests). */
  timings?: Partial<StreamTimings> | undefined;
  now?: (() => Date) | undefined;
}

export interface StreamService {
  /**
   * Whether `principal` may stream workspace `ws`: it exists and the caller reaches it. The
   * route answers 404 otherwise (the same answer for an unknown workspace and no access).
   */
  canStream(principal: Principal, ws: string): Promise<boolean>;
  /**
   * Takes over `reply` and streams the changes of `ws` after `fromCheckpoint` (null: from the
   * head). The caller has checked `canStream` first.
   */
  openStream(principal: Principal, ws: string, fromCheckpoint: bigint | null, reply: FastifyReply, session: StreamSession): void;
  /** A single-use ticket that opens one stream of `ws` as `principal` (contract StreamTicket). */
  issueStreamTicket(principal: Principal, ws: string): Promise<{ ticket: string; expiresAt: string }>;
  /**
   * Spends a ticket (on any node): the principal of its session now, or null when the ticket is
   * unknown, spent, expired or for another workspace, or its session is no longer live.
   */
  redeemStreamTicket(ticket: string, ws: string): Promise<Principal | null>;
  /** Ends every open stream of this node (AP-00 stop: open streams would hold the listener). */
  closeAll(): void;
}

/** The workspace caller a principal is (as AP-00 builds it for the other contract routes). */
function callerOf(principal: Principal, via: StreamSession["via"]): Caller {
  return {
    userId: principal.userId,
    roles: principal.roles,
    actor: toActor(principal),
    sessionId: principal.sessionId,
    staff: isStaff(principal),
    via,
  };
}

/** A principal that may use the contract surface (the checks of the other contract routes). */
export function admitted(principal: Principal): boolean {
  return principal.loginBlocked !== true && !(principal.authLevel === 1 && principal.multiFactorRequired === true);
}

/** One SSE event: `id`, `event`, one `data` line. */
export function frame(id: string, type: string, event: unknown): string {
  return `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** The CloudEvent of a workspace stream event. */
export function cloudEvent(ws: string, id: string, type: string, data: unknown, time: string, subject?: string): Record<string, unknown> {
  return {
    specversion: "1.0",
    id,
    source: `/workspaces/${ws}`,
    type,
    ...(subject === undefined ? {} : { subject }),
    time,
    datacontenttype: "application/json",
    data,
  };
}

/** Response headers set before the handler (AP-05 request id, security headers), as strings. */
function headersOf(reply: FastifyReply): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(reply.getHeaders())) {
    if (value === undefined) continue;
    out[name] = typeof value === "number" ? String(value) : value;
  }
  return out;
}

export function createStreamService(options: StreamOptions): StreamService {
  const { repository, access, revalidate, tickets, activity } = options;
  const now = options.now ?? (() => new Date());
  const timings: StreamTimings = {
    heartbeatMs: HEARTBEAT_SECONDS * 1000,
    maxMs: STREAM_MAX_SECONDS * 1000,
    revalidateMs: REVALIDATE_SECONDS * 1000,
    pollMs: POLL_MILLISECONDS,
    ...options.timings,
  };
  /** The open streams of this node: their end functions. */
  const open = new Set<() => void>();

  async function viewFor(caller: Caller, ws: string): Promise<AccessView> {
    return access === undefined ? OWNER_VIEW : access.view(caller, ws);
  }

  /** The head of the feed and the document rev, null when the workspace does not exist. */
  async function headOf(repo: WorkspaceRepository, ws: string): Promise<{ sequence: string; rev: string } | null> {
    return repo.transact(ws, { write: false }, async (tx) => ({ sequence: tx.sequence, rev: tx.documentRev }));
  }

  async function canStream(principal: Principal, ws: string): Promise<boolean> {
    // How the caller authenticated does not change what it holds.
    const caller = callerOf(principal, "cookie");
    if (!reaches(await viewFor(caller, ws))) return false;
    return (await headOf(repository.as(caller.actor), ws)) !== null;
  }

  function openStream(principal: Principal, ws: string, fromCheckpoint: bigint | null, reply: FastifyReply, session: StreamSession): void {
    let caller = callerOf(principal, session.via);
    let repo = repository.as(caller.actor);
    let view: AccessView | null = null;
    let checkpoint: string | null = null;
    let ended = false;
    /** The steps running now: one feed read and one re-validation at a time. */
    const running = new Set<"feed" | "session">();
    const timers: NodeJS.Timeout[] = [];
    const raw = reply.raw;

    reply.hijack();
    raw.writeHead(200, {
      ...headersOf(reply),
      "content-type": "text/event-stream; charset=utf-8",
      // no-transform: a compressing proxy would buffer the stream.
      "cache-control": "no-store, no-transform",
    });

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

    /** `workspace.reset` at the head, then the stream follows from there. */
    async function reset(): Promise<void> {
      const head = await headOf(repo, ws);
      if (head === null) return end();
      write(frame(head.sequence, "workspace.reset", cloudEvent(ws, head.sequence, "workspace.reset", { reason: "retention", rev: head.rev }, now().toISOString())));
      checkpoint = head.sequence;
    }

    /** Sends every change after the checkpoint the caller may read; moves the checkpoint past all. */
    async function catchUp(): Promise<void> {
      if (checkpoint === null) return;
      for (;;) {
        if (ended) return;
        view ??= await viewFor(caller, ws);
        const visible = await visibleChanges(repo, ws, view);
        const page = await pull(repo, ws, checkpoint, DOCUMENT_LIMITS.maxPullLimit, visible);
        if (ended) return;
        if (page === "missing") return end();
        if (page === "expired") return reset();
        for (const record of page.changes) {
          const id = String(record["rev"]);
          const type = record["deleted"] === true ? "card.deleted" : "card.upserted";
          const updatedAt = record["updatedAt"];
          const time = typeof updatedAt === "string" ? updatedAt : now().toISOString();
          write(frame(id, type, cloudEvent(ws, id, type, record, time, String(record["id"]))));
        }
        if (activity !== undefined && page.checkpoint !== checkpoint) {
          const entries = await activity({ caller, repository: repo, view, ws, after: checkpoint, upTo: page.checkpoint });
          if (ended) return;
          for (const entry of entries) {
            const at = entry["at"];
            const time = typeof at === "string" ? at : now().toISOString();
            write(frame(page.checkpoint, "activity.appended", cloudEvent(ws, page.checkpoint, "activity.appended", entry, time)));
          }
        }
        checkpoint = page.checkpoint;
        if (!page.hasMore) return;
      }
    }

    /** Runs `step` unless a step of the same kind is running; a failure ends the stream. */
    function serial(kind: "feed" | "session", step: () => Promise<void>): void {
      if (running.has(kind) || ended) return;
      running.add(kind);
      void step().then(
        () => { running.delete(kind); },
        () => { running.delete(kind); end(); },
      );
    }

    /** Behaviour 3: the same session, still live and admitted, still reaching the workspace. */
    async function recheck(): Promise<void> {
      const current = await revalidate(principal.sessionId);
      if (current === null || current.sessionId !== principal.sessionId || current.userId !== principal.userId || !admitted(current)) {
        return end();
      }
      caller = callerOf(current, session.via);
      repo = repository.as(caller.actor);
      const fresh = await viewFor(caller, ws);
      // (confirm: the HLD says the stream "ends with a close event" when the grant is revoked;
      // the contract defines no such event type, so the response simply ends and the client's
      // reconnect is answered 404.)
      if (!reaches(fresh)) return end();
      view = fresh;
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
      if (fromCheckpoint === null) {
        const head = await headOf(repo, ws);
        if (head === null) return end();
        checkpoint = head.sequence;
        return;
      }
      checkpoint = String(fromCheckpoint);
      await catchUp();
    });
  }

  return {
    canStream,
    openStream,

    async issueStreamTicket(principal, ws) {
      return tickets.issue({ ws, sessionId: principal.sessionId, userId: principal.userId });
    },

    async redeemStreamTicket(ticket, ws) {
      const grant = await tickets.redeem(ticket, ws);
      if (grant === null) return null;
      // The ticket was issued up to STREAM_TICKET_SECONDS ago: its session is checked now.
      const current = await revalidate(grant.sessionId);
      if (current === null || current.sessionId !== grant.sessionId || current.userId !== grant.userId) return null;
      return current;
    },

    closeAll() {
      for (const end of [...open]) end();
    },
  };
}
