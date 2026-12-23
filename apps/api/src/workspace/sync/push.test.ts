// WS-02 sync: the L2 push applies the type placement rules of calc-v2's card types (WS-01
// placement.ts) to each mutation (rejected[] with type-not-accepted or validation-failed, the rest
// of the batch applies), and a deleted workspace stays gone: pull and push are 404, never a
// re-create. Run against the store's in-memory repository; no database.
import { describe, expect, it } from "vitest";
import type { HandlerRequest } from "../http.js";
import { createInMemoryWorkspaceRepository, createStoreHandlers } from "../store/index.js";
import { createSyncHandlers } from "./index.js";

const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const BOOK = { id: "root", title: "Book", autoTitle: false, type: "book", data: {}, children: [] };

let next = 0;
function uuid(): string {
  next++;
  return `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`;
}

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: { ws: WS }, query: {}, headers: {}, ...part };
}

function record(id: string, type: string, parentId = "root"): Record<string, unknown> {
  return { id, parentId, orderKey: "V", type, title: type, autoTitle: false, data: {} };
}

async function setup() {
  const repository = createInMemoryWorkspaceRepository();
  const store = createStoreHandlers({ repository });
  const sync = createSyncHandlers({ repository });
  expect((await store.putDocument(request({ headers: { "if-none-match": "*" }, body: { tree: BOOK } }))).status).toBe(201);
  const push = async (mutations: { baseRev: string | null; record: Record<string, unknown> }[]) => {
    const response = await sync.syncPush(request({ body: { mutations: mutations.map((m) => ({ mutationId: uuid(), ...m })) } }));
    return response;
  };
  return { repository, store, sync, push };
}

type PushBody = {
  applied: { id: string; rev: string }[];
  rejected: { problem: { type: string; status: number; detail?: string; errors?: { pointer: string }[] } }[];
};

describe("syncPush placement", () => {
  it("applies the placements of the web types and rejects each mutation that breaks a type rule", async () => {
    const { push } = await setup();
    const client = uuid();
    const vehicle = uuid();
    const response = await push([
      { baseRev: null, record: record(client, "client") },
      { baseRev: null, record: record(vehicle, "vehicle", client) },
      { baseRev: null, record: record(uuid(), "quote", vehicle) },
      { baseRev: null, record: record(uuid(), "vehicle") },
      { baseRev: null, record: record(uuid(), "spreadsheet") },
      { baseRev: null, record: record(uuid(), "note") },
    ]);
    expect(response.status).toBe(200);
    const body = response.body as PushBody;
    expect(body.applied).toHaveLength(4);
    expect(body.rejected.map((r) => r.problem.type)).toEqual([
      "urn:chlorofil:problem:type-not-accepted",
      "urn:chlorofil:problem:validation-failed",
    ]);
    expect(body.rejected[0]?.problem).toMatchObject({ status: 409, detail: "book does not accept vehicle" });
    expect(body.rejected[1]?.problem.errors).toEqual([expect.objectContaining({ pointer: "/record/type" })]);
  });

  it("checks a move to another parent and a change of type, not an edit in place", async () => {
    const { push } = await setup();
    const client = uuid();
    const vehicle = uuid();
    const first = (await push([
      { baseRev: null, record: record(client, "client") },
      { baseRev: null, record: record(vehicle, "vehicle", client) },
    ])).body as PushBody;
    const rev = first.applied[1]?.rev ?? null;

    // An edit of the vehicle where it is applies.
    const edited = (await push([{ baseRev: rev, record: { ...record(vehicle, "vehicle", client), title: "Car" } }])).body as PushBody;
    expect(edited.applied).toHaveLength(1);
    const editedRev = edited.applied[0]?.rev ?? null;

    // Moved to the book, or retyped to a type the client does not take, it is rejected.
    const moved = (await push([{ baseRev: editedRev, record: { ...record(vehicle, "vehicle"), title: "Car" } }])).body as PushBody;
    expect(moved.rejected[0]?.problem.type).toBe("urn:chlorofil:problem:type-not-accepted");
    const retyped = (await push([{ baseRev: editedRev, record: { ...record(vehicle, "comparison", client), title: "Car" } }])).body as PushBody;
    expect(retyped.rejected[0]?.problem.type).toBe("urn:chlorofil:problem:type-not-accepted");
    const unknown = (await push([{ baseRev: editedRev, record: { ...record(vehicle, "spreadsheet", client), title: "Car" } }])).body as PushBody;
    expect(unknown.rejected[0]?.problem.type).toBe("urn:chlorofil:problem:validation-failed");
  });

  it("lets any card into the trash", async () => {
    const { push } = await setup();
    const trash = uuid();
    const body = (await push([
      { baseRev: null, record: record(trash, "trash") },
      { baseRev: null, record: record(uuid(), "vehicle", trash) },
    ])).body as PushBody;
    expect(body.applied).toHaveLength(2);
  });
});

describe("a deleted workspace", () => {
  it("is 404 on pull and push, and a push does not bring it back", async () => {
    const { repository, sync, push } = await setup();
    expect((await repository.deleteWorkspace(WS)).outcome).toBe("done");
    expect((await sync.syncPull(request({}))).status).toBe(404);
    expect((await sync.syncPull(request({ query: { checkpoint: "1" } }))).status).toBe(404);
    expect((await push([{ baseRev: null, record: record(uuid(), "note") }])).status).toBe(404);
    expect((await push([{ baseRev: null, record: { ...BOOK, parentId: null, orderKey: "V" } }])).status).toBe(404);
    expect(await repository.getWorkspace(WS)).toBeNull();
    expect(await repository.wasDeleted(WS)).toBe(true);
  });
});
