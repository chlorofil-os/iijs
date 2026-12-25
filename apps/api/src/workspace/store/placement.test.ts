// WS-01 store: the type placement rules of calc-v2's card types (placement.ts), as the L1 card
// routes and the L0 document write apply them (contract createCard, moveCard and putDocument: 409
// type-not-accepted; an unknown type is 400 validation-failed). Run against the in-memory
// repository; no database.
import { describe, expect, it } from "vitest";
import type { HandlerRequest, HandlerResponse } from "../http.js";
import { createInMemoryWorkspaceRepository, createStoreHandlers } from "./index.js";
import { CARD_PLACEMENT, typePlacementProblem } from "./placement.js";

const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const BOOK = { id: "root", title: "Book", autoTitle: false, type: "book", data: {}, children: [] };

let next = 0;
/** A fresh lower-case card id. */
function cardId(): string {
  next++;
  return `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`;
}

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: { ws: WS }, query: {}, headers: {}, ...part };
}

function expectProblem(response: HandlerResponse, status: number, type: string): Record<string, unknown> {
  expect(response.status).toBe(status);
  const body = response.body as Record<string, unknown>;
  expect(body).toMatchObject({ type, status });
  return body;
}

async function setup(root: Record<string, unknown> = BOOK) {
  const repository = createInMemoryWorkspaceRepository();
  const store = createStoreHandlers({ repository });
  const created = await store.putDocument(request({ headers: { "if-none-match": "*" }, body: { tree: root } }));
  expect(created.status).toBe(201);
  /** POST …/cards of a `type` card under `parentId`; its id is `id`. */
  const create = (type: string, parentId = "root", id = cardId()) =>
    store.createCard(request({ body: { id, parentId, orderKey: "V", type, title: type, autoTitle: false, data: {} } }));
  /** POST …/cards/{id}/move with the card's current rev. */
  const move = async (id: string, newParentId: string) => {
    const got = await store.getCard(request({ params: { ws: WS, id }, query: { depth: "0" } }));
    return store.moveCard(request({ params: { ws: WS, id }, headers: { "if-match": got.headers["etag"] ?? "" }, body: { newParentId, orderKey: "W" } }));
  };
  /** PUT …/document of the root with these children, over whatever is stored. */
  const put = (children: object[]) => store.putDocument(request({ headers: { "if-match": "*" }, body: { tree: { ...root, children } } }));
  /** The ids of the stored root's children, in order. */
  const stored = async () => (((await store.getDocument(request({}))).body as { tree: { children: { id: string }[] } }).tree.children.map((card) => card.id));
  return { repository, store, create, move, put, stored };
}

describe("the placement table", () => {
  it("mirrors the web type definitions", () => {
    expect(CARD_PLACEMENT["book"]?.accepts).toEqual(["quote", "client", "comparison", "note", "trash", "templates", "link", "assistant", "board", "desk", "tariff-root", "account", "policy-ref"]);
    expect(CARD_PLACEMENT["client"]).toEqual({ accepts: ["vehicle", "quote", "note", "link"], allowedParents: ["book", "templates"] });
    expect(CARD_PLACEMENT["vehicle"]).toEqual({ accepts: ["quote", "comparison", "note"], allowedParents: ["client", "templates"] });
    expect(CARD_PLACEMENT["quote"]?.allowedParents).toEqual(["book", "client", "vehicle", "comparison", "templates", "renewal-ref"]);
    for (const type of ["trash", "templates", "container"]) expect(CARD_PLACEMENT[type]?.accepts).toBe("any");
    for (const type of ["note", "link", "assistant", "quote", "admin", "rate-card"]) expect(CARD_PLACEMENT[type]?.accepts).toBe(false);
  });

  it("checks the parent's accepts list and the child's allowedParents", () => {
    expect(typePlacementProblem("book", "quote")).toBeNull();
    expect(typePlacementProblem("book", "vehicle")?.detail).toBe("book does not accept vehicle");
    // templates accepts any type, but a vehicle may live there only because it names templates.
    expect(typePlacementProblem("templates", "vehicle")).toBeNull();
    expect(typePlacementProblem("container", "vehicle")?.detail).toBe("vehicle cannot live under container");
    expect(typePlacementProblem("container", "note")).toBeNull();
    // A parent of a type the table does not know takes nothing.
    expect(typePlacementProblem("legacy", "note")).not.toBeNull();
  });
});

