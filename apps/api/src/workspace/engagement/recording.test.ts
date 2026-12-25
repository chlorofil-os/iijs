// WS-05 engagement: activity happens where WS-01 and WS-02 write (recording.ts, OQ-87). The WS-01
// card and document handlers and the WS-02 push run over `Engagement.recording(store)`: each write
// transaction leaves one activity entry per client tool call (or per batch), the watchers of the
// written cards get card.changed / card.deleted, a write that fails records nothing, and a record
// that fails never fails the write. Against the doubles of harness.ts.
import { describe, expect, it } from "vitest";
import type { HandlerRequest, HandlerResponse } from "../http.js";
import { createStoreHandlers } from "../store/index.js";
import { createSyncHandlers } from "../sync/index.js";
import { ADA, CHILD, GRACE, GRANDCHILD, WS, caller, setup } from "./harness.js";
import type { Harness } from "./harness.js";
import { recordingRepository } from "./index.js";

const NEW = "32345678-1234-4567-89ab-123456789abc";
const OTHER = "42345678-1234-4567-89ab-123456789abc";

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: { ws: WS }, query: {}, headers: {}, ...part };
}

function writers(h: Harness) {
  const recorded = h.engagement.recording(h.store);
  return { store: createStoreHandlers({ repository: recorded }), sync: createSyncHandlers({ repository: recorded }) };
}

async function activity(h: Harness): Promise<Record<string, unknown>[]> {
  const response = await h.engagement.handlers.listActivity(request({ caller: caller(ADA) }));
  expect(response.status).toBe(200);
  return (response.body as { items: Record<string, unknown>[] }).items;
}

async function inbox(h: Harness, user: string): Promise<Record<string, unknown>[]> {
  const response = await h.engagement.handlers.listNotifications(request({ params: {}, caller: caller(user) }));
  return (response.body as { items: Record<string, unknown>[] }).items;
}

async function revOf(h: Harness, id: string): Promise<string> {
  const { store } = writers(h);
  const response = await store.getCard(request({ params: { ws: WS, id }, query: { depth: "0" }, caller: caller(ADA) }));
  return String((response.headers["etag"] ?? "").replace(/"/g, ""));
}

const card = (id: string, parentId: string, title: string) => ({ id, parentId, orderKey: "m", type: "note", title, autoTitle: false, data: {}, capabilities: {} });

function ok(response: HandlerResponse, status = 200): void {
  expect(response.status, JSON.stringify(response.body)).toBe(status);
}

describe("WS-01 writes record their activity", () => {
  it("a created card is one create entry by its writer", async () => {
    const h = await setup();
    const { store } = writers(h);
    ok(await store.createCard(request({ body: card(NEW, CHILD, "Renewal note"), caller: caller(GRACE) })), 201);
    const items = await activity(h);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ actor: { id: GRACE, kind: "user" }, operation: "create", cardIds: [NEW], summary: "Created Renewal note", undoable: false });
  });

  it("a patch is an update, a move a move, a delete a delete of the whole subtree", async () => {
    const h = await setup();
    const { store } = writers(h);
    ok(await store.createCard(request({ body: card(NEW, CHILD, "Note"), caller: caller(GRACE) })), 201);
    ok(await store.patchCard(request({ params: { ws: WS, id: NEW }, headers: { "content-type": "application/merge-patch+json", "if-match": `"${await revOf(h, NEW)}"` }, body: { title: "Note 2" }, caller: caller(GRACE) })));
    ok(await store.moveCard(request({ params: { ws: WS, id: NEW }, headers: { "if-match": `"${await revOf(h, NEW)}"` }, body: { newParentId: "root", orderKey: "t" }, caller: caller(GRACE) })));
    ok(await store.deleteCard(request({ params: { ws: WS, id: CHILD }, headers: { "if-match": `"${await revOf(h, CHILD)}"` }, caller: caller(GRACE) })));
    const items = await activity(h);
    expect(items.map((item) => item["operation"])).toEqual(["delete", "move", "update", "create"]);
    expect(items[0]?.["cardIds"]).toEqual(expect.arrayContaining([CHILD, GRANDCHILD]));
    expect(items[1]).toMatchObject({ cardIds: [NEW], summary: "Moved Note 2" });
  });

  it("a document PUT is one replace entry", async () => {
    const h = await setup();
    const { store } = writers(h);
    const tree = { id: "root", title: "Book", autoTitle: false, type: "book", data: {}, children: [{ id: NEW, title: "Fresh", autoTitle: false, type: "note", data: {}, children: [] }] };
    const rev = (await h.store.transact(WS, { write: false }, async (tx) => tx.documentRev)) ?? "0";
    ok(await store.putDocument(request({ headers: { "if-match": `"${rev}"` }, body: { tree, meta: { tool: "document.save", caller: "ui" } }, caller: caller(GRACE) })));
    const items = await activity(h);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ operation: "replace", tool: "document.save" });
    expect(items[0]?.["cardIds"]).toEqual(expect.arrayContaining([NEW, CHILD]));
  });

  it("a write that is refused records nothing", async () => {
    const h = await setup();
    const { store } = writers(h);
    const stale = await store.patchCard(request({ params: { ws: WS, id: CHILD }, headers: { "content-type": "application/merge-patch+json", "if-match": '"1"' }, body: { title: "x" }, caller: caller(GRACE) }));
    expect(stale.status).toBe(412);
    expect(await activity(h)).toEqual([]);
  });

  it("a record that fails never fails the write", async () => {
    const h = await setup();
    const failing = recordingRepository(h.store, { record: async () => { throw new Error("activity store down"); } });
    const store = createStoreHandlers({ repository: failing });
    ok(await store.createCard(request({ body: card(NEW, CHILD, "Still saved"), caller: caller(GRACE) })), 201);
    expect(await h.store.transact(WS, { write: false }, (tx) => tx.getCard(NEW))).toMatchObject({ title: "Still saved" });
  });
});

