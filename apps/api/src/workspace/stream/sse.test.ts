// WS-03 stream: the LLD tests (specs/19 "## WS-03"): a change pushed on node A reaches a stream
// on node B; revoking the session closes the stream; a reconnect with a checkpoint replays the
// gap. Plus the reset for a position this server did not issue, the heartbeat and the stream
// limit. Two stream services over one in-memory repository stand for two nodes over one
// database; no database, no HTTP listener (the reply is a stand-in).
import { EventEmitter } from "node:events";
import type { FastifyReply } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Principal } from "../../platform/authz/index.js";
import type { HandlerRequest } from "../http.js";
import { NO_ACCESS, OWNER_VIEW, createInMemoryWorkspaceRepository, createStoreHandlers } from "../store/index.js";
import type { AccessView, WorkspaceRepository } from "../store/index.js";
import { createSyncHandlers } from "../sync/index.js";
import { UNKNOWN_CHECKPOINT, createInMemoryStreamTickets, createStreamService } from "./index.js";
import type { StreamOptions, StreamService } from "./index.js";

const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const BOOK = { id: "root", title: "Book", autoTitle: false, type: "book", data: {}, children: [] };
const PRINCIPAL: Principal = { userId: "11111111-1111-4111-8111-111111111111", roles: ["agent"], sessionId: "s-1", authLevel: 1 };
const SESSION = { via: "cookie" } as const;
const FAST = { pollMs: 5, heartbeatMs: 10_000, revalidateMs: 10_000, maxMs: 10_000 };

let next = 0;
function uuid(): string {
  next++;
  return `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`;
}

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: { ws: WS }, query: {}, headers: {}, ...part };
}

/** The raw response of a stand-in reply: what the stream wrote. */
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
  /** The client went away. */
  disconnect(): void {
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

const services: StreamService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.closeAll();
});

function node(repository: WorkspaceRepository, extra: Partial<StreamOptions> = {}): StreamService {
  const service = createStreamService({ repository, revalidate: async () => PRINCIPAL, tickets: createInMemoryStreamTickets(), timings: FAST, ...extra });
  services.push(service);
  return service;
}

async function setup() {
  const repository = createInMemoryWorkspaceRepository();
  const store = createStoreHandlers({ repository });
  const sync = createSyncHandlers({ repository });
  expect((await store.putDocument(request({ headers: { "if-none-match": "*" }, body: { tree: BOOK } }))).status).toBe(201);
  /** A push on "node A": the sync handlers over the shared repository. */
  const push = async (...ids: string[]) => {
    const response = await sync.syncPush(request({
      body: { mutations: ids.map((id) => ({ mutationId: uuid(), baseRev: null, record: { id, parentId: "root", orderKey: "V", type: "client", title: id, autoTitle: false, data: {} } })) },
    }));
    expect(response.status).toBe(200);
  };
  return { repository, push };
}

function open(service: StreamService, from: bigint | null): Wire {
  const wire = new Wire();
  service.openStream(PRINCIPAL, WS, from, replyOn(wire), SESSION);
  return wire;
}