describe("the partner desk (WEB-07)", () => {
  it("mirrors the web desk: tools, statements and pinned policies, notes and links", () => {
    expect(CARD_PLACEMENT["desk"]?.accepts).toEqual(["policy-list", "renewal-list", "commission", "overview", "statement", "policy-ref", "note", "link", "trash"]);
    expect(CARD_PLACEMENT["statement"]).toEqual({ accepts: false, allowedParents: ["desk"] });
    expect(CARD_PLACEMENT["policy-ref"]?.allowedParents).toContain("desk");
  });

  it("places a statement on the desk only, and a policy pinned to it; a statement holds nothing", async () => {
    const { create, move } = await setup();
    const desk = cardId();
    expect((await create("desk", "root", desk)).status).toBe(201);
    const statement = cardId();
    expect((await create("statement", desk, statement)).status).toBe(201);
    expect((await create("policy-ref", desk)).status).toBe(201);
    expect(expectProblem(await create("statement"), 409, "urn:chlorofil:problem:type-not-accepted")["detail"]).toBe("book does not accept statement");
    expectProblem(await create("note", statement), 409, "urn:chlorofil:problem:type-not-accepted");

    // A policy opened from the desk's policy list is pinned by moving it to the desk; a statement cannot leave the desk.
    const list = cardId();
    await create("policy-list", desk, list);
    const policy = cardId();
    await create("policy-ref", list, policy);
    expect((await move(policy, desk)).status).toBe(200);
    expectProblem(await move(statement, list), 409, "urn:chlorofil:problem:type-not-accepted");
    const board = cardId();
    await create("board", "root", board);
    expectProblem(await move(statement, board), 409, "urn:chlorofil:problem:type-not-accepted");
  });
});

describe("createCard", () => {
  it("creates the cards the web client places: a client with a vehicle and its quote, built-ins under the book", async () => {
    const { create } = await setup();
    const client = cardId();
    expect((await create("client", "root", client)).status).toBe(201);
    const vehicle = cardId();
    expect((await create("vehicle", client, vehicle)).status).toBe(201);
    expect((await create("quote", vehicle)).status).toBe(201);
    expect((await create("comparison", vehicle)).status).toBe(201);
    for (const type of ["quote", "comparison", "note", "trash", "templates", "link", "assistant"]) {
      expect((await create(type)).status).toBe(201);
    }
  });

  it("is 409 type-not-accepted for a child the parent's type does not take, or a parent the child's type does not allow", async () => {
    const { create } = await setup();
    const vehicleUnderBook = expectProblem(await create("vehicle"), 409, "urn:chlorofil:problem:type-not-accepted");
    expect(vehicleUnderBook["detail"]).toBe("book does not accept vehicle");
    expectProblem(await create("rate-card"), 409, "urn:chlorofil:problem:type-not-accepted");
    expectProblem(await create("admin"), 409, "urn:chlorofil:problem:type-not-accepted");
    const quote = cardId();
    await create("quote", "root", quote);
    expectProblem(await create("note", quote), 409, "urn:chlorofil:problem:type-not-accepted");
    const note = cardId();
    await create("note", "root", note);
    expectProblem(await create("client", note), 409, "urn:chlorofil:problem:type-not-accepted");
  });

  it("is 400 validation-failed for a type the server does not know", async () => {
    const { create } = await setup();
    const problem = expectProblem(await create("spreadsheet"), 400, "urn:chlorofil:problem:validation-failed");
    expect(problem["errors"]).toEqual([expect.objectContaining({ pointer: "/type" })]);
  });

  it("places any type in the trash and in templates, and keeps a container root open to any known type", async () => {
    const { create } = await setup();
    const trash = cardId();
    await create("trash", "root", trash);
    expect((await create("vehicle", trash)).status).toBe(201);
    const templates = cardId();
    await create("templates", "root", templates);
    expect((await create("vehicle", templates)).status).toBe(201);
    expect((await create("admin", templates)).status).toBe(201);

    const container = await setup({ ...BOOK, type: "container" });
    expect((await container.create("rate-card")).status).toBe(201);
    expect((await container.create("note")).status).toBe(201);
    // `client` names its parents: a container is not one of them.
    expectProblem(await container.create("client"), 409, "urn:chlorofil:problem:type-not-accepted");
  });
});