describe("WS-02 push records one entry per client tool call", () => {
  it("groups the mutations of one meta.auditId, the rest into one entry", async () => {
    const h = await setup();
    const { sync } = writers(h);
    const mutation = (n: number, id: string, meta?: Record<string, string>) => ({
      mutationId: `0190c000-0000-7000-8000-00000000000${String(n)}`,
      baseRev: null,
      record: card(id, CHILD, `Card ${String(n)}`),
      ...(meta === undefined ? {} : { meta }),
    });
    const tool = { tool: "cards.import", auditId: "audit-7", caller: "assistant" };
    const pushed = await sync.syncPush(request({ body: { mutations: [mutation(1, NEW, tool), mutation(2, OTHER, tool), mutation(3, "52345678-1234-4567-89ab-123456789abc")] }, caller: caller(GRACE) }));
    ok(pushed);
    expect((pushed.body as { applied: unknown[] }).applied).toHaveLength(3);
    const items = await activity(h);
    expect(items).toHaveLength(2);
    const byTool = items.find((item) => item["auditId"] === "audit-7");
    expect(byTool).toMatchObject({ actor: { id: GRACE, kind: "assistant" }, tool: "cards.import", cardIds: [NEW, OTHER], undoable: true });
    expect(items.find((item) => item["auditId"] === undefined)).toMatchObject({ actor: { kind: "user" }, operation: "create" });
  });
});

describe("card watches fill from the writes", () => {
  it("another user's write under a watched card gives card.changed; the watcher's own gives nothing; a delete gives card.deleted", async () => {
    const h = await setup();
    const { store } = writers(h);
    ok(await h.engagement.handlers.putWatch(request({ params: {}, body: { workspaceId: WS, cardId: CHILD, subtree: true }, caller: caller(ADA) })), 201);

    ok(await store.createCard(request({ body: card(NEW, GRANDCHILD, "Claim photo"), caller: caller(GRACE) })), 201);
    await h.jobs.drainAll();
    const changed = await inbox(h, ADA);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ kind: "card.changed", cardId: NEW, text: "Created Claim photo" });

    ok(await store.createCard(request({ body: card(OTHER, CHILD, "Own note"), caller: caller(ADA) })), 201);
    await h.jobs.drainAll();
    expect(await inbox(h, ADA)).toHaveLength(1);

    ok(await store.deleteCard(request({ params: { ws: WS, id: CHILD }, headers: { "if-match": `"${await revOf(h, CHILD)}"` }, caller: caller(GRACE) })));
    await h.jobs.drainAll();
    const after = await inbox(h, ADA);
    expect(after[0]).toMatchObject({ kind: "card.deleted", text: "Deleted Client" });
    expect(h.repository.state.watches.size).toBe(0);
  });
});
