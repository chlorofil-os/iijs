// WS-05 engagement (specs/19 "## WS-05"): connectors and channels (behaviours 2 and 3: every
// attempt in the delivery log, signed webhook bodies, secrets stored encrypted), the delivery job's
// retry with backoff into the dead-letter queue, the people directory (behaviour 4), card watches
// and the activity feed, over the contract operations listChannels, createChannel, updateChannel,
// deleteChannel, testChannel, connectChannel, the workspace channel variants, listPeople,
// listWatches, putWatch, deleteWatch and listActivity. Run against the doubles of harness.ts.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deadLetterOf } from "../../platform/jobs/index.js";
import type { HandlerRequest, HandlerResponse } from "../http.js";
import { ADA, CHILD, GRACE, GRANDCHILD, LINUS, WS, caller, fixedAccess, onCards, setup, wholeWorkspace } from "./harness.js";
import type { Harness } from "./harness.js";
import { CHANNEL_QUEUE, DELIVER_QUEUE, signWebhookBody } from "./index.js";

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: {}, query: {}, headers: {}, ...part };
}

function expectProblem(response: HandlerResponse, status: number, type: string): Record<string, unknown> {
  expect(response.status).toBe(status);
  expect(response.headers["content-type"]).toBe("application/problem+json");
  const body = response.body as Record<string, unknown>;
  expect(body).toMatchObject({ type, status });
  return body;
}

const SECRET = "0123456789abcdef-signing";
const HOOK = { kind: "webhook", title: "CI hook", config: { url: "https://hooks.example.com/c", secret: SECRET } };

async function createHook(h: Harness, as = GRACE): Promise<Record<string, unknown>> {
  const response = await h.engagement.handlers.createChannel(request({ body: HOOK, caller: caller(as) }));
  expect(response.status).toBe(201);
  return response.body as Record<string, unknown>;
}

async function notifyGrace(h: Harness, text = "Renewal due"): Promise<void> {
  const response = await h.engagement.handlers.createNotification(
    request({ params: { ws: WS }, body: { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text }, caller: caller(ADA) }),
  );
  expect(response.status).toBe(201);
}

