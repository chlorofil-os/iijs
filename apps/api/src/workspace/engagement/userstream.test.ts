// WS-05 engagement: the per-user stream (contract userStream and createUserStreamTicket, asyncapi
// channel userStream; userevents.ts, userstream.ts, OQ-87). Every inbox and watch change is one event
// of its user's feed; `GET /me/stream` follows the feed from the head, replays after a position it
// issued, answers any other position with one `user.reset`, pings, re-checks the session and takes
// user-stream tickets only. Two stream services over one in-memory repository stand for two nodes
// over one database; the reply is a stand-in, as in WS-03's tests.
import { EventEmitter } from "node:events";
import type { FastifyReply } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Principal } from "../../platform/authz/index.js";
import type { HandlerRequest } from "../http.js";
import { createInMemoryStreamTickets } from "../stream/index.js";
import type { StreamTickets } from "../stream/index.js";
import { ADA, CHILD, GRACE, WS, caller, setup } from "./harness.js";
import type { Harness } from "./harness.js";
import { createUserStreamService } from "./index.js";
import type { UserStreamOptions, UserStreamService } from "./index.js";

const SESSION = { via: "cookie" } as const;
const FAST = { pollMs: 5, heartbeatMs: 10_000, revalidateMs: 10_000, maxMs: 10_000 };
const grace: Principal = { userId: GRACE, roles: ["agent"], sessionId: "s-grace", authLevel: 1 };

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: {}, query: {}, headers: {}, ...part };
}

class Wire extends EventEmitter {
  status = 0;
  headers: Record<string, unknown> = {};
  text = "";
  ended = false;
  writeHead(status: number, headers: Record<string, unknown>): void {
    this.status = status;
    this.headers = headers;
  }
  write(chunk: string): boolean {
    this.text += chunk;
    return true;
  }
  end(): void {
    this.ended = true;
    this.emit("close");
  }
  events(): { id: string; event: string; data: Record<string, unknown> }[] {
    return this.text
      .split("\n\n")
      .filter((block) => block.startsWith("id: "))
      .map((block) => {
        const field = (name: string) => block.split("\n").find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2) ?? "";
        return { id: field("id"), event: field("event"), data: JSON.parse(field("data")) as Record<string, unknown> };
      });
  }
}

function replyOn(wire: Wire): FastifyReply {
  return { raw: wire, hijack() {}, getHeaders: () => ({ "x-request-id": "req-1" }) } as unknown as FastifyReply;
}

async function until(condition: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const services: UserStreamService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.closeAll();
});

function node(h: Harness, extra: Partial<UserStreamOptions> = {}): UserStreamService {
  const service = createUserStreamService({ repository: h.repository, revalidate: async () => grace, tickets: createInMemoryStreamTickets(), timings: FAST, ...extra });
  services.push(service);
  return service;
}

/** Grace gets one notification from Ada (the fan-out job writes her inbox). */
async function notifyGrace(h: Harness, text: string): Promise<string> {
  const posted = await h.engagement.handlers.createNotification(
    request({ params: { ws: WS }, body: { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text }, caller: caller(ADA) }),
  );
  expect(posted.status).toBe(201);
  await h.jobs.drainAll();
  const listed = await h.engagement.handlers.listNotifications(request({ caller: caller(GRACE) }));
  return String((listed.body as { items: { id: string }[] }).items[0]?.id);
}

describe("the user's feed", () => {
  it("holds one event per inbox and watch change, in order, for its user only", async () => {
    const h = await setup();
    const id = await notifyGrace(h, "Renewal due");
    await h.engagement.handlers.markNotificationsRead(request({ body: { ids: [id] }, caller: caller(GRACE) }));
    await h.engagement.handlers.deleteNotification(request({ params: { notificationId: id }, caller: caller(GRACE) }));
    const watch = await h.engagement.handlers.putWatch(request({ body: { workspaceId: WS, cardId: CHILD, subtree: false }, caller: caller(GRACE) }));
    await h.engagement.handlers.putWatch(request({ body: { workspaceId: WS, cardId: CHILD, subtree: true }, caller: caller(GRACE) }));
    const watchId = (watch.body as { id: string }).id;
    await h.engagement.handlers.deleteWatch(request({ params: { watchId }, caller: caller(GRACE) }));

    const mine = h.repository.state.userEvents.filter((e) => e.userId === GRACE);
    expect(mine.map((e) => e.type)).toEqual(["notification.created", "notification.read", "notification.deleted", "watch.changed", "watch.changed", "watch.deleted"]);
    expect(mine[0]?.data).toMatchObject({ id, kind: "reminder", text: "Renewal due", workspaceId: WS, actor: { id: ADA } });
    expect(mine[1]?.data).toMatchObject({ ids: [id] });
    expect(mine[2]?.data).toEqual({ id });
    expect(mine[4]?.data).toMatchObject({ id: watchId, subtree: true });
    expect(mine[5]?.data).toEqual({ id: watchId, workspaceId: WS });
    expect(h.repository.state.userEvents.some((e) => e.userId === ADA)).toBe(false);
  });

  it("is removed with the user's data", async () => {
    const h = await setup();
    await notifyGrace(h, "Renewal due");
    await h.repository.run(null, (tx) => tx.removeUserData(GRACE));
    expect(h.repository.state.userEvents).toEqual([]);
  });
});