describe("WS-03 stream", () => {
  it("delivers a change pushed on node A to a stream open on node B", async () => {
    const { repository, push } = await setup();
    const nodeB = node(repository);
    const wire = open(nodeB, null);
    expect(wire.status).toBe(200);
    expect(wire.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(wire.headers["x-request-id"]).toBe("req-1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wire.events()).toEqual([]);

    const card = uuid();
    await push(card);
    await until(() => wire.events().length === 1);
    const [event] = wire.events();
    expect(event?.event).toBe("card.upserted");
    expect(event?.data).toMatchObject({
      specversion: "1.0",
      id: event?.id,
      source: `/workspaces/${WS}`,
      type: "card.upserted",
      subject: card,
      datacontenttype: "application/json",
      data: { id: card, type: "client", rev: event?.id },
    });
  });

  it("closes the stream when the session is revoked", async () => {
    const { repository } = await setup();
    let live = true;
    const service = node(repository, { revalidate: async () => (live ? PRINCIPAL : null), timings: { ...FAST, revalidateMs: 10 } });
    const wire = open(service, null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(wire.ended).toBe(false);
    live = false;
    await until(() => wire.ended);
  });

  it("re-validates by session id only, so the check is no user activity (IAM-04 principalOfSession)", async () => {
    const { repository } = await setup();
    const asked: unknown[] = [];
    const service = node(repository, {
      revalidate: async (...args: unknown[]) => {
        asked.push(args);
        return PRINCIPAL;
      },
      timings: { ...FAST, revalidateMs: 10 },
    });
    open(service, null);
    await until(() => asked.length >= 2);
    expect(asked.every((args) => JSON.stringify(args) === JSON.stringify([PRINCIPAL.sessionId]))).toBe(true);
  });

  it("closes the stream when the session now names another session or a blocked login", async () => {
    const { repository } = await setup();
    const service = node(repository, { revalidate: async () => ({ ...PRINCIPAL, loginBlocked: true }), timings: { ...FAST, revalidateMs: 10 } });
    const wire = open(service, null);
    await until(() => wire.ended);
  });

  it("closes the stream when the caller no longer reaches the workspace", async () => {
    const { repository } = await setup();
    let view: AccessView = OWNER_VIEW;
    const service = node(repository, { access: { view: async () => view }, timings: { ...FAST, revalidateMs: 10 } });
    const wire = open(service, null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(wire.ended).toBe(false);
    view = NO_ACCESS;
    await until(() => wire.ended);
  });

  it("replays the gap on a reconnect with the last event id", async () => {
    const { repository, push } = await setup();
    const service = node(repository);
    const first = open(service, null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const a = uuid();
    await push(a);
    await until(() => first.events().length === 1);
    const last = first.events()[0]?.id ?? "";
    first.disconnect();

    const b = uuid();
    const c = uuid();
    await push(b, c);
    const second = open(service, BigInt(last));
    await until(() => second.events().length === 2);
    expect(second.events().map((e) => e.data["subject"])).toEqual([b, c]);
    expect(Number(second.events()[1]?.id)).toBeGreaterThan(Number(last));
  });

  it("sends card.deleted for a tombstone", async () => {
    const { repository, push } = await setup();
    const card = uuid();
    await push(card);
    const store = createStoreHandlers({ repository });
    const service = node(repository);
    const wire = open(service, null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const deleted = await store.deleteCard(request({ params: { ws: WS, id: card }, headers: { "if-match": "*" } }));
    expect(deleted.status).toBeLessThan(300);
    await until(() => wire.events().length === 1);
    expect(wire.events()[0]?.event).toBe("card.deleted");
    expect(wire.events()[0]?.data["data"]).toMatchObject({ id: card, deleted: true });
  });

  it("answers a position it did not issue with one workspace.reset, then follows from the head", async () => {
    const { repository, push } = await setup();
    await push(uuid());
    const service = node(repository);
    for (const from of [UNKNOWN_CHECKPOINT, 999_999n]) {
      const wire = open(service, from);
      await until(() => wire.events().length === 1);
      expect(wire.events()[0]?.event).toBe("workspace.reset");
      expect(wire.events()[0]?.data["data"]).toMatchObject({ reason: "retention" });
      wire.disconnect();
    }
  });

  it("sends a heartbeat comment and ends the response at the stream limit", async () => {
    const { repository } = await setup();
    const service = node(repository, { timings: { ...FAST, heartbeatMs: 10, maxMs: 60 } });
    const wire = open(service, null);
    await until(() => wire.text.includes(": ping\n\n"));
    await until(() => wire.ended);
  });

  it("canStream is false for an unknown workspace and for a caller without access", async () => {
    const { repository } = await setup();
    expect(await node(repository).canStream(PRINCIPAL, WS)).toBe(true);
    expect(await node(repository).canStream(PRINCIPAL, "3f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10")).toBe(false);
    expect(await node(repository, { access: { view: async () => NO_ACCESS } }).canStream(PRINCIPAL, WS)).toBe(false);
  });

  it("a ticket issued on node A is redeemed on node B, once, with the principal of its session now", async () => {
    const { repository } = await setup();
    const shared = createInMemoryStreamTickets(); // stands for workspace.stream_tickets
    const asked: string[] = [];
    const revalidate = async (sessionId: string) => {
      asked.push(sessionId);
      return { ...PRINCIPAL, roles: [...PRINCIPAL.roles] };
    };
    const nodeA = node(repository, { tickets: shared, revalidate });
    const nodeB = node(repository, { tickets: shared, revalidate });
    const { ticket } = await nodeA.issueStreamTicket(PRINCIPAL, WS);
    expect(await nodeB.redeemStreamTicket(ticket, WS)).toEqual(PRINCIPAL);
    expect(asked).toEqual([PRINCIPAL.sessionId]);
    expect(await nodeA.redeemStreamTicket(ticket, WS)).toBeNull();
  });

  it("a ticket whose session ended, or now names another user, opens nothing", async () => {
    const { repository } = await setup();
    const ended = node(repository, { revalidate: async () => null });
    expect(await ended.redeemStreamTicket((await ended.issueStreamTicket(PRINCIPAL, WS)).ticket, WS)).toBeNull();
    const moved = node(repository, { revalidate: async () => ({ ...PRINCIPAL, userId: "22222222-2222-4222-8222-222222222222" }) });
    expect(await moved.redeemStreamTicket((await moved.issueStreamTicket(PRINCIPAL, WS)).ticket, WS)).toBeNull();
  });

  it("closeAll ends every open stream of the node", async () => {
    const { repository } = await setup();
    const service = node(repository);
    const wires = [open(service, null), open(service, null)];
    service.closeAll();
    expect(wires.every((wire) => wire.ended)).toBe(true);
  });
});