describe("connectors", () => {
  it("declares the built-in inbox and the webhook form connector with its config schema and secret fields", async () => {
    const h = await setup();
    const connectors = h.engagement.connectors();
    expect(connectors.map((c) => c.kind)).toEqual(["inApp", "webhook"]);
    const webhook = connectors.find((c) => c.kind === "webhook");
    expect(webhook).toMatchObject({ connect: "form", secretFields: ["secret"], targets: ["user", "workspace"] });
    expect(webhook?.configSchema).toMatchObject({ type: "object", required: ["url", "secret"], additionalProperties: false });
  });

  it("creates a channel without returning its secret and stores the secret only encrypted", async () => {
    const h = await setup();
    const channel = await createHook(h);
    expect(channel).toMatchObject({ kind: "webhook", title: "CI hook", target: "user", config: { url: "https://hooks.example.com/c" }, enabled: true, status: "active" });
    expect(JSON.stringify(channel)).not.toContain(SECRET);
    const stored = h.repository.state.channels.get(String(channel["id"]));
    expect(JSON.stringify(stored?.config)).not.toContain(SECRET);
    expect(Buffer.from(stored?.secretsEncrypted ?? new Uint8Array()).toString("utf8")).not.toContain(SECRET);

    const list = await h.engagement.handlers.listChannels(request({ caller: caller(GRACE) }));
    expect(list.body).toEqual({ items: [channel] });
    // Another user's list does not show it.
    expect((await h.engagement.handlers.listChannels(request({ caller: caller(ADA) }))).body).toEqual({ items: [] });
  });

  it("refuses a config that fails the connector's configSchema with field pointers into /config", async () => {
    const h = await setup();
    const cases: [unknown, string][] = [
      [{ kind: "webhook", config: { url: "http://hooks.example.com/c", secret: SECRET } }, "/config/url"],
      [{ kind: "webhook", config: { url: "https://hooks.example.com/c" } }, "/config/secret"],
      [{ kind: "webhook", config: { url: "https://hooks.example.com/c", secret: "short" } }, "/config/secret"],
      [{ kind: "webhook", config: { url: "https://hooks.example.com/c", secret: SECRET, extra: 1 } }, "/config/extra"],
      [{ kind: "carrier-pigeon", config: {} }, "/kind"],
      [{ kind: "inApp", config: {} }, "/kind"],
    ];
    for (const [body, pointer] of cases) {
      const problem = expectProblem(
        await h.engagement.handlers.createChannel(request({ body, caller: caller(GRACE) })),
        400,
        "urn:chlorofil:problem:validation-failed",
      );
      expect((problem["errors"] as { pointer: string }[])[0]?.pointer).toBe(pointer);
    }
  });

  it("patches a channel, keeping an omitted secret field", async () => {
    const h = await setup();
    const channel = await createHook(h);
    const id = String(channel["id"]);
    const patched = await h.engagement.handlers.updateChannel(
      request({ params: { channelId: id }, body: { title: "Renamed", config: { url: "https://hooks.example.com/d" } }, caller: caller(GRACE) }),
    );
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: "Renamed", config: { url: "https://hooks.example.com/d" } });

    await h.engagement.handlers.testChannel(request({ params: { channelId: id }, caller: caller(GRACE) }));
    await h.jobs.drain();
    const call = h.calls.at(-1);
    expect(call?.url).toBe("https://hooks.example.com/d");
    expect(call?.headers["x-chlorofil-signature"]).toBe(`sha256=${createHmac("sha256", SECRET).update(call?.body ?? "").digest("hex")}`);

    expectProblem(
      await h.engagement.handlers.updateChannel(request({ params: { channelId: id }, body: { title: "x" }, caller: caller(ADA) })),
      404,
      "urn:chlorofil:problem:not-found",
    );
    expect((await h.engagement.handlers.deleteChannel(request({ params: { channelId: id }, caller: caller(GRACE) }))).status).toBe(204);
    expectProblem(
      await h.engagement.handlers.deleteChannel(request({ params: { channelId: id }, caller: caller(GRACE) })),
      404,
      "urn:chlorofil:problem:not-found",
    );
  });

  it("answers 400 to an OAuth connect: no connector connects by OAuth", async () => {
    const h = await setup();
    const response = await h.engagement.handlers.connectChannel(
      request({ params: { kind: "webhook" }, body: { returnUrl: "https://app.example.com/#/settings/channels" }, caller: caller(GRACE) }),
    );
    expectProblem(response, 400, "urn:chlorofil:problem:validation-failed");
  });
});

