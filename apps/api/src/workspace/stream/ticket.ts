// WS-03 stream: stream tickets (specs/19 "## WS-03" behaviour 1; contract operation
// createStreamTicket). EventSource cannot send an Authorization header, so a bearer client
// exchanges its token for a short-lived single-use ticket and opens the stream with `?ticket=`.
//
// The issue (POST …/stream-ticket) and the redeem (GET …/stream?ticket=) are two requests that
// may reach two different web processes, so the tickets live in the shared database
// (`workspace.stream_tickets`, migration 0048), never in the memory of one node (doc 20 §1
// principle 4, §2 "SSE at scale": no sticky sessions). Only the ticket's SHA-256 is stored.
// (confirm: storage. The HLD says WS-03 owns no tables and leaves the ticket storage open; a
// table of this unit is the smallest store every node shares.)
//
// A ticket names the workspace and the IAM-04 session it was issued under, not the credential:
// the redeem re-validates the session by id (behaviour 3), so no bearer token is kept anywhere.
// Redeeming deletes the row (DELETE … RETURNING), so of two concurrent redeems on two nodes
// exactly one gets it.
import { sql } from "kysely";
import { randomToken, sha256 } from "../../platform/crypto/index.js";
import type { Actor, Database } from "../../platform/db/index.js";

/**
 * How long a ticket may wait for its stream.
 * (confirm: no spec names a value; the framework's reference server uses 60 s.)
 */
export const STREAM_TICKET_SECONDS = 60;

/** The ticket store runs as the system actor only (RLS of 0048): the redeem precedes the principal. */
const SYSTEM: Actor = { kind: "system" };

/** A ticket as `randomToken` mints it (base64url); anything else is refused without a query. */
const TICKET = /^[A-Za-z0-9_-]{16,128}$/;

/** What a ticket is issued for, and what a redeemed ticket gives the stream. */
export interface TicketGrant {
  /** The workspace of an L3 stream; null for the WS-05 user stream (`GET /me/stream`, migration 0055). */
  readonly ws: string | null;
  /** The IAM-04 session the ticket was issued under; the stream re-validates it. */
  readonly sessionId: string;
  readonly userId: string;
}

export interface StreamTickets {
  /** A new single-use ticket for `grant.ws` (null: the user stream), valid for STREAM_TICKET_SECONDS. */
  issue(grant: TicketGrant): Promise<{ ticket: string; expiresAt: string }>;
  /**
   * The grant of `ticket` for workspace `ws` (null: the user stream), or null when it is unknown,
   * spent, expired or was issued for another stream. The ticket is spent by this call whatever the
   * answer.
   */
  redeem(ticket: string, ws: string | null): Promise<TicketGrant | null>;
}

/** ISO 8601 UTC with milliseconds (contract StreamTicket.expiresAt, format date-time). */
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** The ticket store every web node shares: `workspace.stream_tickets` through AP-02. */
export function createStreamTickets(db: Pick<Database, "withTransaction">): StreamTickets {
  return {
    async issue(grant) {
      const ticket = randomToken();
      const row = await db.withTransaction(SYSTEM, async (trx) => {
        await trx.deleteFrom("workspace.stream_tickets").where("expires_at", "<=", sql<string>`now()`).execute();
        return trx
          .insertInto("workspace.stream_tickets")
          .values({
            ticket_hash: sha256(ticket),
            workspace_id: grant.ws,
            session_id: grant.sessionId,
            user_id: grant.userId,
            expires_at: sql<string>`now() + make_interval(secs => ${STREAM_TICKET_SECONDS})`,
          })
          .returning(sql<string>`to_char(expires_at at time zone 'UTC', ${ISO_UTC})`.as("expires_at"))
          .executeTakeFirstOrThrow();
      });
      return { ticket, expiresAt: row.expires_at };
    },

    async redeem(ticket, ws) {
      if (!TICKET.test(ticket)) return null;
      const row = await db.withTransaction(SYSTEM, (trx) =>
        trx
          .deleteFrom("workspace.stream_tickets")
          .where("ticket_hash", "=", sha256(ticket))
          .returning(["workspace_id", "session_id", "user_id", sql<boolean>`expires_at > now()`.as("live")])
          .executeTakeFirst(),
      );
      if (row === undefined || !row.live || row.workspace_id !== ws) return null;
      return { ws, sessionId: row.session_id, userId: row.user_id };
    },
  };
}

/**
 * The same store in the memory of one process: for tests and a single-process development run
 * only, never for a deployment with more than one web process.
 */
export function createInMemoryStreamTickets(now: () => Date = () => new Date()): StreamTickets {
  const tickets = new Map<string, { grant: TicketGrant; until: number }>();

  function prune(at: number): void {
    for (const [hash, entry] of tickets) if (entry.until <= at) tickets.delete(hash);
  }

  return {
    async issue(grant) {
      const at = now().getTime();
      prune(at);
      const ticket = randomToken();
      const until = at + STREAM_TICKET_SECONDS * 1000;
      tickets.set(sha256(ticket), { grant: { ...grant }, until });
      return { ticket, expiresAt: new Date(until).toISOString() };
    },

    async redeem(ticket, ws) {
      const hash = sha256(ticket);
      const entry = tickets.get(hash);
      tickets.delete(hash);
      if (entry === undefined || entry.until <= now().getTime() || entry.grant.ws !== ws) return null;
      return entry.grant;
    },
  };
}
