// WS-07 directory (specs/19 "## WS-07"): GET /capabilities and the L1 workspace list of the
// ChloroFilOS contract, operations getCapabilities, listWorkspaces, createWorkspace and
// deleteWorkspace (`@chlorofil-os/core` dist/contract/openapi.d.ts), as the framework client calls
// them (dist/browser/workspaces.js, httpClient.js). Run against the store's in-memory repository.
import { describe, expect, it } from "vitest";
import type { HandlerRequest, HandlerResponse } from "../http.js";
import { createInMemoryWorkspaceRepository, createStoreHandlers } from "../store/index.js";
import { createDirectoryHandlers } from "./index.js";

const A = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const B = "7d1c2b3a-1111-4e0a-9a51-6d3f0f4f2b10";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function request(part: Partial<HandlerRequest> = {}): HandlerRequest {
  return { params: {}, query: {}, headers: {}, ...part };
}

function setup() {
  let tick = 0;
  // A clock that moves, so the list order by createdAt is observable.
  const repository = createInMemoryWorkspaceRepository(() => new Date(Date.UTC(2026, 11, 11, 10, 0, tick++)));
  return {
    repository,
    directory: createDirectoryHandlers({ repository, basePath: "/api/chlorofil" }),
    store: createStoreHandlers({ repository }),
  };
}

function expectProblem(response: HandlerResponse, status: number, type: string): Record<string, unknown> {
  expect(response.status).toBe(status);
  expect(response.headers["content-type"]).toBe("application/problem+json");
  const body = response.body as Record<string, unknown>;
  expect(body).toMatchObject({ type, status });
  expect(typeof body["title"]).toBe("string");
  return body;
}

describe("getCapabilities", () => {
  it("declares L0, L1 and L2, auth none, client conflicts and the document limits, and no feature", async () => {
    const { directory } = setup();
    const response = await directory.getCapabilities(request());
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("application/json");
    expect(response.body).toEqual({
      levels: ["L0", "L1", "L2"],
      auth: [{ type: "none" }],
      conflictPolicy: "client",
      limits: {
        maxDocumentBytes: 4_194_304, maxCardDataBytes: 1_048_576, maxDepth: 64,
        maxPushMutations: 500, maxPullLimit: 1000, pollMinSeconds: expect.any(Number),
        tombstoneRetentionSeconds: 2_592_000, mutationIdRetentionSeconds: 86_400,
      },
      features: {},
    });
    const { limits } = response.body as { limits: { pollMinSeconds: number } };
    expect(Number.isInteger(limits.pollMinSeconds) && limits.pollMinSeconds >= 1).toBe(true);
  });
});

describe("listWorkspaces and createWorkspace", () => {
  it("lists nothing at first, then each created workspace oldest first", async () => {
    const { directory } = setup();
    expect((await directory.listWorkspaces(request())).body).toEqual({ items: [], next: null });

    const created = await directory.createWorkspace(request({ body: { id: B, title: "Book" } }));
    expect(created.status).toBe(201);
    expect(created.headers["location"]).toBe(`/api/chlorofil/workspaces/${B}`);
    expect(created.headers["etag"]).toBe('"1"');
    expect(created.body).toEqual({ id: B, title: "Book", rev: "1", createdAt: expect.stringMatching(ISO), updatedAt: expect.stringMatching(ISO) });

    await directory.createWorkspace(request({ body: { id: A.toUpperCase(), title: "Desk" } }));

    const listed = await directory.listWorkspaces(request());
    expect(listed.status).toBe(200);
    const body = listed.body as { items: { id: string; title: string; rev: string }[]; next: null };
    expect(body.next).toBeNull();
    // Ids are stored in lower case whatever case the client sent.
    expect(body.items.map((item) => [item.id, item.title, item.rev])).toEqual([
      [B, "Book", "1"],
      [A, "Desk", "1"],
    ]);
  });

  it("shows the document's rev and the root card's title in the list", async () => {
    const { directory, store } = setup();
    const created = await directory.createWorkspace(request({ body: { id: A, title: "Book" } }));
    const tree = { id: "root", title: "My book", autoTitle: false, type: "book", data: {}, children: [] };
    const saved = await store.putDocument(request({ params: { ws: A }, headers: { "if-match": created.headers["etag"] ?? "" }, body: { tree } }));
    expect(saved.status).toBe(200);
    const body = (await directory.listWorkspaces(request())).body as { items: { title: string; rev: string }[] };
    expect(body.items).toEqual([expect.objectContaining({ title: "My book", rev: "2" })]);
  });

  it("replays an identical create with 200 and refuses the same id with another title (409 id-conflict)", async () => {
    const { directory } = setup();
    const first = await directory.createWorkspace(request({ body: { id: A, title: "Book" } }));
    const replay = await directory.createWorkspace(request({ body: { id: A, title: "Book" } }));
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expectProblem(
      await directory.createWorkspace(request({ body: { id: A, title: "Other" } })),
      409,
      "urn:chlorofil:problem:id-conflict",
    );
    expect(((await directory.listWorkspaces(request())).body as { items: unknown[] }).items).toHaveLength(1);
  });

  it("is 400 validation-failed for an invalid body", async () => {
    const { directory } = setup();
    const cases: [unknown, string][] = [
      [undefined, ""],
      [[], ""],
      [{ title: "Book" }, "/id"],
      [{ id: "not-a-uuid", title: "Book" }, "/id"],
      [{ id: A }, "/title"],
      [{ id: A, title: 7 }, "/title"],
      [{ id: A, title: "   " }, "/title"],
    ];
    for (const [body, pointer] of cases) {
      const problem = expectProblem(
        await directory.createWorkspace(request({ body })),
        400,
        "urn:chlorofil:problem:validation-failed",
      );
      expect(problem["errors"]).toEqual(expect.arrayContaining([expect.objectContaining({ pointer })]));
    }
  });

  it("is 400 for a cursor it never issued", async () => {
    const { directory } = setup();
    expectProblem(
      await directory.listWorkspaces(request({ query: { cursor: "abc" } })),
      400,
      "urn:chlorofil:problem:validation-failed",
    );
  });
});