describe("webhook delivery (behaviours 2 and 3)", () => {
  it("signs the body with HMAC-SHA256 of the channel secret in X-Chlorofil-Signature, and logs the attempt", async () => {
    const h = await setup();
    const channel = await createHook(h);
    await notifyGrace(h, "Renewal due");
    await h.jobs.drain();

    expect(h.calls).toHaveLength(1);
    const call = h.calls[0];
    expect(call?.method).toBe("POST");
    expect(call?.url).toBe("https://hooks.example.com/c");
    expect(call?.headers["content-type"]).toBe("application/json");
    const expected = `sha256=${createHmac("sha256", SECRET).update(call?.body ?? "").digest("hex")}`;
    expect(call?.headers["x-chlorofil-signature"]).toBe(expected);
    expect(signWebhookBody(call?.body ?? "", SECRET)).toBe(expected);
    const sent = JSON.parse(call?.body ?? "{}") as { type: string; notification: Record<string, unknown> };
    expect(sent.type).toBe("notification");
    expect(sent.notification).toMatchObject({ kind: "reminder", level: "info", text: "Renewal due", workspaceId: WS });
    // A different secret does not verify.
    expect(signWebhookBody(call?.body ?? "", "another-secret-of-16")).not.toBe(expected);

    const log = [...h.repository.state.deliveries.values()];
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ channelId: channel["id"], status: "sent", attemptCount: 1 });
  });

  it("a channel test delivery is signed too and answers 202", async () => {
    const h = await setup();
    const channel = await createHook(h);
    const response = await h.engagement.handlers.testChannel(request({ params: { channelId: String(channel["id"]) }, caller: caller(GRACE) }));
    expect(response.status).toBe(202);
    await h.jobs.drain();
    const sent = JSON.parse(h.calls[0]?.body ?? "{}") as { type: string };
    expect(sent.type).toBe("test");
  });

  it("a delivery failure retries with backoff, writes each attempt and lands in the dead-letter queue", async () => {
    const h = await setup();
    h.webhook.status = 503;
    await createHook(h);
    await notifyGrace(h);

    const queue = h.jobs.queues.get(CHANNEL_QUEUE);
    expect(queue?.retryBackoff).toBe(true);
    expect(queue?.retryLimit).toBeGreaterThan(0);
    expect(queue?.deadLetter).toBe(deadLetterOf(CHANNEL_QUEUE));

    await h.jobs.drainAll();
    const attempts = (queue?.retryLimit ?? 0) + 1;
    expect(h.calls).toHaveLength(attempts);
    const delays = h.jobs.retryDelays.get(CHANNEL_QUEUE) ?? [];
    expect(delays).toHaveLength(attempts - 1);
    for (let i = 1; i < delays.length; i++) expect(delays[i]).toBeGreaterThan(delays[i - 1] ?? 0);
    expect(h.jobs.dead.get(deadLetterOf(CHANNEL_QUEUE))).toHaveLength(1);

    const log = [...h.repository.state.deliveries.values()];
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ status: "failed", attemptCount: attempts, errorKind: "provider_failed" });
    // The inbox is filled whatever a channel does.
    expect(h.repository.state.inbox.size).toBe(1);
  });

  it("a delivery that fails once and then succeeds is sent on the retry", async () => {
    const h = await setup();
    h.webhook.status = 500;
    await createHook(h);
    await notifyGrace(h);
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
    h.webhook.status = 204;
    await h.jobs.drainAll();
    const log = [...h.repository.state.deliveries.values()];
    expect(log[0]).toMatchObject({ status: "sent", attemptCount: 2 });
    expect(h.jobs.dead.get(deadLetterOf(CHANNEL_QUEUE))).toBeUndefined();
  });

  it("a disabled channel or a preference turned off for it delivers nothing", async () => {
    const h = await setup();
    const channel = await createHook(h);
    const id = String(channel["id"]);
    await h.engagement.handlers.putNotificationPreferences(
      request({ body: { matrix: { reminder: { [id]: "off" } }, digest: "instant" }, caller: caller(GRACE) }),
    );
    await notifyGrace(h);
    await h.engagement.handlers.putNotificationPreferences(request({ body: { matrix: {}, digest: "instant" }, caller: caller(GRACE) }));
    await h.engagement.handlers.updateChannel(request({ params: { channelId: id }, body: { enabled: false }, caller: caller(GRACE) }));
    await notifyGrace(h);
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(0);
  });

  it("holds a channel delivery during quiet hours and sends it when they end", async () => {
    const h = await setup();
    await createHook(h);
    // 06:00 UTC is 11:30 in Asia/Kolkata, inside 11:00 to 12:00.
    await h.engagement.handlers.putNotificationPreferences(
      request({ body: { matrix: {}, digest: "instant", quietHours: { start: "11:00", end: "12:00", tz: "Asia/Kolkata" } }, caller: caller(GRACE) }),
    );
    await notifyGrace(h);
    await h.jobs.drain();
    expect(h.repository.state.inbox.size).toBe(1);
    expect(h.calls).toHaveLength(0);
    h.clock.set("2026-11-01T06:30:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
  });

  it("does not send a delivery held through quiet hours when its workspace is archived meanwhile (WS-07)", async () => {
    const h = await setup();
    await createHook(h);
    await h.engagement.handlers.putNotificationPreferences(
      request({ body: { matrix: {}, digest: "instant", quietHours: { start: "11:00", end: "12:00", tz: "Asia/Kolkata" } }, caller: caller(GRACE) }),
    );
    await notifyGrace(h);
    await h.jobs.drain();
    expect(h.calls).toHaveLength(0);
    h.archived.add(WS);
    h.clock.set("2026-11-01T06:30:00Z");
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(0);
    const log = [...h.repository.state.deliveries.values()];
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ status: "skipped", errorKind: "workspace_archived", attemptCount: 0 });
  });

  it("a workspace channel needs owner on the root and receives notifications to the workspace", async () => {
    const h = await setup();
    const created = await h.engagement.handlers.createWorkspaceChannel(request({ params: { ws: WS }, body: HOOK, caller: caller(ADA) }));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ target: "workspace", workspaceId: WS });
    const listed = await h.engagement.handlers.listWorkspaceChannels(request({ params: { ws: WS }, caller: caller(ADA) }));
    expect((listed.body as { items: unknown[] }).items).toHaveLength(1);

    // To principals only: the workspace channel is not used.
    await notifyGrace(h);
    await h.jobs.drain();
    expect(h.calls).toHaveLength(0);
    await h.engagement.handlers.createNotification(
      request({ params: { ws: WS }, body: { recipients: { workspace: true }, kind: "announcement", level: "info", text: "All" }, caller: caller(ADA) }),
    );
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
    expect(h.jobs.queues.has(DELIVER_QUEUE)).toBe(true);
  });
});

