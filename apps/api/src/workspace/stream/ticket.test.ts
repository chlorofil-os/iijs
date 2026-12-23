// WS-03 stream: tickets are single use, short-lived and bound to their workspace (behaviour 1).
// The in-memory store (one process) is checked here; ticket.store.test.ts checks the database
// store every node shares.
import { describe, expect, it } from "vitest";
import { STREAM_TICKET_SECONDS, createInMemoryStreamTickets } from "./index.js";

const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const OTHER = "3f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const GRANT = { ws: WS, sessionId: "5a0c3b1e-2d4f-4a6b-8c9d-0e1f2a3b4c5d", userId: "11111111-1111-4111-8111-111111111111" };

describe("stream tickets (in memory)", () => {
  it("redeems a ticket once", async () => {
    const tickets = createInMemoryStreamTickets();
    const { ticket } = await tickets.issue(GRANT);
    expect(await tickets.redeem(ticket, WS)).toEqual(GRANT);
    expect(await tickets.redeem(ticket, WS)).toBeNull();
  });

  it("refuses an unknown ticket and one for another workspace, which is spent too", async () => {
    const tickets = createInMemoryStreamTickets();
    expect(await tickets.redeem("no-such-ticket", WS)).toBeNull();
    const { ticket } = await tickets.issue(GRANT);
    expect(await tickets.redeem(ticket, OTHER)).toBeNull();
    expect(await tickets.redeem(ticket, WS)).toBeNull();
  });

  it("expires after STREAM_TICKET_SECONDS", async () => {
    let at = Date.parse("2026-12-23T10:00:00Z");
    const tickets = createInMemoryStreamTickets(() => new Date(at));
    const { ticket, expiresAt } = await tickets.issue(GRANT);
    expect(expiresAt).toBe(new Date(at + STREAM_TICKET_SECONDS * 1000).toISOString());
    at += STREAM_TICKET_SECONDS * 1000;
    expect(await tickets.redeem(ticket, WS)).toBeNull();
  });

  it("issues a different ticket each time and keeps no credential in the grant", async () => {
    const tickets = createInMemoryStreamTickets();
    const first = await tickets.issue(GRANT);
    expect(first.ticket).not.toBe((await tickets.issue(GRANT)).ticket);
    expect(Object.keys((await tickets.redeem(first.ticket, WS)) ?? {}).sort()).toEqual(["sessionId", "userId", "ws"]);
  });
});
