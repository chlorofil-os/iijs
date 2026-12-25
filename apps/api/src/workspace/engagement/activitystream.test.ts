// WS-03 stream with WS-05 activity (asyncapi workspaceStream `activity.appended`, OQ-87): the
// entry a write records reaches an open stream after that write's changes, its id the checkpoint;
// a caller who holds a subtree only gets the entry cut to the cards it can read, and none for an
// entry left empty; a reconnect with the last event id replays the entries after it, and a
// stream opened at the head replays none. In the WS-03 stream style: the stream service over the
// in-memory repositories of harness.ts, a stand-in reply, no database, no HTTP listener.
import { EventEmitter } from "node:events";
import type { FastifyReply } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Principal } from "../../platform/authz/index.js";
import type { HandlerRequest } from "../http.js";
import type { WorkspaceAccess } from "../store/index.js";
import { createSyncHandlers } from "../sync/index.js";
import { createInMemoryStreamTickets, createStreamService } from "../stream/index.js";
import type { StreamService } from "../stream/index.js";
import { ADA, CHILD, GRACE, WS, caller, fixedAccess, onCards, setup, wholeWorkspace } from "./harness.js";
import type { Harness } from "./harness.js";

const PRINCIPAL: Principal = { userId: ADA, roles: ["agent"], sessionId: "s-1", authLevel: 1 };
const FAST = { pollMs: 5, heartbeatMs: 10_000, revalidateMs: 10_000, maxMs: 10_000 };

let next = 0;
function uuid(): string {
  next++;
  return `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`;
}

class Wire extends EventEmitter {
  text = "";
  ended = false;
  writeHead(): void {}
  write(chunk: string): boolean {
    this.text += chunk;
    return true;
  }
  end(): void {
    this.ended = true;
    this.emit("close");
  }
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
  of(type: string) {
    return this.events().filter((e) => e.event === type);
  }
}

function replyOn(wire: Wire): FastifyReply {
  return { raw: wire, hijack() {}, getHeaders: () => ({}) } as unknown as FastifyReply;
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

async function world(access: WorkspaceAccess = fixedAccess({ [ADA]: wholeWorkspace("viewer") }), withActivity = true) {
  const h: Harness = await setup({ access });
  const recorded = h.engagement.recording(h.store);
  const sync = createSyncHandlers({ repository: recorded });
  const stream = createStreamService({
    repository: h.store,
    access,
    revalidate: async () => PRINCIPAL,
    tickets: createInMemoryStreamTickets(),
    timings: FAST,
    ...(withActivity ? { activity: h.engagement.streamActivity } : {}),
  });
  services.push(stream);
  /** Grace's push of new cards (one entry: no meta), each `[id, parentId]`. */
  const push = async (...cards: [string, string][]) => {
    const request: HandlerRequest = {
      params: { ws: WS },
      query: {},
      headers: {},
      caller: caller(GRACE),
      body: { mutations: cards.map(([id, parentId]) => ({ mutationId: uuid(), baseRev: null, record: { id, parentId, orderKey: "V", type: "note", title: `Note ${id.slice(-2)}`, autoTitle: false, data: {} } })) },
    };
    const response = await sync.syncPush(request);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  };
  const open = (from: bigint | null): Wire => {
    const wire = new Wire();
    stream.openStream(PRINCIPAL, WS, from, replyOn(wire), { via: "cookie" });
    return wire;
  };
  return { h, push, open };
}

describe("WS-03 stream: activity.appended (feature activity)", () => {
  it("sends the entry a write records after the write's changes, its id the checkpoint", async () => {
    const { push, open } = await world();
    const wire = open(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const card = uuid();
    await push([card, "root"]);
    await until(() => wire.of("activity.appended").length === 1);
    const events = wire.events();
    expect(events.map((e) => e.event)).toEqual(["card.upserted", "activity.appended"]);
    const [upserted, appended] = events;
    expect(appended?.id).toBe(upserted?.id);
    expect(appended?.data).toMatchObject({
      specversion: "1.0",
      id: upserted?.id,
      source: `/workspaces/${WS}`,
      type: "activity.appended",
      datacontenttype: "application/json",
      data: { actor: { id: GRACE, kind: "user" }, operation: "create", cardIds: [card], summary: `Created Note ${card.slice(-2)}`, undoable: false },
    });
    expect(appended?.data["subject"]).toBeUndefined();
    expect(appended?.data["time"]).toBe((appended?.data["data"] as Record<string, unknown>)["at"]);
  });

  it("cuts an entry to the cards a subtree holder can read, and sends none left empty", async () => {
    const { push, open } = await world(fixedAccess({ [ADA]: onCards({ [CHILD]: "viewer" }) }));
    const wire = open(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const mine = uuid();
    const theirs = uuid();
    await push([mine, CHILD], [theirs, "root"]);
    await until(() => wire.of("activity.appended").length === 1);
    expect(wire.of("activity.appended")[0]?.data["data"]).toMatchObject({ cardIds: [mine], summary: `Created Note ${mine.slice(-2)}` });

    // An entry of cards outside the subtree only: nothing, then the next readable write arrives.
    await push([uuid(), "root"]);
    const later = uuid();
    await push([later, CHILD]);
    await until(() => wire.of("activity.appended").length === 2);
    expect(wire.of("activity.appended").map((e) => (e.data["data"] as { cardIds: string[] }).cardIds)).toEqual([[mine], [later]]);
    expect(wire.of("card.upserted").map((e) => e.data["subject"])).toEqual([mine, later]);
  });

  it("replays the entries after the last event id on a reconnect, and none from the head", async () => {
    const { push, open } = await world();
    const first = open(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await push([uuid(), "root"]);
    await until(() => first.of("activity.appended").length === 1);
    const last = first.events().at(-1)?.id ?? "";
    first.disconnect();

    const b = uuid();
    const c = uuid();
    await push([b, "root"]);
    await push([c, "root"]);
    const resumed = open(BigInt(last));
    await until(() => resumed.of("activity.appended").length === 2);
    expect(resumed.of("activity.appended").map((e) => (e.data["data"] as { cardIds: string[] }).cardIds)).toEqual([[b], [c]]);
    // The page's changes first, then the entries the page reached.
    expect(resumed.events().map((e) => e.event)).toEqual(["card.upserted", "card.upserted", "activity.appended", "activity.appended"]);
    expect(resumed.events().every((e) => BigInt(e.id) > BigInt(last))).toBe(true);

    const fresh = open(null);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fresh.events()).toEqual([]);
  });

  it("sends no activity.appended without the WS-05 port", async () => {
    const { push, open } = await world(undefined, false);
    const wire = open(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await push([uuid(), "root"]);
    await until(() => wire.of("card.upserted").length === 1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(wire.of("activity.appended")).toEqual([]);
  });
});