describe("GET /me/stream", () => {
  it("follows the feed from the head: an event written on another node reaches the open stream", async () => {
    const h = await setup();
    await notifyGrace(h, "Before the stream");
    const wire = new Wire();
    node(h).openStream(grace, null, replyOn(wire), SESSION);
    await until(() => wire.text.includes(": open"));
    expect(wire.status).toBe(200);
    expect(wire.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wire.events()).toEqual([]);

    const id = await notifyGrace(h, "While streaming");
    await until(() => wire.events().length === 1);
    const [event] = wire.events();
    expect(event?.event).toBe("notification.created");
    expect(event?.data).toMatchObject({ specversion: "1.0", source: "/me", type: "notification.created", id: event?.id, data: { id, text: "While streaming" } });
  });

  it("replays every event after the position it issued, then follows", async () => {
    const h = await setup();
    await notifyGrace(h, "One");
    const position = h.repository.state.userEvents.at(-1)?.id ?? "";
    await notifyGrace(h, "Two");
    await notifyGrace(h, "Three");
    const wire = new Wire();
    node(h).openStream(grace, position, replyOn(wire), SESSION);
    await until(() => wire.events().length === 2);
    expect(wire.events().map((e) => (e.data["data"] as { text: string }).text)).toEqual(["Two", "Three"]);
  });

  it.each([["not a position", "abc"], ["ahead of the feed", "999999"], ["another user's event", "ADA"]])(
    "answers %s with one user.reset at the head, then follows",
    async (_why, given) => {
      const h = await setup();
      await notifyGrace(h, "Old");
      await h.engagement.handlers.putWatch(request({ body: { workspaceId: WS, cardId: CHILD, subtree: false }, caller: caller(ADA) }));
      const adaEvent = h.repository.state.userEvents.find((e) => e.userId === ADA)?.id ?? "";
      const head = h.repository.state.userEvents.filter((e) => e.userId === GRACE).at(-1)?.id ?? "";
      const wire = new Wire();
      node(h).openStream(grace, given === "ADA" ? adaEvent : given, replyOn(wire), SESSION);
      await until(() => wire.events().length === 1);
      expect(wire.events()[0]).toMatchObject({ id: head, event: "user.reset", data: { type: "user.reset", data: { reason: "unknown-position" } } });
      await notifyGrace(h, "New");
      await until(() => wire.events().length === 2);
      expect((wire.events()[1]?.data["data"] as { text: string }).text).toBe("New");
    },
  );

  it("ends when the session is no longer live, and sends a heartbeat", async () => {
    const h = await setup();
    let live = true;
    const wire = new Wire();
    node(h, { revalidate: async () => (live ? grace : null), timings: { ...FAST, revalidateMs: 10, heartbeatMs: 10 } }).openStream(grace, null, replyOn(wire), SESSION);
    await until(() => wire.text.includes(": ping"));
    live = false;
    await until(() => wire.ended);
  });

  it("takes a user-stream ticket once, and never a workspace stream ticket", async () => {
    const h = await setup();
    const tickets: StreamTickets = createInMemoryStreamTickets();
    const service = node(h, { tickets });
    const { ticket } = await service.issueStreamTicket(grace);
    expect(await service.redeemStreamTicket(ticket)).toMatchObject({ userId: GRACE });
    expect(await service.redeemStreamTicket(ticket)).toBeNull();
    const workspaceTicket = await tickets.issue({ ws: WS, sessionId: grace.sessionId, userId: GRACE });
    expect(await service.redeemStreamTicket(workspaceTicket.ticket)).toBeNull();
  });
});