describe("digests (contract NotificationPreferences.digest)", () => {
  async function prefer(h: Harness, preferences: Record<string, unknown>): Promise<void> {
    const response = await h.engagement.handlers.putNotificationPreferences(request({ body: { matrix: {}, ...preferences }, caller: caller(GRACE) }));
    expect(response.status).toBe(200);
  }

  it("daily: every notification of the day goes out as one signed delivery at the next midnight (UTC)", async () => {
    const h = await setup();
    await createHook(h);
    await prefer(h, { digest: "daily" });
    for (const [at, text] of [["2026-11-01T06:00:00Z", "First"], ["2026-11-01T09:00:00Z", "Second"], ["2026-11-01T15:00:00Z", "Third"]] as const) {
      h.clock.set(at);
      await notifyGrace(h, text);
      await h.jobs.drain();
    }
    // The inbox fills at once; the channel waits.
    expect(h.repository.state.inbox.size).toBe(3);
    expect(h.calls).toHaveLength(0);

    h.clock.set("2026-11-01T23:59:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(0);
    h.clock.set("2026-11-02T00:00:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
    const call = h.calls[0];
    expect(call?.headers["x-chlorofil-signature"]).toBe(signWebhookBody(call?.body ?? "", SECRET));
    const sent = JSON.parse(call?.body ?? "{}") as { type: string; digest: string; notifications: Record<string, unknown>[] };
    expect(sent.type).toBe("digest");
    expect(sent.digest).toBe("daily");
    expect(sent.notifications.map((n) => n["text"])).toEqual(["First", "Second", "Third"]);
    expect(sent.notifications[0]).toMatchObject({ kind: "reminder", level: "info", workspaceId: WS });
    // Every row of the digest is logged as sent by the one attempt.
    const log = [...h.repository.state.deliveries.values()];
    expect(log).toHaveLength(3);
    for (const row of log) expect(row).toMatchObject({ status: "sent", attemptCount: 1, digest: "daily", digestAt: "2026-11-02T00:00:00.000Z" });
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(1);
  });

  it("hourly: batches by the next full hour of the quiet-hours zone, one delivery per window", async () => {
    const h = await setup();
    await createHook(h);
    // Equal start and end are no quiet hours; the zone still sets the hour (IST is UTC+05:30).
    await prefer(h, { digest: "hourly", quietHours: { start: "00:00", end: "00:00", tz: "Asia/Kolkata" } });
    await notifyGrace(h, "One");
    await h.jobs.drain();
    h.clock.set("2026-11-01T06:10:00Z");
    await notifyGrace(h, "Two");
    await h.jobs.drain();
    h.clock.set("2026-11-01T06:29:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(0);

    // 12:00 IST.
    h.clock.set("2026-11-01T06:30:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
    expect((JSON.parse(h.calls[0]?.body ?? "{}") as { notifications: unknown[] }).notifications).toHaveLength(2);

    h.clock.set("2026-11-01T06:40:00Z");
    await notifyGrace(h, "Three");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
    h.clock.set("2026-11-01T07:30:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(2);
    expect((JSON.parse(h.calls[1]?.body ?? "{}") as { notifications: Record<string, unknown>[] }).notifications.map((n) => n["text"])).toEqual(["Three"]);
  });

  it("a window that ends inside quiet hours waits for their end; a workspace channel is never batched", async () => {
    const h = await setup();
    await createHook(h);
    // 06:00 UTC is 11:30 IST: the hour closes at 12:00 IST, the quiet hours at 13:00 IST (07:30 UTC).
    await prefer(h, { digest: "hourly", quietHours: { start: "11:00", end: "13:00", tz: "Asia/Kolkata" } });
    await notifyGrace(h, "Held");
    await h.jobs.drain();
    h.clock.set("2026-11-01T06:30:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(0);
    h.clock.set("2026-11-01T07:30:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
    expect((JSON.parse(h.calls[0]?.body ?? "{}") as { type: string }).type).toBe("digest");
  });

  it("a digest leaves out the rows of a workspace archived before it is sent, and settles them as skipped (WS-07)", async () => {
    const OTHER = "3f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
    const h = await setup();
    // A second workspace Grace is in, posted to through the exported notify().
    const people = h.audience.people.bind(h.audience);
    h.audience.people = async (trx, ws) => (ws === OTHER ? [{ id: GRACE, name: "Grace Hopper" }] : people(trx, ws));
    await createHook(h);
    await prefer(h, { digest: "daily" });
    await notifyGrace(h, "From the archived one");
    await h.engagement.notify(null, { workspaceId: OTHER, userId: GRACE, kind: "reminder", title: "From the other one" });
    await h.jobs.drain();
    expect(h.repository.state.deliveries.size).toBe(2);

    h.archived.add(WS);
    h.clock.set("2026-11-02T00:00:00Z");
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(1);
    const sent = JSON.parse(h.calls[0]?.body ?? "{}") as { notifications: Record<string, unknown>[] };
    expect(sent.notifications.map((n) => n["text"])).toEqual(["From the other one"]);
    const byWorkspace = new Map([...h.repository.state.deliveries.values()].map((row) => [row.workspaceId, row]));
    expect(byWorkspace.get(OTHER)).toMatchObject({ status: "sent", attemptCount: 1 });
    expect(byWorkspace.get(WS)).toMatchObject({ status: "skipped", errorKind: "workspace_archived", attemptCount: 0 });
  });

  it("a failed digest retries every row it holds and lands once in the dead-letter queue", async () => {
    const h = await setup();
    await createHook(h);
    await prefer(h, { digest: "daily" });
    await notifyGrace(h, "A");
    await notifyGrace(h, "B");
    await h.jobs.drain();
    h.webhook.status = 503;
    await h.jobs.drainAll();
    expect(h.jobs.dead.get(deadLetterOf(CHANNEL_QUEUE))).toHaveLength(1);
    for (const row of h.repository.state.deliveries.values()) expect(row).toMatchObject({ status: "failed", errorKind: "provider_failed" });
  });
});

describe("people directory (behaviour 4)", () => {
  it("lists the people of the workspace by name, then id, with names only", async () => {
    const h = await setup();
    const response = await h.engagement.handlers.listPeople(request({ params: { ws: WS }, caller: caller(ADA) }));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      items: [
        { id: ADA, name: "Ada Lovelace" },
        { id: LINUS, name: "Ada Lovelace" },
        { id: GRACE, name: "Grace Hopper" },
      ],
    });
  });

  it("checks cardId: 400 when malformed, 404 when unknown", async () => {
    const h = await setup();
    expectProblem(
      await h.engagement.handlers.listPeople(request({ params: { ws: WS }, query: { cardId: "nope" }, caller: caller(ADA) })),
      400,
      "urn:chlorofil:problem:validation-failed",
    );
    expectProblem(
      await h.engagement.handlers.listPeople(request({ params: { ws: WS }, query: { cardId: "99999999-1234-4567-89ab-123456789abc" }, caller: caller(ADA) })),
      404,
      "urn:chlorofil:problem:not-found",
    );
    expect((await h.engagement.handlers.listPeople(request({ params: { ws: WS }, query: { cardId: CHILD }, caller: caller(ADA) }))).status).toBe(200);
  });
});

describe("card watches", () => {
  it("posting twice keeps one watch (201, then 200 with subtree updated); delete stops it", async () => {
    const h = await setup();
    const put = (subtree: boolean) =>
      h.engagement.handlers.putWatch(request({ body: { workspaceId: WS, cardId: CHILD, subtree }, caller: caller(GRACE) }));
    const first = await put(false);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ workspaceId: WS, cardId: CHILD, subtree: false });
    const second = await put(true);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ id: (first.body as { id: string }).id, subtree: true });

    const list = await h.engagement.handlers.listWatches(request({ caller: caller(GRACE) }));
    expect((list.body as { items: unknown[] }).items).toEqual([second.body]);

    const id = (first.body as { id: string }).id;
    expectProblem(await h.engagement.handlers.deleteWatch(request({ params: { watchId: id }, caller: caller(ADA) })), 404, "urn:chlorofil:problem:not-found");
    expect((await h.engagement.handlers.deleteWatch(request({ params: { watchId: id }, caller: caller(GRACE) }))).status).toBe(204);
    expect(((await h.engagement.handlers.listWatches(request({ caller: caller(GRACE) }))).body as { items: unknown[] }).items).toHaveLength(0);
  });

  it("refuses a watch on an unknown card (404) or a malformed body (400)", async () => {
    const h = await setup();
    expectProblem(
      await h.engagement.handlers.putWatch(request({ body: { workspaceId: WS, cardId: "99999999-1234-4567-89ab-123456789abc", subtree: false }, caller: caller(GRACE) })),
      404,
      "urn:chlorofil:problem:not-found",
    );
    expectProblem(
      await h.engagement.handlers.putWatch(request({ body: { workspaceId: WS, cardId: CHILD }, caller: caller(GRACE) })),
      400,
      "urn:chlorofil:problem:validation-failed",
    );
  });

  it("a write by another user gives card.changed; the watcher's own write gives nothing; a delete gives card.deleted and removes the watch", async () => {
    const h = await setup();
    await h.engagement.handlers.putWatch(request({ body: { workspaceId: WS, cardId: CHILD, subtree: true }, caller: caller(GRACE) }));

    // A write under the watched card, by Ada.
    await h.engagement.recordWrites(null, {
      workspaceId: WS,
      actorUserId: ADA,
      meta: { tool: "card.update", caller: "ui" },
      writes: [{ cardId: GRANDCHILD, op: "update", title: "Vehicle", lineage: [GRANDCHILD, CHILD, "root"] }],
    });
    // The watcher's own write.
    await h.engagement.recordWrites(null, {
      workspaceId: WS,
      actorUserId: GRACE,
      writes: [{ cardId: CHILD, op: "update", title: "Client", lineage: [CHILD, "root"] }],
    });
    // A write elsewhere.
    await h.engagement.recordWrites(null, { workspaceId: WS, actorUserId: ADA, writes: [{ cardId: "root", op: "update", title: "Book", lineage: ["root"] }] });
    await h.jobs.drain();
    let got = [...h.repository.state.inbox.values()].filter((n) => n.recipientUserId === GRACE);
    expect(got.map((n) => n.kind)).toEqual(["card.changed"]);
    expect(got[0]).toMatchObject({ cardId: GRANDCHILD, actorUserId: ADA });
    // No other user's name in the text (behaviour 5).
    expect(got[0]?.text).not.toContain("Ada");

    await h.engagement.recordWrites(null, { workspaceId: WS, actorUserId: ADA, writes: [{ cardId: CHILD, op: "delete", title: "Client", lineage: [CHILD, "root"] }] });
    await h.jobs.drain();
    got = [...h.repository.state.inbox.values()].filter((n) => n.recipientUserId === GRACE);
    expect(got.map((n) => n.kind)).toEqual(["card.changed", "card.deleted"]);
    expect(h.repository.state.watches.size).toBe(0);
  });

  it("a watch whose owner left the workspace is listed inaccessible and delivers nothing", async () => {
    // Grace watched CHILD and is no longer among the people of WS.
    const outsider = await setup({ people: [{ id: ADA, name: "Ada Lovelace" }] });
    outsider.repository.state.watches.set("w-1", {
      id: "w-1",
      userId: GRACE,
      workspaceId: WS,
      cardId: CHILD,
      subtree: false,
      createdAt: "2026-11-01T06:00:00.000Z",
    });
    const list = await outsider.engagement.handlers.listWatches(request({ caller: caller(GRACE) }));
    expect((list.body as { items: Record<string, unknown>[] }).items[0]).toMatchObject({ id: "w-1", inaccessible: true });
    await outsider.engagement.recordWrites(null, { workspaceId: WS, actorUserId: ADA, writes: [{ cardId: CHILD, op: "update", title: "Client", lineage: [CHILD, "root"] }] });
    await outsider.jobs.drain();
    expect(outsider.repository.state.inbox.size).toBe(0);
  });
});

describe("activity feed", () => {
  it("records one entry per write batch and lists newest first with filters and a cursor", async () => {
    const h = await setup();
    await h.engagement.recordWrites(null, {
      workspaceId: WS,
      actorUserId: ADA,
      meta: { tool: "card.create", auditId: "audit-1", caller: "ui" },
      writes: [{ cardId: CHILD, op: "create", title: "Client", lineage: [CHILD, "root"] }],
    });
    h.clock.advance(1000);
    await h.engagement.recordWrites(null, {
      workspaceId: WS,
      actorUserId: GRACE,
      meta: { tool: "card.move", caller: "assistant" },
      writes: [
        { cardId: GRANDCHILD, op: "move", title: "Vehicle", lineage: [GRANDCHILD, CHILD, "root"] },
        { cardId: CHILD, op: "update", title: "Client", lineage: [CHILD, "root"] },
      ],
    });
    const list = async (query: Record<string, string> = {}) => {
      const response = await h.engagement.handlers.listActivity(request({ params: { ws: WS }, query, caller: caller(ADA) }));
      expect(response.status).toBe(200);
      return response.body as { items: Record<string, unknown>[]; next?: string | null };
    };
    const all = await list();
    expect(all.items).toHaveLength(2);
    expect(all.items[0]).toMatchObject({ actor: { id: GRACE, kind: "assistant" }, operation: "update", tool: "card.move", cardIds: [GRANDCHILD, CHILD], undoable: false });
    expect(all.items[1]).toMatchObject({ actor: { id: ADA, kind: "user" }, operation: "create", tool: "card.create", auditId: "audit-1", undoable: true, cardIds: [CHILD], summary: "Created Client" });

    expect((await list({ actor: ADA })).items).toHaveLength(1);
    expect((await list({ cardId: GRANDCHILD })).items).toHaveLength(1);
    expect((await list({ since: "2026-11-01T06:00:00.500Z" })).items).toHaveLength(1);

    const page = await list({ limit: "1" });
    expect(page.items).toHaveLength(1);
    const rest = await list({ limit: "1", cursor: String(page.next) });
    expect(rest.items[0]?.["id"]).toBe(all.items[1]?.["id"]);
    expect(rest.next ?? null).toBeNull();

    expectProblem(
      await h.engagement.handlers.listActivity(request({ params: { ws: WS }, query: { since: "yesterday" }, caller: caller(ADA) })),
      400,
      "urn:chlorofil:problem:validation-failed",
    );
  });

  it("a caller with a role on one subtree sees only its cards, and a summary that names no other card", async () => {
    const h = await setup({ access: fixedAccess({ [ADA]: wholeWorkspace("owner"), [LINUS]: onCards({ [CHILD]: "viewer" }) }) });
    const gone = "42345678-1234-4567-89ab-123456789abc";
    // One batch writes the root (outside Linus's subtree) and GRANDCHILD (inside it).
    await h.engagement.recordWrites(null, {
      workspaceId: WS,
      actorUserId: ADA,
      writes: [
        { cardId: "root", op: "update", title: "Acme fleet renewal", lineage: ["root"] },
        { cardId: GRANDCHILD, op: "update", title: "Vehicle", lineage: [GRANDCHILD, CHILD, "root"] },
      ],
    });
    // One deletes a card Linus never saw; one writes the root alone.
    await h.engagement.recordWrites(null, { workspaceId: WS, actorUserId: ADA, writes: [{ cardId: gone, op: "delete", title: "Secret deal", lineage: [gone, "root"] }] });
    await h.engagement.recordWrites(null, { workspaceId: WS, actorUserId: ADA, writes: [{ cardId: "root", op: "update", title: "Acme fleet renewal", lineage: ["root"] }] });

    const asLinus = await h.engagement.handlers.listActivity(request({ params: { ws: WS }, caller: caller(LINUS) }));
    expect(asLinus.status).toBe(200);
    const items = (asLinus.body as { items: Record<string, unknown>[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ cardIds: [GRANDCHILD], summary: "Changed Vehicle" });
    expect(JSON.stringify(items)).not.toContain("Acme");
    expect(JSON.stringify(items)).not.toContain("Secret");

    const asAda = await h.engagement.handlers.listActivity(request({ params: { ws: WS }, caller: caller(ADA) }));
    const all = (asAda.body as { items: Record<string, unknown>[] }).items;
    expect(all).toHaveLength(3);
    expect(all[2]).toMatchObject({ cardIds: ["root", GRANDCHILD], summary: "Changed Acme fleet renewal, Vehicle" });
  });
});
