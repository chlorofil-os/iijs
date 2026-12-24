// WS-01 store (specs/19 "## WS-01"): the L0 document handlers of the ChloroFilOS contract,
// operations getDocument and putDocument (`@chlorofil-os/core` dist/contract/openapi.d.ts), as
// the framework client calls them (dist/browser/documentTransport.js). Run against the in-memory
// repository; no database.
import { describe, expect, it } from "vitest";
import type { HandlerRequest, HandlerResponse } from "../http.js";
import { createInMemoryWorkspaceRepository, createStoreHandlers } from "./index.js";
import type { WorkspaceRepository } from "./index.js";

const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const OTHER = "7d1c2b3a-0000-4e0a-9a51-6d3f0f4f2b10";

function tree(title = "Book", children: unknown[] = []): Record<string, unknown> {
  return { id: "root", title, autoTitle: false, type: "book", data: {}, children };
}

const child = { ...tree("Child"), type: "note", id: "12345678-1234-4567-89ab-123456789abc" };

function storedCard(card: Record<string, unknown>) {
  const timestamp = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  return { ...card, capabilities: {}, createdAt: timestamp, updatedAt: timestamp };
}

function request(ws: string, headers: Record<string, string> = {}, body?: unknown): HandlerRequest {
  return { params: { ws }, query: {}, headers, body };
}

async function setup(limits?: { maxDocumentBytes: number }): Promise<{
  repository: WorkspaceRepository;
  handlers: ReturnType<typeof createStoreHandlers>;
}> {
  const repository = createInMemoryWorkspaceRepository();
  // A workspace row without a root card yet (document revision 0).
  await repository.transact(WS, { write: true, create: { title: "Book" } }, async () => undefined);
  return { repository, handlers: createStoreHandlers({ repository, limits }) };
}

function expectProblem(response: HandlerResponse, status: number, type: string): Record<string, unknown> {
  expect(response.status).toBe(status);
  expect(response.headers["content-type"]).toBe("application/problem+json");
  const body = response.body as Record<string, unknown>;
  expect(body).toMatchObject({ type, status });
  expect(typeof body["title"]).toBe("string");
  return body;
}

describe("getDocument", () => {
  it("is 404 for an unknown workspace and for an id that is not a UUID", async () => {
    const { handlers } = await setup();
    expectProblem(await handlers.getDocument(request(OTHER)), 404, "urn:chlorofil:problem:not-found");
    expectProblem(await handlers.getDocument(request("root")), 404, "urn:chlorofil:problem:not-found");
  });

  it("is 404 for a workspace that has no document yet (the client then creates it)", async () => {
    const { handlers } = await setup();
    expectProblem(await handlers.getDocument(request(WS)), 404, "urn:chlorofil:problem:not-found");
  });
});

