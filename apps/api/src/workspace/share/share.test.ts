// WS-04 share (specs/19 "## WS-04", LLD Tests): token not stored in clear; revoked link fails;
// grant on a card does not expose siblings; grants vanish when the user is disabled. Plus the
// behaviours of the LLD and the L4 routes of the ChloroFilOS contract (`@chlorofil-os/core`
// dist/contract/openapi.d.ts: listGrants, createGrant, deleteGrant, listLinkTokens,
// createLinkToken, revokeLinkToken, redeemLinkToken, getEffectivePermissions) with the reference
// server (contract/fake/server.mjs) as the double for behaviour. Run against the in-memory
// repositories; no database.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256 } from "../../platform/crypto/index.js";
import type { Events } from "../../platform/events/index.js";
import type { JobContext } from "../../platform/jobs/index.js";
import type { Caller, HandlerRequest, HandlerResponse } from "../http.js";
import { createInMemoryWorkspaceRepository, createStoreHandlers } from "../store/index.js";
import type { WorkspaceAccess } from "../store/index.js";
import type { SharePeople } from "./index.js";
import {
  LINK_TOKEN_BYTES,
  createInMemoryShareRepository,
  createShare,
  createShareHandlers,
  subscribeShareHandlers,
} from "./index.js";

const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const A = "0a000000-0000-4000-8000-00000000000a";
const A1 = "0a100000-0000-4000-8000-0000000000a1";
const B = "0b000000-0000-4000-8000-00000000000b";
const NOT_FOUND = "urn:chlorofil:problem:not-found";

function caller(userId: string): Caller {
  return { userId, roles: ["agent"], actor: { kind: "agent", userId }, sessionId: null, via: "development", staff: false };
}

const OWNER = caller("01930000-0000-7000-8000-000000000001");
const FRIEND = caller("01930000-0000-7000-8000-000000000002");
const STRANGER = caller("01930000-0000-7000-8000-000000000003");

function node(id: string, type: string, title: string, children: unknown[] = []): Record<string, unknown> {
  return { id, title, autoTitle: false, type, data: { note: title }, children };
}

/** root (book) → A (client) → A1 (vehicle); root → B (client). */
const TREE = node("root", "book", "Book", [node(A, "client", "Client A", [node(A1, "vehicle", "Vehicle A1")]), node(B, "client", "Client B")]);

function request(who: Caller | null, params: Record<string, string>, body?: unknown): HandlerRequest {
  return { params: { ws: WS, ...params }, query: {}, headers: {}, body, caller: who };
}

function expectProblem(response: HandlerResponse, status: number, type: string): Record<string, unknown> {
  expect(response.status).toBe(status);
  expect(response.headers["content-type"]).toBe("application/problem+json");
  const body = response.body as Record<string, unknown>;
  expect(body).toMatchObject({ type, status });
  return body;
}

async function setup(people?: SharePeople) {
  let clock = new Date("2026-12-23T10:00:00.000Z");
  const now = () => clock;
  const repository = createInMemoryWorkspaceRepository(now);
  const shares = createInMemoryShareRepository(now);
  const share = createShare({ shares, workspaces: repository });
  // As AP-00 composes it: OWNER owns the whole workspace (WS-07), everyone holds what WS-04 gives.
  const access: WorkspaceAccess = {
    view: async (who, ws) => ({
      workspace: who.userId === OWNER.userId ? { role: "owner", source: { kind: "workspace-owner" } } : null,
      cards: await share.cardsHeld(who, ws),
    }),
  };
  const store = createStoreHandlers({ repository, access });
  const handlers = createShareHandlers({ repository, shares, access, people });
  const created = await store.putDocument({ ...request(OWNER, {}, { tree: TREE }), headers: { "if-none-match": "*" } });
  expect(created.status).toBe(201);

  const readCard = (who: Caller, id: string) => store.getCard({ ...request(who, { id }), query: { depth: "0" } });
  const grant = (who: Caller, id: string, granteeUserId: string, role: string) =>
    handlers.createGrant(request(who, { id }, { principal: { kind: "user", id: granteeUserId }, role }));
  const link = (who: Caller, id: string, body: unknown = { role: "viewer" }) => handlers.createLinkToken(request(who, { id }, body));
  const redeem = (who: Caller | null, token: string) => handlers.redeemLinkToken({ params: { token }, query: {}, headers: {}, caller: who });
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  return { repository, shares, share, store, handlers, readCard, grant, link, redeem, advance, now };
}

