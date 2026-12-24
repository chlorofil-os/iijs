// WS-05 engagement: the in-app channel of AP-13 (doc 14 §6 `InAppChannel`; inapp.ts). A notification AP-13 queues
// lands once in the recipient's inbox, whatever the number of runs of its job; nobody outside the workspace, nothing
// in an archived workspace and nothing the recipient turned off for `inApp`. Run against the in-memory doubles of
// harness.ts; inbox reads go through the contract operation listNotifications.
import { describe, expect, it } from "vitest";
import { ADA, GRACE, WS, caller, setup } from "./harness.js";
import type { Harness } from "./harness.js";
import { createInAppChannel, inAppNotificationId } from "./index.js";
import type { InAppInput } from "./index.js";

const OUTSIDER = "0190a000-0000-7000-8000-0000000000d4";

const paid: InAppInput = {
  workspaceId: WS,
  userId: GRACE,
  kind: "payout-paid",
  level: "success",
  text: "Your payout INV/2026-27/0007 of Rs. 12500.50 has been paid. Your statement is available on calc-v2.",
  sourceKey: "notify.deliver:4f1c2b3a-0f9e-4d8c-b7a6-123456789012",
  at: "2026-11-01T05:30:00.000Z",
};

function channel(h: Harness) {
  return createInAppChannel({ repository: h.repository, audience: h.audience });
}

async function inbox(h: Harness, user: string): Promise<Record<string, unknown>[]> {
  const response = await h.engagement.handlers.listNotifications({ params: {}, query: {}, headers: {}, caller: caller(user) });
  expect(response.status).toBe(200);
  return (response.body as { items: Record<string, unknown>[] }).items;
}

describe("in-app channel (AP-13 → WS-05 inbox)", () => {
  it("writes the notification into the recipient's inbox as the server's own, unread, at the instant it was queued", async () => {
    const h = await setup();
    expect(await channel(h)(null, paid)).toBe("delivered");
    const items = await inbox(h, GRACE);
    expect(items).toEqual([
      {
        id: inAppNotificationId(paid.at, paid.sourceKey, GRACE),
        workspaceId: WS,
        kind: "payout-paid",
        level: "success",
        text: paid.text,
        createdAt: "2026-11-01T05:30:00.000Z",
        readAt: null,
      },
    ]);
    expect(await inbox(h, ADA)).toEqual([]);
  });

  it("adds nothing when the same source is handed again (a retried job)", async () => {
    const h = await setup();
    const deliver = channel(h);
    expect(await deliver(null, paid)).toBe("delivered");
    expect(await deliver(null, { ...paid, text: "Something else" })).toBe("duplicate");
    const items = await inbox(h, GRACE);
    expect(items).toHaveLength(1);
    expect(items[0]?.["text"]).toBe(paid.text);
  });

  it("gives each source and each recipient a notification of its own", async () => {
    const h = await setup();
    const deliver = channel(h);
    expect(await deliver(null, paid)).toBe("delivered");
    expect(await deliver(null, { ...paid, sourceKey: "notify.deliver:5f1c2b3a-0f9e-4d8c-b7a6-123456789012" })).toBe("delivered");
    expect(await deliver(null, { ...paid, userId: ADA })).toBe("delivered");
    expect(await inbox(h, GRACE)).toHaveLength(2);
    expect(await inbox(h, ADA)).toHaveLength(1);
  });

  it("writes nothing, and fails nothing, for a recipient outside the workspace or a workspace nobody reaches", async () => {
    const h = await setup();
    const deliver = channel(h);
    expect(await deliver(null, { ...paid, userId: OUTSIDER })).toBe("no_access");
    expect(await deliver(null, { ...paid, workspaceId: "3f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10" })).toBe("no_access");
    expect(h.repository.state.inbox.size).toBe(0);
  });

  it("writes nothing into an archived workspace", async () => {
    const h = await setup();
    h.archived.add(WS);
    expect(await channel(h)(null, paid)).toBe("archived");
    expect(h.repository.state.inbox.size).toBe(0);
  });

  it("writes nothing the recipient turned off for inApp, by kind or for every kind (behaviour 6)", async () => {
    const h = await setup();
    const deliver = channel(h);
    await h.repository.run(null, (tx) => tx.putPreferences(GRACE, { matrix: { "payout-paid": { inApp: "off" } }, digest: "instant" }));
    expect(await deliver(null, paid)).toBe("muted");
    expect(await deliver(null, { ...paid, kind: "policy-booked" })).toBe("delivered");
    await h.repository.run(null, (tx) => tx.putPreferences(ADA, { matrix: { "*": { inApp: "off" } }, digest: "instant" }));
    expect(await deliver(null, { ...paid, userId: ADA })).toBe("muted");
    expect((await inbox(h, GRACE)).map((item) => item["kind"])).toEqual(["policy-booked"]);
    expect(await inbox(h, ADA)).toEqual([]);
  });

  it("cuts a long text to the inbox's 500 characters", async () => {
    const h = await setup();
    expect(await channel(h)(null, { ...paid, text: "x".repeat(600) })).toBe("delivered");
    const text = String((await inbox(h, GRACE))[0]?.["text"]);
    expect([...text]).toHaveLength(500);
    expect(text.endsWith("…")).toBe(true);
  });

  it("refuses a kind that is not a contract NotificationKind", async () => {
    const h = await setup();
    await expect(channel(h)(null, { ...paid, kind: "payout_paid" })).rejects.toThrow(TypeError);
  });
});

describe("inAppNotificationId", () => {
  it("is a UUID v7 of the instant, the same for one source and recipient and another for any other", () => {
    const id = inAppNotificationId(paid.at, paid.sourceKey, GRACE);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16)).toBe(Date.parse(paid.at));
    expect(inAppNotificationId(paid.at, paid.sourceKey, GRACE.toUpperCase())).toBe(id);
    expect(inAppNotificationId(paid.at, `${paid.sourceKey}x`, GRACE)).not.toBe(id);
    expect(inAppNotificationId(paid.at, paid.sourceKey, ADA)).not.toBe(id);
  });

  it("sorts by the instant, so the inbox stays in time order", () => {
    const earlier = inAppNotificationId("2026-11-01T05:30:00.000Z", "notify.deliver:b", GRACE);
    const later = inAppNotificationId("2026-11-01T05:30:00.001Z", "notify.deliver:a", GRACE);
    expect(earlier < later).toBe(true);
  });
});