describe("document lifecycle: create, read, poll, conflict, update", () => {
  it("follows the client's sequence", async () => {
    const { handlers } = await setup();

    // Seed: PUT with If-None-Match: * creates the document (201, rev "1").
    const created = await handlers.putDocument(request(WS, { "if-none-match": "*" }, { tree: tree(), ui: { theme: "dark" } }));
    expect(created.status).toBe(201);
    expect(created.headers["etag"]).toBe('"1"');
    expect(created.headers["content-type"]).toBe("application/json");
    expect(created.body).toEqual({ rev: "1" });

    // A second create is refused: the document exists.
    const again = await handlers.putDocument(request(WS, { "if-none-match": "*" }, { tree: tree() }));
    expect(expectProblem(again, 412, "urn:chlorofil:problem:precondition-failed")["currentRev"]).toBe("1");

    // GET returns the document as stored, with its ETag.
    const got = await handlers.getDocument(request(WS));
    expect(got.status).toBe(200);
    expect(got.headers["etag"]).toBe('"1"');
    expect(got.body).toEqual({ tree: storedCard(tree()), ui: { theme: "dark" } });

    // Polling with the ETag: 304, no body. A weak tag matches too (weak comparison, RFC 9110).
    for (const tag of ['"1"', 'W/"1"', '"0", "1"', "*"]) {
      const same = await handlers.getDocument(request(WS, { "if-none-match": tag }));
      expect(same.status).toBe(304);
      expect(same.headers["etag"]).toBe('"1"');
      expect(same.body).toBeUndefined();
    }
    expect((await handlers.getDocument(request(WS, { "if-none-match": '"7"' }))).status).toBe(200);

    // A stale If-Match is 412 with the current rev.
    const stale = await handlers.putDocument(request(WS, { "if-match": '"0"' }, { tree: tree("Stale") }));
    expect(expectProblem(stale, 412, "urn:chlorofil:problem:precondition-failed")["currentRev"]).toBe("1");

    // The current If-Match saves (200) and the rev grows.
    const saved = await handlers.putDocument(request(WS, { "if-match": '"1"' }, { tree: tree("Book", [child]) }));
    expect(saved.status).toBe(200);
    expect(saved.headers["etag"]).toBe('"2"');
    expect(saved.body).toEqual({ rev: "2" });

    const after = await handlers.getDocument(request(WS, { "if-none-match": '"1"' }));
    expect(after.status).toBe(200);
    expect(after.headers["etag"]).toBe('"2"');
    expect(after.body).toEqual({ tree: storedCard(tree("Book", [storedCard(child)])) });

    // If-Match: * accepts any existing document.
    const any = await handlers.putDocument(request(WS, { "if-match": "*" }, { tree: tree() }));
    expect(any.status).toBe(200);
    expect(any.body).toEqual({ rev: "3" });
  });

  it("lets only one of two concurrent writes on the same rev win", async () => {
    const { handlers } = await setup();
    await handlers.putDocument(request(WS, { "if-none-match": "*" }, { tree: tree() }));
    const results = await Promise.all([
      handlers.putDocument(request(WS, { "if-match": '"1"' }, { tree: tree("A") })),
      handlers.putDocument(request(WS, { "if-match": '"1"' }, { tree: tree("B") })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 412]);
  });
});

describe("putDocument preconditions", () => {
  it("is 428 without If-Match or If-None-Match: *", async () => {
    const { handlers } = await setup();
    expectProblem(await handlers.putDocument(request(WS, {}, { tree: tree() })), 428, "urn:chlorofil:problem:precondition-required");
    expectProblem(
      await handlers.putDocument(request(WS, { "if-none-match": '"1"' }, { tree: tree() })),
      428,
      "urn:chlorofil:problem:precondition-required",
    );
  });

  it("is 412 with currentRev null for If-Match on a workspace without a document", async () => {
    const { handlers } = await setup();
    for (const tag of ['"0"', '"1"', "*"]) {
      const response = await handlers.putDocument(request(WS, { "if-match": tag }, { tree: tree() }));
      expect(expectProblem(response, 412, "urn:chlorofil:problem:precondition-failed")["currentRev"]).toBeNull();
    }
  });

  it("does not let a weak or non-numeric tag match", async () => {
    const { handlers } = await setup();
    await handlers.putDocument(request(WS, { "if-none-match": "*" }, { tree: tree() }));
    for (const tag of ['W/"1"', '"r1"', "1"]) {
      expect((await handlers.putDocument(request(WS, { "if-match": tag }, { tree: tree() }))).status).toBe(412);
    }
  });

  it("requires a create precondition to seed an unknown workspace", async () => {
    const { handlers } = await setup();
    const update = await handlers.putDocument(request(OTHER, { "if-match": "*" }, { tree: tree() }));
    expect(expectProblem(update, 412, "urn:chlorofil:problem:precondition-failed")["currentRev"]).toBeNull();
    const created = await handlers.putDocument(request(OTHER, { "if-none-match": "*" }, { tree: tree() }));
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ rev: "1" });
    expect((await handlers.getDocument(request(OTHER))).status).toBe(200);
  });
});

describe("putDocument body", () => {
  it("never stores meta", async () => {
    const { handlers, repository } = await setup();
    const meta = { tool: "cards.create", auditId: "a1" };
    await handlers.putDocument(request(WS, { "if-none-match": "*" }, { tree: tree(), ui: {}, meta }));
    expect((await handlers.getDocument(request(WS))).body).toEqual({ tree: storedCard(tree()), ui: {} });
    expect((await repository.getWorkspace(WS))?.rev).toBe("1");
  });

  it("refuses a document over maxDocumentBytes with 413 and stores nothing", async () => {
    const { handlers, repository } = await setup({ maxDocumentBytes: 1024 });
    const big = { tree: tree("Big", [{ ...child, data: { text: "x".repeat(2000) } }]) };
    const response = await handlers.putDocument(request(WS, { "if-none-match": "*" }, big));
    expectProblem(response, 413, "urn:chlorofil:problem:payload-too-large");
    expect((await repository.getWorkspace(WS))?.rev).toBe("0");
  });

  it("uses 4 MiB as the default limit", async () => {
    const { handlers } = await setup();
    const text = "x".repeat(4_194_304);
    const response = await handlers.putDocument(request(WS, { "if-none-match": "*" }, { tree: { ...tree(), data: { text } } }));
    expect(response.status).toBe(413);
  });

  it("is 400 validation-failed for a body without an object tree whose id is root", async () => {
    const { handlers } = await setup();
    const cases: [unknown, string][] = [
      [undefined, ""],
      [[], ""],
      [{}, "/tree"],
      [{ tree: [] }, "/tree"],
      [{ tree: "root" }, "/tree"],
      [{ tree: { ...tree(), id: "other" } }, "/tree/id"],
      [{ tree: tree(), ui: [] }, "/ui"],
    ];
    for (const [body, pointer] of cases) {
      const response = await handlers.putDocument(request(WS, { "if-none-match": "*" }, body));
      const problem = expectProblem(response, 400, "urn:chlorofil:problem:validation-failed");
      expect(problem["errors"]).toEqual([expect.objectContaining({ pointer })]);
    }
  });

  it("keeps the workspace title in step with the root card's title", async () => {
    const { handlers, repository } = await setup();
    await handlers.putDocument(request(WS, { "if-none-match": "*" }, { tree: tree("Renamed") }));
    expect((await repository.getWorkspace(WS))?.title).toBe("Renamed");
    await handlers.putDocument(request(WS, { "if-match": '"1"' }, { tree: tree("  ") }));
    expect((await repository.getWorkspace(WS))?.title).toBe("Renamed");
  });
});