describe("link tokens", () => {
  it("are at least 128 bits from the CSPRNG and stored only as their SHA-256", async () => {
    const { shares, handlers, link } = await setup();
    const created = await link(OWNER, A);
    expect(created.status).toBe(201);
    const body = created.body as Record<string, unknown>;
    const token = body["token"] as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(token, "base64url").length).toBeGreaterThanOrEqual(16);
    expect(LINK_TOKEN_BYTES).toBeGreaterThanOrEqual(16);
    expect(body).toMatchObject({ cardId: A, role: "viewer", expiresAt: null });
    expect(typeof body["id"]).toBe("string");

    // Stored: the hash, never the token.
    const stored = await shares.liveLinksOn(WS, A);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.tokenHash).toBe(sha256(token));
    expect(stored[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(token);

    // Listed without the token value.
    const listed = await handlers.listLinkTokens(request(OWNER, { id: A }));
    expect(listed.status).toBe(200);
    const items = (listed.body as { items: Record<string, unknown>[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty("token");
    expect(JSON.stringify(listed.body)).not.toContain(token);

    // Every link has its own token.
    const second = (await link(OWNER, A)).body as Record<string, unknown>;
    expect(second["token"]).not.toBe(token);
  });

  it("give the viewer role only", async () => {
    const { link } = await setup();
    for (const role of ["editor", "owner", undefined]) {
      const body = expectProblem(await link(OWNER, A, { role }), 400, "urn:chlorofil:problem:validation-failed");
      expect(body["errors"]).toEqual([expect.objectContaining({ pointer: "/role" })]);
    }
    expectProblem(await link(OWNER, A, { role: "viewer", expiresAt: "tomorrow" }), 400, "urn:chlorofil:problem:validation-failed");
  });

  it("redeemed by a signed-in user give the viewer role on the subtree, once per user", async () => {
    const { share, readCard, link, redeem } = await setup();
    const token = ((await link(OWNER, A)).body as Record<string, unknown>)["token"] as string;
    const redeemed = await redeem(FRIEND, token);
    expect(redeemed.status).toBe(200);
    expect(redeemed.body).toEqual({ workspaceId: WS, cardId: A, role: "viewer" });
    expect((await readCard(FRIEND, A)).status).toBe(200);
    expect((await readCard(FRIEND, A1)).status).toBe(200);
    expect(await share.hasAccess(FRIEND, WS, A1, "viewer")).toBe(true);
    expect(await share.hasAccess(FRIEND, WS, A1, "editor")).toBe(false);

    const first = await share.redeemLink(token, FRIEND);
    const again = await share.redeemLink(token, FRIEND);
    expect(first).toMatchObject({ workspaceId: WS, cardId: A, granteeUserId: FRIEND.userId, role: "viewer" });
    expect(again).toEqual(first);
    expect((await share.cardsHeld(FRIEND, WS)).get(A)).toEqual({ role: "viewer", source: { kind: "link", cardId: A } });
  });

  it("redeemed without a signed-in user tell where they point and record no grant", async () => {
    const { shares, share, link, redeem } = await setup();
    const token = ((await link(OWNER, A)).body as Record<string, unknown>)["token"] as string;
    expect(await share.redeemLink(token, null)).toEqual({ kind: "anonymous", workspaceId: WS, cardId: A, role: "viewer" });
    const answered = await redeem(null, token);
    expect(answered.status).toBe(200);
    expect(answered.body).toEqual({ workspaceId: WS, cardId: A, role: "viewer" });
    expect(await shares.grantsHeld(FRIEND.userId, null)).toEqual([]);
  });

  it("revoked fail with the same 404 as an unknown token, and the access they gave ends", async () => {
    const { handlers, readCard, link, redeem } = await setup();
    const created = (await link(OWNER, A)).body as Record<string, unknown>;
    const token = created["token"] as string;
    expect((await redeem(FRIEND, token)).status).toBe(200);

    const revoked = await handlers.revokeLinkToken(request(OWNER, { id: A, linkId: created["id"] as string }));
    expect(revoked.status).toBe(204);
    expect(revoked.body).toBeUndefined();

    const unknown = expectProblem(await redeem(FRIEND, `${token}x`), 404, NOT_FOUND);
    const refused = expectProblem(await redeem(FRIEND, token), 404, NOT_FOUND);
    expect(refused).toEqual(unknown);
    expect(expectProblem(await redeem(STRANGER, token), 404, NOT_FOUND)).toEqual(unknown);
    expectProblem(await readCard(FRIEND, A), 404, NOT_FOUND);
    expect(((await handlers.listLinkTokens(request(OWNER, { id: A }))).body as { items: unknown[] }).items).toEqual([]);

    // A second revoke finds nothing.
    expectProblem(await handlers.revokeLinkToken(request(OWNER, { id: A, linkId: created["id"] as string })), 404, NOT_FOUND);
  });

  it("expired fail with the same 404, and the access they gave ends", async () => {
    const { share, readCard, link, redeem, advance, now } = await setup();
    const expiresAt = new Date(now().getTime() + 3_600_000).toISOString();
    const created = await link(OWNER, A, { role: "viewer", expiresAt });
    expect((created.body as Record<string, unknown>)["expiresAt"]).toBe(expiresAt);
    const token = (created.body as Record<string, unknown>)["token"] as string;
    expect((await redeem(FRIEND, token)).status).toBe(200);
    advance(2 * 3_600_000);
    const unknown = expectProblem(await redeem(STRANGER, "no-such-token-0000000000"), 404, NOT_FOUND);
    expect(expectProblem(await redeem(STRANGER, token), 404, NOT_FOUND)).toEqual(unknown);
    expect((await share.cardsHeld(FRIEND, WS)).size).toBe(0);
    expectProblem(await readCard(FRIEND, A), 404, NOT_FOUND);
  });
});

describe("grants", () => {
  it("on a card do not expose its siblings or its ancestors", async () => {
    const { handlers, share, readCard, grant } = await setup();
    const created = await grant(OWNER, A, FRIEND.userId, "viewer");
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ cardId: A, principal: { kind: "user", id: FRIEND.userId }, role: "viewer" });
    expect(created.body).not.toHaveProperty("inheritedFrom");

    expect((await readCard(FRIEND, A)).status).toBe(200);
    expect((await readCard(FRIEND, A1)).status).toBe(200);
    expectProblem(await readCard(FRIEND, B), 403, "urn:chlorofil:problem:forbidden");
    expectProblem(await readCard(FRIEND, "root"), 403, "urn:chlorofil:problem:forbidden");
    expect(await share.hasAccess(FRIEND, WS, B, "viewer")).toBe(false);
    expect(await share.hasAccess(FRIEND, WS, "root", "viewer")).toBe(false);
    expect(await share.hasAccess(STRANGER, WS, A, "viewer")).toBe(false);

    const onA = await handlers.getEffectivePermissions(request(FRIEND, { id: A1 }));
    expect(onA.body).toEqual({
      role: "viewer",
      source: { kind: "grant", cardId: A },
      actions: { read: true, write: false, create: false, delete: false, move: false, share: false },
    });
    const onB = await handlers.getEffectivePermissions(request(FRIEND, { id: B }));
    expect(onB.body).toMatchObject({ role: null, actions: { read: false } });
    // A caller who reaches nothing gets the 404 of an unknown workspace.
    expectProblem(await handlers.getEffectivePermissions(request(STRANGER, { id: A })), 404, NOT_FOUND);
  });

  it("are made, changed and revoked by an owner only", async () => {
    const { handlers, grant, link } = await setup();
    expect((await grant(OWNER, A, FRIEND.userId, "editor")).status).toBe(201);
    // An editor of A cannot share it; a caller who reaches nothing gets 404.
    expectProblem(await grant(FRIEND, A, STRANGER.userId, "viewer"), 403, "urn:chlorofil:problem:forbidden");
    expectProblem(await link(FRIEND, A), 403, "urn:chlorofil:problem:forbidden");
    expectProblem(await grant(STRANGER, A, STRANGER.userId, "owner"), 404, NOT_FOUND);
    expectProblem(await handlers.listGrants(request(STRANGER, { id: A })), 404, NOT_FOUND);
    // An unknown card is 404.
    expectProblem(await grant(OWNER, "0c000000-0000-4000-8000-00000000000c", FRIEND.userId, "viewer"), 404, NOT_FOUND);
  });

  it("validate the principal and the role", async () => {
    const { handlers, grant } = await setup();
    const invalid = "urn:chlorofil:problem:validation-failed";
    expectProblem(await grant(OWNER, A, FRIEND.userId, "admin"), 400, invalid);
    expectProblem(await grant(OWNER, A, "not-a-uuid", "viewer"), 400, invalid);
    for (const principal of [{ kind: "email", email: "pm@example.com" }, { kind: "group", id: "g1" }, null]) {
      expectProblem(await handlers.createGrant(request(OWNER, { id: A }, { principal, role: "viewer" })), 400, invalid);
    }
  });

  it("upsert on card and principal, and list with the grants inherited from ancestors", async () => {
    const { handlers, grant } = await setup();
    const onRoot = (await grant(OWNER, "root", STRANGER.userId, "editor")).body as Record<string, unknown>;
    const first = (await grant(OWNER, A, FRIEND.userId, "viewer")).body as Record<string, unknown>;
    const second = (await grant(OWNER, A, FRIEND.userId, "editor")).body as Record<string, unknown>;
    expect(second["id"]).toBe(first["id"]);
    expect(second["role"]).toBe("editor");

    const onA = (await handlers.listGrants(request(FRIEND, { id: A }))).body as { items: Record<string, unknown>[] };
    expect(onA.items).toEqual([
      expect.objectContaining({ id: onRoot["id"], cardId: "root", inheritedFrom: "root", role: "editor" }),
      expect.objectContaining({ id: first["id"], cardId: A, role: "editor" }),
    ]);
    expect(onA.items[1]).not.toHaveProperty("inheritedFrom");
    const onA1 = (await handlers.listGrants(request(OWNER, { id: A1 }))).body as { items: Record<string, unknown>[] };
    expect(onA1.items.map((item) => item["inheritedFrom"])).toEqual(["root", A]);
    const onB = (await handlers.listGrants(request(OWNER, { id: B }))).body as { items: Record<string, unknown>[] };
    expect(onB.items.map((item) => item["cardId"])).toEqual(["root"]);
  });

  it("are revoked on the card that holds them", async () => {
    const { handlers, readCard, grant } = await setup();
    const made = (await grant(OWNER, A, FRIEND.userId, "viewer")).body as Record<string, unknown>;
    const grantId = made["id"] as string;
    expectProblem(await handlers.deleteGrant(request(OWNER, { id: A1, grantId })), 404, NOT_FOUND);
    expectProblem(await handlers.deleteGrant(request(OWNER, { id: A, grantId: "nope" })), 404, NOT_FOUND);
    expectProblem(await handlers.deleteGrant(request(FRIEND, { id: A, grantId })), 403, "urn:chlorofil:problem:forbidden");
    const deleted = await handlers.deleteGrant(request(OWNER, { id: A, grantId }));
    expect(deleted.status).toBe(204);
    expectProblem(await readCard(FRIEND, A), 404, NOT_FOUND);
  });
});

describe("UserDisabled and UserAnonymised", () => {
  function capture() {
    const handlers = new Map<string, (event: { name: string; userId: string }, id: string, ctx: JobContext) => Promise<void>>();
    const events = {
      publish: async () => randomUUID(),
      subscribe: (name: string, _handler: string, fn: never) => void handlers.set(name, fn),
    } as unknown as Events;
    const ctx = { actor: { kind: "system" } } as unknown as JobContext;
    return { events, fire: (name: string, userId: string) => handlers.get(name)?.({ name, userId }, randomUUID(), ctx) };
  }

  for (const name of ["UserDisabled", "UserAnonymised"]) {
    it(`${name}: every grant to or by the user vanishes, and the user's links stop working`, async () => {
      const { shares, share, readCard, grant, link, redeem } = await setup();
      const { events, fire } = capture();
      subscribeShareHandlers(events, shares);

      // To FRIEND: a direct grant on A and an owner grant on B. By FRIEND: a grant on B to STRANGER and a link on B.
      expect((await grant(OWNER, A, FRIEND.userId, "viewer")).status).toBe(201);
      expect((await grant(OWNER, B, FRIEND.userId, "owner")).status).toBe(201);
      expect((await grant(FRIEND, B, STRANGER.userId, "viewer")).status).toBe(201);
      const token = ((await link(FRIEND, B)).body as Record<string, unknown>)["token"] as string;
      // A grant OWNER made to STRANGER stays.
      expect((await grant(OWNER, A1, STRANGER.userId, "viewer")).status).toBe(201);
      expect((await share.cardsHeld(FRIEND, WS)).size).toBe(2);
      expect((await share.cardsHeld(STRANGER, WS)).size).toBe(2);

      await fire(name, FRIEND.userId);

      expect(await shares.grantsHeld(FRIEND.userId, null)).toEqual([]);
      expect((await share.cardsHeld(FRIEND, WS)).size).toBe(0);
      expectProblem(await readCard(FRIEND, A), 404, NOT_FOUND);
      expect([...(await share.cardsHeld(STRANGER, WS)).keys()]).toEqual([A1]);
      expectProblem(await redeem(STRANGER, token), 404, NOT_FOUND);
      expect(await shares.liveLinksOn(WS, B)).toEqual([]);

      // At least once: a second delivery changes nothing.
      await fire(name, FRIEND.userId);
      expect([...(await share.cardsHeld(STRANGER, WS)).keys()]).toEqual([A1]);
    });
  }

  it("UserRolesChanged: a user left without a staff role loses the direct grants to them, not their links or the grants they gave (OQ-88)", async () => {
    const { shares, share, grant, link, redeem } = await setup();
    const { events, fire } = capture();
    let staffNow = true;
    subscribeShareHandlers(events, shares, { holdsStaffRole: (userId) => Promise.resolve(userId === FRIEND.userId && staffNow) });

    expect((await grant(OWNER, A, FRIEND.userId, "viewer")).status).toBe(201);
    expect((await grant(OWNER, B, FRIEND.userId, "owner")).status).toBe(201);
    expect((await grant(FRIEND, B, STRANGER.userId, "viewer")).status).toBe(201);
    const token = ((await link(OWNER, A1)).body as Record<string, unknown>)["token"] as string;
    expect((await redeem(FRIEND, token)).status).toBe(200);

    // Still staff: a role change ends nothing.
    await fire("UserRolesChanged", FRIEND.userId);
    expect((await share.cardsHeld(FRIEND, WS)).size).toBe(3);

    staffNow = false;
    await fire("UserRolesChanged", FRIEND.userId);
    expect([...(await share.cardsHeld(FRIEND, WS)).entries()]).toEqual([[A1, expect.objectContaining({ source: { kind: "link", cardId: A1 } })]]);
    expect([...(await share.cardsHeld(STRANGER, WS)).keys()]).toEqual([B]);
    await fire("UserRolesChanged", FRIEND.userId);
    expect((await share.cardsHeld(FRIEND, WS)).size).toBe(1);
  });

  it("a grant whose role another owner changed is revoked with that owner, not with the first granter", async () => {
    const { shares, share, grant } = await setup();
    const { events, fire } = capture();
    subscribeShareHandlers(events, shares);

    // OWNER makes FRIEND an owner of the whole workspace and STRANGER a viewer of A; FRIEND then makes STRANGER an owner of A.
    expect((await grant(OWNER, "root", FRIEND.userId, "owner")).status).toBe(201);
    const first = (await grant(OWNER, A, STRANGER.userId, "viewer")).body as Record<string, unknown>;
    const changed = await grant(FRIEND, A, STRANGER.userId, "owner");
    expect(changed.status).toBe(201);
    expect((changed.body as Record<string, unknown>)["id"]).toBe(first["id"]);
    expect((await shares.directGrantsOn(WS, [A])).map((held) => held.createdBy)).toEqual([FRIEND.userId]);

    // OWNER disabled: the role on A is FRIEND's, so STRANGER keeps it.
    await fire("UserDisabled", OWNER.userId);
    expect([...(await share.cardsHeld(STRANGER, WS)).entries()]).toEqual([[A, expect.objectContaining({ role: "owner" })]]);

    // FRIEND disabled: the role FRIEND gave goes.
    await fire("UserDisabled", FRIEND.userId);
    expect((await share.cardsHeld(STRANGER, WS)).size).toBe(0);
  });
});

describe("named staff (OQ-81)", () => {
  const staff = (who: Caller): Caller => ({ ...who, roles: ["operations"], actor: { kind: "staff", userId: who.userId }, staff: true });
  const LEAD = staff(OWNER);
  const COLLEAGUE = staff(FRIEND);
  const invalid = "urn:chlorofil:problem:validation-failed";
  const forbidden = "urn:chlorofil:problem:forbidden";
  // COLLEAGUE is active staff, FRIEND's former colleague STRANGER is an agent, DISABLED a member of staff no longer active.
  const DISABLED = "01930000-0000-7000-8000-000000000004";
  const people: SharePeople = {
    find: (userId) => Promise.resolve(({
      [OWNER.userId]: { name: "Lead fixture", activeStaff: true },
      [FRIEND.userId]: { name: "Colleague fixture", activeStaff: true },
      [STRANGER.userId]: { name: "Agent fixture", activeStaff: false },
      [DISABLED]: { name: "Former fixture", activeStaff: false },
    })[userId] ?? null),
  };

  it("staff share a card, with what is inside it, with another active member of staff, named in the grant", async () => {
    const { handlers, readCard, grant } = await setup(people);
    const created = await grant(LEAD, A, COLLEAGUE.userId, "editor");
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ cardId: A, role: "editor", principal: { kind: "user", id: COLLEAGUE.userId, displayName: "Colleague fixture" } });
    expect((await readCard(COLLEAGUE, A1)).status).toBe(200);
    const listed = (await handlers.listGrants(request(COLLEAGUE, { id: A1 }))).body as { items: Record<string, unknown>[] };
    expect(listed.items).toEqual([expect.objectContaining({ inheritedFrom: A, principal: { kind: "user", id: COLLEAGUE.userId, displayName: "Colleague fixture" } })]);
    const onA = (await handlers.getEffectivePermissions(request(LEAD, { id: A }))).body as { actions: Record<string, boolean> };
    expect(onA.actions["share"]).toBe(true);
  });

  it("refuses anyone who is not active staff, the sharer themself and an unknown person", async () => {
    const { grant } = await setup(people);
    for (const userId of [STRANGER.userId, DISABLED, LEAD.userId, "01930000-0000-7000-8000-0000000000ff"]) {
      const body = expectProblem(await grant(LEAD, A, userId, "viewer"), 400, invalid);
      expect(JSON.stringify(body), userId).toContain("/principal/id");
    }
  });

  it("lets no one but staff share, and never the whole workspace", async () => {
    const { handlers, grant, link } = await setup(people);
    // OWNER owns the workspace but holds no staff role.
    expectProblem(await grant(OWNER, A, COLLEAGUE.userId, "viewer"), 403, forbidden);
    expectProblem(await link(OWNER, A), 403, forbidden);
    const asAgent = (await handlers.getEffectivePermissions(request(OWNER, { id: A }))).body as { role: string; actions: Record<string, boolean> };
    expect(asAgent).toMatchObject({ role: "owner", actions: { share: false } });
    expectProblem(await grant(LEAD, "root", COLLEAGUE.userId, "viewer"), 403, forbidden);
    expectProblem(await link(LEAD, "root"), 403, forbidden);
    const onRoot = (await handlers.getEffectivePermissions(request(LEAD, { id: "root" }))).body as { actions: Record<string, boolean> };
    expect(onRoot.actions["share"]).toBe(false);
  });
});
