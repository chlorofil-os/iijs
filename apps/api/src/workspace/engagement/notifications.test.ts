// WS-05 engagement (specs/19 "## WS-05"): scheduled notifications with `deliverAt` and `key`
// (behaviour 1, doc 13 §2 renewal reminders), the inbox, preferences and the exported
// notify / cancel, over the contract operations createNotification, listScheduledNotifications,
// cancelScheduledNotification, listNotifications, markNotificationsRead, deleteNotification,
// getNotificationPreferences and putNotificationPreferences (`@chlorofil-os/core`
// dist/contract/openapi.d.ts). Run against the in-memory doubles of harness.ts.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { HandlerRequest, HandlerResponse } from "../http.js";
import { ADA, CHILD, GRACE, LINUS, WS, caller, fixedAccess, onCards, setup, wholeWorkspace } from "./harness.js";
import type { Harness } from "./harness.js";
import type { WebPushKeys } from "./index.js";

/** A VAPID key pair: Web Push is offered only with one (OQ-82). */
function vapidKeys(): WebPushKeys {
  const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x ?? "", "base64url"), Buffer.from(jwk.y ?? "", "base64url")]);
  return { publicKey: point.toString("base64url"), privateKey: jwk.d ?? "", subject: "mailto:ops@example.com" };
}

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: { ws: WS }, query: {}, headers: {}, ...part };
}

function expectProblem(response: HandlerResponse, status: number, type: string): Record<string, unknown> {
  expect(response.status).toBe(status);
  expect(response.headers["content-type"]).toBe("application/problem+json");
  const body = response.body as Record<string, unknown>;
  expect(body).toMatchObject({ type, status });
  return body;
}

async function post(h: Harness, body: unknown, as = ADA): Promise<HandlerResponse> {
  return h.engagement.handlers.createNotification(request({ body, caller: caller(as) }));
}

async function inbox(h: Harness, user: string): Promise<{ items: Record<string, unknown>[]; unread: number }> {
  const response = await h.engagement.handlers.listNotifications(request({ params: {}, caller: caller(user) }));
  expect(response.status).toBe(200);
  return response.body as { items: Record<string, unknown>[]; unread: number };
}

async function scheduled(h: Harness): Promise<Record<string, unknown>[]> {
  const response = await h.engagement.handlers.listScheduledNotifications(request({ caller: caller(ADA) }));
  expect(response.status).toBe(200);
  return (response.body as { items: Record<string, unknown>[] }).items;
}

const reminder = (text: string, deliverAt: string) => ({
  recipients: { principals: [GRACE] },
  kind: "reminder",
  level: "info",
  text,
  cardId: CHILD,
  deliverAt,
  key: "renewal:policy-1",
});