describe("putDocument", () => {
  /** A document node of `type` with these children. */
  const node = (type: string, children: object[] = [], id = cardId()) => ({ id, title: type, autoTitle: false, type, data: {}, children });

  it("is 409 type-not-accepted for a card it adds or moves under a parent that does not take it, and then keeps the tree as it was", async () => {
    const { put, stored } = await setup();
    const vehicle = node("vehicle");
    const client = node("client", [vehicle]);
    const binned = node("vehicle");
    const trash = node("trash", [binned, node("note", [node("quote")])]);
    // The trash and what is in it are outside the type rules.
    expect((await put([client, trash])).status).toBe(200);

    const moved = expectProblem(await put([{ ...client, children: [] }, vehicle, trash]), 409, "urn:chlorofil:problem:type-not-accepted");
    expect(moved).toMatchObject({ detail: "book does not accept vehicle", cardId: vehicle.id });
    const quote = node("quote");
    const added = expectProblem(await put([client, node("note", [quote]), trash]), 409, "urn:chlorofil:problem:type-not-accepted");
    expect(added).toMatchObject({ detail: "note does not accept quote", cardId: quote.id });
    expect(await stored()).toEqual([client.id, trash.id]);

    // Restored from the trash: to the book it is refused, to a client it is placed.
    expectProblem(await put([client, { ...trash, children: [] }, binned]), 409, "urn:chlorofil:problem:type-not-accepted");
    expect((await put([{ ...client, children: [vehicle, binned] }, { ...trash, children: [] }])).status).toBe(200);
  });

  it("is 400 validation-failed for a type the server does not know, and leaves alone a card that stays where it is", async () => {
    const { repository, put } = await setup();
    const problem = expectProblem(await put([node("note"), node("spreadsheet")]), 400, "urn:chlorofil:problem:validation-failed");
    expect(problem["errors"]).toEqual([expect.objectContaining({ pointer: "/tree/children/1/type" })]);

    // A card placed before these rules (here written past them) keeps its place; it is checked when it moves or changes type.
    const legacy = node("vehicle");
    await repository.transact(WS, { write: true }, (tx) =>
      tx.writeCard(legacy.id, { parentId: "root", orderKey: "V", type: "vehicle", title: "vehicle", autoTitle: false, data: {}, capabilities: {} }));
    expect((await put([{ ...legacy, title: "Renamed" }])).status).toBe(200);
    expectProblem(await put([{ ...legacy, type: "admin" }]), 409, "urn:chlorofil:problem:type-not-accepted");
  });
});

describe("moveCard", () => {
  it("moves within the rules and is 409 type-not-accepted otherwise; the trash takes anything and a restore is checked", async () => {
    const { create, move } = await setup();
    const client = cardId();
    await create("client", "root", client);
    const vehicle = cardId();
    await create("vehicle", client, vehicle);
    const quote = cardId();
    await create("quote", "root", quote);

    expect((await move(quote, vehicle)).status).toBe(200);
    expectProblem(await move(vehicle, "root"), 409, "urn:chlorofil:problem:type-not-accepted");
    const note = cardId();
    await create("note", "root", note);
    expectProblem(await move(quote, note), 409, "urn:chlorofil:problem:type-not-accepted");

    const trash = cardId();
    await create("trash", "root", trash);
    expect((await move(vehicle, trash)).status).toBe(200);
    // Restored to the book, a vehicle is refused; to a client it is placed.
    expectProblem(await move(vehicle, "root"), 409, "urn:chlorofil:problem:type-not-accepted");
    expect((await move(vehicle, client)).status).toBe(200);
  });
});
