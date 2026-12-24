// WS-03 stream: the L3 routes through Fastify (inject, no listener): a bearer client exchanges its
// token for a ticket and opens the stream with it; a missing, spent or unknown ticket is 401
// (LLD "Errors"); an unknown workspace is 404; a resume id replays the gap. The stream ends at
// the (shortened) stream limit, so inject sees the whole response. The routes authenticate only
// through the IAM-04 lookups that are no user activity (the fake `sessionOf` throws).
import fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import type { Principal } from "../../platform/authz/index.js";
import type { SessionContext } from "../../iam/sessions/index.js";
import type { HandlerRequest } from "../http.js";
import { createInMemoryWorkspaceRepository, createStoreHandlers } from "../store/index.js";
import { createSyncHandlers } from "../sync/index.js";
import { createInMemoryStreamTickets, createStreamService, registerStreamRoutes, revalidateWith } from "./index.js";
import { resumeOf } from "./routes.js";
import { UNKNOWN_CHECKPOINT } from "./sse.js";

const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const BOOK = { id: "root", title: "Book", autoTitle: false, type: "book", data: {}, children: [] };
const PRINCIPAL: Principal = { userId: "11111111-1111-4111-8111-111111111111", roles: ["agent"], sessionId: "s-1", authLevel: 1 };
const TOKEN = "Bearer good-token-0123456789";

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: { ws: WS }, query: {}, headers: {}, ...part };
}

async function setup() {
  const repository = createInMemoryWorkspaceRepository();
  const store = createStoreHandlers({ repository });
  const sync = createSyncHandlers({ repository });
  expect((await store.putDocument(request({ headers: { "if-none-match": "*" }, body: { tree: BOOK } }))).status).toBe(201);
  const checked: string[] = [];
  const authenticator = {
    sessionOf: async (): Promise<SessionContext | null> => {
      throw new Error("sessionOf slides the idle expiry: a stream must not call it");
    },
    sessionWithoutActivity: async (req: FastifyRequest): Promise<SessionContext | null> =>
      req.headers.authorization === TOKEN ? { principal: PRINCIPAL, kind: "bearer" } : null,
    principalOfSession: async (sessionId: string) => {
      checked.push(sessionId);
      return sessionId === PRINCIPAL.sessionId ? PRINCIPAL : null;
    },
  };
  /** Two web nodes over one ticket store (workspace.stream_tickets in production). */
  const tickets = createInMemoryStreamTickets();
  const nodeApp = async () => {
    const stream = createStreamService({
      repository,
      revalidate: revalidateWith(authenticator),
      tickets,
      timings: { pollMs: 5, heartbeatMs: 10_000, revalidateMs: 10_000, maxMs: 60 },
    });
    const instance = fastify();
    registerStreamRoutes(instance, { stream, authenticator, csrf: async () => {} });
    await instance.ready();
    return instance;
  };
  const app = await nodeApp();
  let n = 0;
  const push = async (id: string) => {
    n++;
    const response = await sync.syncPush(request({
      body: { mutations: [{ mutationId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, baseRev: null, record: { id, parentId: "root", orderKey: "V", type: "client", title: id, autoTitle: false, data: {} } }] },
    }));
    expect(response.status).toBe(200);
  };
  const ticket = async () => {
    const response = await app.inject({ method: "POST", url: `/workspaces/${WS}/sync/stream-ticket`, headers: { authorization: TOKEN } });
    expect(response.statusCode).toBe(201);
    return (response.json() as { ticket: string; expiresAt: string }).ticket;
  };
  return { app, push, ticket, nodeApp, checked };
}

const CARD_A = "00000000-0000-4000-8000-0000000000a1";
const CARD_B = "00000000-0000-4000-8000-0000000000b2";

describe("WS-03 stream routes", () => {
  it("opens a stream with a ticket and refuses the spent ticket with 401", async () => {
    const { app, ticket } = await setup();
    const issued = await ticket();
    const opened = await app.inject({ method: "GET", url: `/workspaces/${WS}/sync/stream?ticket=${issued}` });
    expect(opened.statusCode).toBe(200);
    expect(opened.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(opened.body).toContain(": open\n\n");

    const spent = await app.inject({ method: "GET", url: `/workspaces/${WS}/sync/stream?ticket=${issued}` });
    expect(spent.statusCode).toBe(401);
    expect(spent.json()).toMatchObject({ type: "urn:chlorofil:problem:unauthenticated", status: 401 });
  });

  it("opens the stream on node B with a ticket issued on node A (no sticky routing)", async () => {
    const { ticket, nodeApp, checked } = await setup();
    const issued = await ticket();
    const nodeB = await nodeApp();
    const opened = await nodeB.inject({ method: "GET", url: `/workspaces/${WS}/sync/stream?ticket=${issued}` });
    expect(opened.statusCode).toBe(200);
    expect(opened.body).toContain(": open\n\n");
    expect(checked).toContain(PRINCIPAL.sessionId);
  });

  it("answers 401 without a session or ticket and for an unknown ticket", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: `/workspaces/${WS}/sync/stream` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/workspaces/${WS}/sync/stream?ticket=nope` })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: `/workspaces/${WS}/sync/stream-ticket` })).statusCode).toBe(401);
  });

  it("answers 404 for an unknown workspace", async () => {
    const { app } = await setup();
    const other = "3f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
    const response = await app.inject({ method: "POST", url: `/workspaces/${other}/sync/stream-ticket`, headers: { authorization: TOKEN } });
    expect(response.statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/workspaces/${other}/sync/stream`, headers: { authorization: TOKEN } })).statusCode).toBe(404);
  });

  it("replays the changes after lastEventId; the Last-Event-ID header wins over the query", async () => {
    const { app, push } = await setup();
    await push(CARD_A);
    await push(CARD_B);
    const all = await app.inject({ method: "GET", url: `/workspaces/${WS}/sync/stream?lastEventId=0`, headers: { authorization: TOKEN } });
    // Every change after 0: the root of setup(), then A, then B. The gap is what follows A's id.
    const events = all.body.split("\n\n").filter((block) => /^id: \d+$/m.test(block));
    const idOf = (card: string) => /^id: (\d+)$/m.exec(events.find((block) => block.includes(`"subject":"${card}"`)) ?? "")?.[1];
    expect(events).toHaveLength(3);
    expect(idOf(CARD_A)).toBeDefined();
    const gap = await app.inject({
      method: "GET",
      url: `/workspaces/${WS}/sync/stream?lastEventId=0`,
      headers: { authorization: TOKEN, "last-event-id": idOf(CARD_A) ?? "" },
    });
    expect(gap.body).toContain(`"subject":"${CARD_B}"`);
    expect(gap.body).not.toContain(`"subject":"${CARD_A}"`);
  });

  it("reads the resume position", () => {
    expect(resumeOf(undefined, null)).toBeNull();
    expect(resumeOf("", "")).toBeNull();
    expect(resumeOf("12", "3")).toBe(12n);
    expect(resumeOf(undefined, "3")).toBe(3n);
    expect(resumeOf("c44", null)).toBe(UNKNOWN_CHECKPOINT);
  });
});
