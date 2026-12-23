// Run with bash e2e/isolated.sh. The directory offers only workspaces the web client can mount, so
// the framework never replaces a desk, board or tariff-board root with a seeded book. A deleted
// workspace never comes back (migration 0029), and the server places calc-v2's card types by its
// own table (apps/api/src/workspace/store/placement.ts).
import assert from "node:assert/strict";

async function signIn(port) {
  const origin = "http://127.0.0.1:" + port;
  const auth = await (await fetch(origin + "/api/v1/auth/dev/sign-in", { method: "POST", redirect: "error",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ kind: "bearer" }) })).json();
  assert.ok(auth.access_token);
  const headers = { origin, authorization: "Bearer " + auth.access_token };
  /** One contract call; a JSON body is sent as application/json unless a content type is given. */
  const call = async (method, path, body, extra = {}) => {
    const response = await fetch(origin + "/api/chlorofil" + path, { method, redirect: "error",
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text === "" ? undefined : JSON.parse(text) };
  };
  return call;
}

async function list(port) {
  const call = await signIn(port);
  const response = await call("GET", "/workspaces");
  assert.equal(response.status, 200);
  return response.body.items;
}

assert.equal(process.env.CALC_ISOLATED_TEST, "1");
// Every role gets exactly the provisioned book; what a role adds is cards in it.
const staffBooks = await list(31401);
assert.deepEqual(staffBooks.map(w => w.title), ["My book"]);
const books = await list(31403);
assert.deepEqual(books.map(w => w.title), ["My book"]);
console.log("Directory offers only mountable workspaces");

const call = await signIn(31403);
const uuid = () => crypto.randomUUID();

// Placement on the provisioned book (root type book).
const book = books[0].id;
const card = (type, parentId = "root", id = uuid()) =>
  ({ id, parentId, orderKey: "V", type, title: type, autoTitle: false, data: {} });
const client = uuid();
assert.equal((await call("POST", `/workspaces/${book}/cards`, card("client", "root", client))).status, 201);
assert.equal((await call("POST", `/workspaces/${book}/cards`, card("vehicle", client))).status, 201);
const refused = await call("POST", `/workspaces/${book}/cards`, card("vehicle"));
assert.equal(refused.status, 409);
assert.equal(refused.body.type, "urn:chlorofil:problem:type-not-accepted");
const unknown = await call("POST", `/workspaces/${book}/cards`, card("spreadsheet"));
assert.equal(unknown.status, 400);
assert.equal(unknown.body.type, "urn:chlorofil:problem:validation-failed");
const pushed = await call("POST", `/workspaces/${book}/sync/push`, { mutations: [
  { mutationId: uuid(), baseRev: null, record: card("quote", client) },
  { mutationId: uuid(), baseRev: null, record: card("rate-card") },
] });
assert.equal(pushed.status, 200);
assert.equal(pushed.body.applied.length, 1);
assert.equal(pushed.body.rejected[0].problem.type, "urn:chlorofil:problem:type-not-accepted");

// The cards of the roles go where the client puts them, and nowhere else.
const staff = await signIn(31401);
const put = async (type, parentId) => {
  const id = uuid();
  return { id, answer: await staff("POST", `/workspaces/${staffBooks[0].id}/cards`, card(type, parentId, id)) };
};
const board = await put("board", "root");
const partners = await put("partner-list", board.id);
const partner = await put("partner-ref", partners.id);
const tariffs = await put("tariff-root", "root");
const rateCard = await put("rate-card", tariffs.id);
for (const made of [board, partners, partner, tariffs, rateCard, await put("account", "root")]) assert.equal(made.answer.status, 201);
for (const misplaced of [await put("partner-ref", "root"), await put("payout-batch", partners.id), await put("board", board.id)]) assert.equal(misplaced.answer.status, 409);
console.log("Card types are placed by the server's table");

// A workspace the customer creates and deletes stays deleted.
const extra = uuid();
assert.equal((await call("POST", "/workspaces", { id: extra, title: "Extra" })).status, 201);
assert.equal((await call("DELETE", `/workspaces/${extra}`)).status, 204);
const recreated = await call("POST", "/workspaces", { id: extra, title: "Extra" });
assert.equal(recreated.status, 409);
assert.equal(recreated.body.type, "urn:chlorofil:problem:id-conflict");
const tree = { id: "root", title: "Extra", autoTitle: false, type: "book", data: {}, children: [] };
assert.equal((await call("PUT", `/workspaces/${extra}/document`, { tree }, { "if-none-match": "*" })).status, 404);
assert.equal((await call("GET", `/workspaces/${extra}/sync/pull`)).status, 404);
assert.equal((await call("POST", `/workspaces/${extra}/sync/push`, { mutations: [
  { mutationId: uuid(), baseRev: null, record: card("note") },
] })).status, 404);
assert.equal((await call("GET", `/workspaces/${extra}`)).status, 404);
assert.ok(!(await list(31403)).some(w => w.id === extra));
console.log("A deleted workspace stays deleted");