describe("scheduled notifications (behaviour 1)", () => {
  it("the same key twice leaves one pending notification, and only the second is delivered", async () => {
    const h = await setup();
    const first = await post(h, reminder("Renewal due in 30 days", "2026-11-02T08:00:00Z"));
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: "scheduled", key: "renewal:policy-1", deliverAt: "2026-11-02T08:00:00Z", recipients: 1 });
    expect((first.body as Record<string, unknown>)["replaced"]).toBeUndefined();

    const second = await post(h, reminder("Renewal due in 7 days", "2026-11-03T08:00:00Z"));
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ status: "scheduled", replaced: true, deliverAt: "2026-11-03T08:00:00Z" });

    const pending = await scheduled(h);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ key: "renewal:policy-1", text: "Renewal due in 7 days", deliverAt: "2026-11-03T08:00:00Z" });

    // Nothing is delivered before deliverAt.
    await h.jobs.drain();
    expect((await inbox(h, GRACE)).items).toHaveLength(0);

    // Past both instants: one notification, the replacement.
    h.clock.set("2026-11-04T00:00:00Z");
    await h.jobs.drainAll();
    const got = await inbox(h, GRACE);
    expect(got.items).toHaveLength(1);
    expect(got.items[0]).toMatchObject({ workspaceId: WS, kind: "reminder", level: "info", text: "Renewal due in 7 days", cardId: CHILD, readAt: null });
    expect(got.items[0]?.["actor"]).toEqual({ id: ADA });
    expect(got.unread).toBe(1);

    // Delivered: the key is free again and nothing is pending.
    expect(await scheduled(h)).toHaveLength(0);
  });

  it("cancel removes the pending notification: nothing is delivered and a second cancel is 404", async () => {
    const h = await setup();
    expect((await post(h, reminder("Renewal due", "2026-11-02T08:00:00Z"))).status).toBe(201);
    const cancelled = await h.engagement.handlers.cancelScheduledNotification(
      request({ params: { ws: WS, key: "renewal:policy-1" }, caller: caller(ADA) }),
    );
    expect(cancelled.status).toBe(204);
    expect(await scheduled(h)).toHaveLength(0);

    h.clock.set("2026-11-04T00:00:00Z");
    await h.jobs.drainAll();
    expect((await inbox(h, GRACE)).items).toHaveLength(0);

    const again = await h.engagement.handlers.cancelScheduledNotification(
      request({ params: { ws: WS, key: "renewal:policy-1" }, caller: caller(ADA) }),
    );
    expectProblem(again, 404, "urn:chlorofil:problem:not-found");
  });

  it("cancel with cardId only cancels a notification about that card", async () => {
    const h = await setup();
    expect((await post(h, reminder("Renewal due", "2026-11-02T08:00:00Z"))).status).toBe(201);
    const other = await h.engagement.handlers.cancelScheduledNotification(
      request({ params: { ws: WS, key: "renewal:policy-1" }, query: { cardId: "root" }, caller: caller(ADA) }),
    );
    expectProblem(other, 404, "urn:chlorofil:problem:not-found");
    expect(await scheduled(h)).toHaveLength(1);
  });

  it("a deliverAt in the past delivers at once", async () => {
    const h = await setup();
    const response = await post(h, reminder("Overdue", "2026-10-01T00:00:00Z"));
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ status: "delivered", recipients: 1 });
    await h.jobs.drain();
    expect((await inbox(h, GRACE)).items).toHaveLength(1);
    expect(await scheduled(h)).toHaveLength(0);
  });

  it("recipients.workspace reaches every person of the workspace, the sender included", async () => {
    const h = await setup();
    const response = await post(h, { recipients: { workspace: true }, kind: "announcement", level: "success", text: "Tariff published" });
    expect(response.body).toEqual({ status: "delivered", recipients: 3 });
    await h.jobs.drain();
    expect((await inbox(h, ADA)).items).toHaveLength(1);
    expect((await inbox(h, GRACE)).items).toHaveLength(1);
  });
});

describe("scheduled notifications: who lists and cancels (L4, specs/08 deny by default)", () => {
  const views = {
    [ADA]: wholeWorkspace("owner"),
    [GRACE]: wholeWorkspace("editor"),
    [LINUS]: wholeWorkspace("viewer"),
  };

  async function cancelAs(h: Harness, user: string, key: string) {
    return h.engagement.handlers.cancelScheduledNotification(request({ params: { ws: WS, key }, caller: caller(user) }));
  }

  async function listAs(h: Harness, user: string): Promise<Record<string, unknown>[]> {
    const response = await h.engagement.handlers.listScheduledNotifications(request({ caller: caller(user) }));
    expect(response.status).toBe(200);
    return (response.body as { items: Record<string, unknown>[] }).items;
  }

  it("a viewer cannot cancel a reminder someone else scheduled (403), and it is still delivered", async () => {
    const h = await setup({ access: fixedAccess(views) });
    // A domain module (POL-05) schedules a renewal reminder to Grace.
    await h.engagement.notify(null, { workspaceId: WS, userId: GRACE, kind: "renewal.due", key: "renewal:p1", deliverAt: "2026-11-05T03:30:00Z", title: "Policy renewal due" });
    expectProblem(await cancelAs(h, LINUS, "renewal:p1"), 403, "urn:chlorofil:problem:forbidden");
    h.clock.set("2026-11-06T00:00:00Z");
    await h.jobs.drainAll();
    expect((await inbox(h, GRACE)).items).toHaveLength(1);
  });

  it("an editor of the card, or the sender, cancels", async () => {
    const h = await setup({ access: fixedAccess(views) });
    await h.engagement.notify(null, { workspaceId: WS, userId: ADA, kind: "renewal.due", key: "renewal:p1", deliverAt: "2026-11-05T03:30:00Z", title: "Due" });
    expect((await cancelAs(h, GRACE, "renewal:p1")).status).toBe(204);

    // Linus is only a viewer, but he sent this one.
    const h2 = await setup({ access: fixedAccess(views) });
    expect((await post(h2, reminder("Mine", "2026-11-02T08:00:00Z"), LINUS)).status).toBe(201);
    expect((await cancelAs(h2, LINUS, "renewal:policy-1")).status).toBe(204);
  });

  it("a holder of a grant on one card lists and cancels only what is about cards it can read", async () => {
    const access = fixedAccess({ ...views, [LINUS]: onCards({ [CHILD]: "editor" }) });
    const h = await setup({ access });
    // One about CHILD, one about the root (no cardId).
    await h.engagement.notify(null, { workspaceId: WS, userId: GRACE, kind: "renewal.due", key: "about-child", deliverAt: "2026-11-05T03:30:00Z", title: "Child", cardId: CHILD });
    await h.engagement.notify(null, { workspaceId: WS, userId: GRACE, kind: "renewal.due", key: "about-root", deliverAt: "2026-11-05T03:30:00Z", title: "Root" });
    expect((await listAs(h, LINUS)).map((item) => item["key"])).toEqual(["about-child"]);
    expect((await listAs(h, ADA)).map((item) => item["key"]).sort()).toEqual(["about-child", "about-root"]);
    expectProblem(await cancelAs(h, LINUS, "about-root"), 403, "urn:chlorofil:problem:forbidden");
    expect((await cancelAs(h, LINUS, "about-child")).status).toBe(204);
  });

  it("a caller who does not reach the workspace gets the same 404 as an unknown workspace", async () => {
    const h = await setup({ access: fixedAccess(views) });
    const stranger = "0190a000-0000-7000-8000-0000000000d4";
    const listed = await h.engagement.handlers.listScheduledNotifications(request({ caller: caller(stranger) }));
    expectProblem(listed, 404, "urn:chlorofil:problem:not-found");
    expectProblem(await cancelAs(h, stranger, "renewal:p1"), 404, "urn:chlorofil:problem:not-found");
  });
});