describe("deleteWorkspace", () => {
  it("deletes (204), then the workspace is gone (404 on delete and on its document)", async () => {
    const { directory, store } = setup();
    await directory.createWorkspace(request({ body: { id: A, title: "Book" } }));
    const deleted = await directory.deleteWorkspace(request({ params: { ws: A } }));
    expect(deleted.status).toBe(204);
    expect(deleted.body).toBeUndefined();
    expect(((await directory.listWorkspaces(request())).body as { items: unknown[] }).items).toEqual([]);
    expectProblem(await directory.deleteWorkspace(request({ params: { ws: A } })), 404, "urn:chlorofil:problem:not-found");
    expectProblem(await store.getDocument(request({ params: { ws: A } })), 404, "urn:chlorofil:problem:not-found");
    expectProblem(await directory.deleteWorkspace(request({ params: { ws: "x" } })), 404, "urn:chlorofil:problem:not-found");
  });

  it("never lets a deleted workspace come back: create is 409 id-conflict, a document PUT and the card routes are 404", async () => {
    const { directory, store, repository } = setup();
    await directory.createWorkspace(request({ body: { id: A, title: "Book" } }));
    expect((await directory.deleteWorkspace(request({ params: { ws: A } }))).status).toBe(204);

    // A replayed create (same id and title) is refused, not a new workspace.
    const again = expectProblem(
      await directory.createWorkspace(request({ body: { id: A, title: "Book" } })),
      409,
      "urn:chlorofil:problem:id-conflict",
    );
    expect(again["detail"]).toMatch(/deleted/);

    // What the framework's sync engine does on a 404: seed the document with If-None-Match: *.
    const tree = { id: "root", title: "Book", autoTitle: false, type: "book", data: {}, children: [] };
    const seeded = await store.putDocument(request({ params: { ws: A }, headers: { "if-none-match": "*" }, body: { tree } }));
    expect(expectProblem(seeded, 404, "urn:chlorofil:problem:not-found")["detail"]).toMatch(/deleted/);
    // Not 412 either for If-Match: the client would answer a 412 by seeding again.
    expectProblem(
      await store.putDocument(request({ params: { ws: A }, headers: { "if-match": '"1"' }, body: { tree } })),
      404,
      "urn:chlorofil:problem:not-found",
    );
    const card = { id: "12345678-1234-4567-89ab-123456789abc", parentId: "root", orderKey: "V", type: "note", title: "n", autoTitle: false, data: {} };
    expectProblem(await store.createCard(request({ params: { ws: A }, body: card })), 404, "urn:chlorofil:problem:not-found");
    expectProblem(await store.getDocument(request({ params: { ws: A } })), 404, "urn:chlorofil:problem:not-found");
    expectProblem(await directory.getWorkspace(request({ params: { ws: A } })), 404, "urn:chlorofil:problem:not-found");

    expect(await repository.getWorkspace(A)).toBeNull();
    expect(((await directory.listWorkspaces(request())).body as { items: unknown[] }).items).toEqual([]);
    // Another id is unaffected.
    expect((await directory.createWorkspace(request({ body: { id: B, title: "Book" } }))).status).toBe(201);
  });

  it("honours an If-Match when one is sent (412 when stale)", async () => {
    const { directory, store } = setup();
    await directory.createWorkspace(request({ body: { id: A, title: "Book" } }));
    const tree = { id: "root", title: "Book", autoTitle: false, type: "book", data: {}, children: [] };
    await store.putDocument(request({ params: { ws: A }, headers: { "if-none-match": "*" }, body: { tree } }));
    const stale = await directory.deleteWorkspace(request({ params: { ws: A }, headers: { "if-match": '"9"' } }));
    expect(expectProblem(stale, 412, "urn:chlorofil:problem:precondition-failed")["currentRev"]).toBe("1");
    expect((await directory.deleteWorkspace(request({ params: { ws: A }, headers: { "if-match": '"1"' } }))).status).toBe(204);
  });
});