describe("recipients are checked again when a notification is delivered", () => {
  it("a recipient who left the workspace before deliverAt gets no inbox row and no channel delivery", async () => {
    const people = [
      { id: GRACE, name: "Grace Hopper" },
      { id: ADA, name: "Ada Lovelace" },
    ];
    const h = await setup({ people });
    const hook = await h.engagement.handlers.createChannel(
      request({ params: {}, body: { kind: "webhook", config: { url: "https://hooks.example.com/g", secret: "0123456789abcdef-grace" } }, caller: caller(GRACE) }),
    );
    expect(hook.status).toBe(201);
    expect((await post(h, reminder("Renewal due", "2026-11-30T08:00:00Z"))).status).toBe(201);

    // Grace loses her role before the reminder is due.
    people.splice(0, 1);
    h.clock.set("2026-12-01T00:00:00Z");
    await h.jobs.drainAll();
    expect(h.repository.state.inbox.size).toBe(0);
    expect(h.repository.state.deliveries.size).toBe(0);
    expect(h.calls).toHaveLength(0);
  });

  it("the exported notify() to a user without access to the workspace delivers nothing", async () => {
    const h = await setup();
    const stranger = "0190a000-0000-7000-8000-0000000000d4";
    await h.engagement.notify(null, { workspaceId: WS, userId: stranger, kind: "payout.paid", title: "Payout paid" });
    await h.jobs.drain();
    expect(h.repository.state.inbox.size).toBe(0);
  });

  it("a notification scheduled in a workspace archived before deliverAt is taken and reaches nobody (WS-07)", async () => {
    const h = await setup();
    const hook = await h.engagement.handlers.createChannel(
      request({ params: {}, body: { kind: "webhook", config: { url: "https://hooks.example.com/g", secret: "0123456789abcdef-grace" } }, caller: caller(GRACE) }),
    );
    expect(hook.status).toBe(201);
    expect((await post(h, reminder("Renewal due", "2026-11-30T08:00:00Z"))).status).toBe(201);
    expect(await scheduled(h)).toHaveLength(1);

    // The owner deletes their account: WS-07 archives the workspace.
    h.archived.add(WS);
    h.clock.set("2026-12-01T00:00:00Z");
    await h.jobs.drainAll();
    expect(h.repository.state.pending.size).toBe(0);
    expect(h.repository.state.inbox.size).toBe(0);
    expect(h.repository.state.deliveries.size).toBe(0);
    expect(h.calls).toHaveLength(0);
  });
});

describe("createNotification validation", () => {
  it("refuses a recipient without access to the workspace with 400 and a pointer", async () => {
    const h = await setup();
    const body = expectProblem(
      await post(h, { recipients: { principals: [GRACE, "0190a000-0000-7000-8000-0000000000ff"] }, kind: "reminder", level: "info", text: "x" }),
      400,
      "urn:chlorofil:problem:validation-failed",
    );
    expect(body["errors"]).toEqual([{ pointer: "/recipients/principals/1", detail: expect.any(String) }]);
  });

  it("refuses an unknown member, a bad level, an empty text and a bad key", async () => {
    const h = await setup();
    const base = { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text: "x" };
    const cases: [unknown, string][] = [
      [{ ...base, extra: 1 }, "/extra"],
      [{ ...base, level: "loud" }, "/level"],
      [{ ...base, text: "" }, "/text"],
      [{ ...base, key: "has space" }, "/key"],
      [{ ...base, kind: "Not A Kind" }, "/kind"],
      [{ ...base, deliverAt: "tomorrow" }, "/deliverAt"],
      [{ ...base, recipients: {} }, "/recipients"],
    ];
    for (const [input, pointer] of cases) {
      const problem = expectProblem(await post(h, input), 400, "urn:chlorofil:problem:validation-failed");
      expect((problem["errors"] as { pointer: string }[])[0]?.pointer).toBe(pointer);
    }
  });

  it("is 404 for an unknown card and 401 without a caller", async () => {
    const h = await setup();
    const base = { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text: "x" };
    expectProblem(await post(h, { ...base, cardId: "99999999-1234-4567-89ab-123456789abc" }), 404, "urn:chlorofil:problem:not-found");
    expectProblem(
      await h.engagement.handlers.createNotification(request({ body: base, caller: null })),
      401,
      "urn:chlorofil:problem:unauthenticated",
    );
  });
});

describe("the exported notify and cancel (domain modules)", () => {
  it("notify with the same key replaces the pending one; cancel removes it", async () => {
    const h = await setup();
    const input = { workspaceId: WS, userId: GRACE, kind: "renewal.due", key: "renewal:p1", deliverAt: "2026-11-05T03:30:00Z", title: "Policy renewal due" };
    await h.engagement.notify(null, input);
    await h.engagement.notify(null, { ...input, title: "Policy renewal due tomorrow" });
    const pending = await scheduled(h);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ key: "renewal:p1", text: "Policy renewal due tomorrow", recipients: { principals: [GRACE] } });
    expect(pending[0]?.["createdBy"]).toBeUndefined();

    await h.engagement.cancel(null, WS, "renewal:p1");
    expect(await scheduled(h)).toHaveLength(0);
    h.clock.set("2026-11-06T00:00:00Z");
    await h.jobs.drainAll();
    expect((await inbox(h, GRACE)).items).toHaveLength(0);
  });

  it("notify without deliverAt delivers at once, as the server's own kind (no actor)", async () => {
    const h = await setup();
    await h.engagement.notify(null, { workspaceId: WS, userId: GRACE, kind: "payout.paid", title: "Payout paid", cardId: CHILD });
    await h.jobs.drain();
    const got = await inbox(h, GRACE);
    expect(got.items).toHaveLength(1);
    expect(got.items[0]).toMatchObject({ kind: "payout.paid", text: "Payout paid", cardId: CHILD, level: "info" });
    expect(got.items[0]?.["actor"]).toBeUndefined();
  });

  it("cancel of a key with nothing pending does nothing", async () => {
    const h = await setup();
    await expect(h.engagement.cancel(null, WS, "nothing:here")).resolves.toBeUndefined();
  });
});

describe("inbox", () => {
  it("lists newest first, marks read by id and by time, and deletes", async () => {
    const h = await setup();
    for (const text of ["one", "two", "three"]) {
      await post(h, { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text });
      h.clock.advance(1000);
    }
    await h.jobs.drain();
    let got = await inbox(h, GRACE);
    expect(got.items.map((n) => n["text"])).toEqual(["three", "two", "one"]);
    expect(got.unread).toBe(3);

    const ids = got.items.map((n) => String(n["id"]));
    const read = await h.engagement.handlers.markNotificationsRead(request({ params: {}, body: { ids: [ids[2], "unknown"] }, caller: caller(GRACE) }));
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ ids: [ids[2]] });
    // Idempotent: already read is ignored.
    const again = await h.engagement.handlers.markNotificationsRead(request({ params: {}, body: { ids: [ids[2]] }, caller: caller(GRACE) }));
    expect(again.body).toEqual({ ids: [] });

    const before = await h.engagement.handlers.markNotificationsRead(
      request({ params: {}, body: { before: h.clock.now().toISOString() }, caller: caller(GRACE) }),
    );
    expect((before.body as { ids: string[] }).ids.sort()).toEqual([ids[0], ids[1]].sort());

    got = await inbox(h, GRACE);
    expect(got.unread).toBe(0);
    const unreadOnly = await h.engagement.handlers.listNotifications(request({ params: {}, query: { unread: "true" }, caller: caller(GRACE) }));
    expect((unreadOnly.body as { items: unknown[] }).items).toHaveLength(0);

    // Another user cannot delete it; the owner can, once.
    const del = (as: string) =>
      h.engagement.handlers.deleteNotification(request({ params: { notificationId: String(ids[0]) }, caller: caller(as) }));
    expectProblem(await del(ADA), 404, "urn:chlorofil:problem:not-found");
    expect((await del(GRACE)).status).toBe(204);
    expectProblem(await del(GRACE), 404, "urn:chlorofil:problem:not-found");
  });

  it("pages with next", async () => {
    const h = await setup();
    for (const text of ["a", "b", "c"]) await post(h, { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text });
    await h.jobs.drain();
    const first = await h.engagement.handlers.listNotifications(request({ params: {}, query: { limit: "2" }, caller: caller(GRACE) }));
    const page = first.body as { items: { text: string }[]; next: string | null };
    expect(page.items.map((n) => n.text)).toEqual(["c", "b"]);
    expect(page.next).toEqual(expect.any(String));
    const second = await h.engagement.handlers.listNotifications(
      request({ params: {}, query: { limit: "2", cursor: page.next ?? "" }, caller: caller(GRACE) }),
    );
    expect((second.body as { items: { text: string }[]; next: string | null }).items.map((n) => n.text)).toEqual(["a"]);
    expect((second.body as { next: string | null }).next).toBeNull();
    expectProblem(
      await h.engagement.handlers.listNotifications(request({ params: {}, query: { cursor: "bogus" }, caller: caller(GRACE) })),
      400,
      "urn:chlorofil:problem:validation-failed",
    );
  });
});

describe("preferences", () => {
  it("defaults to everything on, instant; a kind turned off for inApp is not put in the inbox", async () => {
    const h = await setup();
    const get = await h.engagement.handlers.getNotificationPreferences(request({ params: {}, caller: caller(GRACE) }));
    expect(get.body).toEqual({ matrix: {}, digest: "instant" });

    const prefs = { matrix: { reminder: { inApp: "off" } }, digest: "instant" };
    const put = await h.engagement.handlers.putNotificationPreferences(request({ params: {}, body: prefs, caller: caller(GRACE) }));
    expect(put.status).toBe(200);
    expect(put.body).toEqual(prefs);

    await post(h, { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text: "muted" });
    await post(h, { recipients: { principals: [GRACE] }, kind: "other", level: "info", text: "shown" });
    await h.jobs.drain();
    expect((await inbox(h, GRACE)).items.map((n) => n["text"])).toEqual(["shown"]);
  });

  it("refuses a malformed preference document", async () => {
    const h = await setup();
    const bad = await h.engagement.handlers.putNotificationPreferences(
      request({ params: {}, body: { matrix: { reminder: { inApp: "maybe" } }, digest: "instant" }, caller: caller(GRACE) }),
    );
    expect((expectProblem(bad, 400, "urn:chlorofil:problem:validation-failed")["errors"] as { pointer: string }[])[0]?.pointer).toBe(
      "/matrix/reminder/inApp",
    );
    const quiet = await h.engagement.handlers.putNotificationPreferences(
      request({ params: {}, body: { matrix: {}, digest: "instant", quietHours: { start: "25:00", end: "07:00", tz: "Asia/Kolkata" } }, caller: caller(GRACE) }),
    );
    expectProblem(quiet, 400, "urn:chlorofil:problem:validation-failed");
  });
});

describe("push subscriptions", () => {
  it("upserts on endpoint and removes by endpoint", async () => {
    const h = await setup({ webPush: vapidKeys() });
    const sub = { endpoint: "https://push.example.com/abc", keys: { p256dh: "BNc", auth: "xyz" } };
    const first = await h.engagement.handlers.createPushSubscription(request({ params: {}, body: sub, caller: caller(GRACE) }));
    expect(first.status).toBe(201);
    const second = await h.engagement.handlers.createPushSubscription(request({ params: {}, body: { ...sub, expirationTime: null }, caller: caller(GRACE) }));
    expect(second.body).toEqual(first.body);
    const removed = await h.engagement.handlers.deletePushSubscription(request({ params: {}, query: { endpoint: sub.endpoint }, caller: caller(GRACE) }));
    expect(removed.status).toBe(204);
    const bad = await h.engagement.handlers.createPushSubscription(request({ params: {}, body: { endpoint: "nope", keys: {} }, caller: caller(GRACE) }));
    expectProblem(bad, 400, "urn:chlorofil:problem:validation-failed");
  });
});
