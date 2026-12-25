// WS-05 engagement: Web Push (specs/19 "## WS-05" purpose "in-app and pushed notifications"; Web
// Push subscriptions owned by WS-05, doc 06 §2). The fan-out pushes to every subscription of a
// recipient by their preferences (matrix channel `webPush`, quiet hours); the body is encrypted for
// the browser (RFC 8291 aes128gcm) and the request carries a VAPID JWT (RFC 8292). The test plays
// the browser: it decrypts the body with its own key and verifies the JWT with the public key.
import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes, verify } from "node:crypto";
import type { ECDH, KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deadLetterOf } from "../../platform/jobs/index.js";
import type { HandlerRequest } from "../http.js";
import { ADA, GRACE, WS, caller, setup } from "./harness.js";
import type { Harness } from "./harness.js";
import { CHANNEL_QUEUE, encryptPushPayload } from "./index.js";
import type { WebPushKeys } from "./index.js";

function request(part: Partial<HandlerRequest>): HandlerRequest {
  return { params: {}, query: {}, headers: {}, ...part };
}

const ENDPOINT = "https://push.example.net/send/abc123";

function vapid(): { keys: WebPushKeys; publicKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x ?? "", "base64url"), Buffer.from(jwk.y ?? "", "base64url")]);
  return { keys: { publicKey: point.toString("base64url"), privateKey: jwk.d ?? "", subject: "mailto:ops@example.com" }, publicKey };
}

interface Browser {
  ua: ECDH;
  auth: Buffer;
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
}

function browser(endpoint = ENDPOINT): Browser {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  return { ua, auth, subscription: { endpoint, keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } } };
}

/** The browser's side of RFC 8291: the plaintext of one aes128gcm body. */
function decrypt(body: Buffer, b: Browser): string {
  const salt = body.subarray(0, 16);
  expect(body.readUInt32BE(16)).toBe(4096);
  const idlen = body[20] ?? 0;
  const asPublic = body.subarray(21, 21 + idlen);
  const sealed = body.subarray(21 + idlen);
  const shared = b.ua.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), b.ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, b.auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "latin1"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "latin1"), 12));
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  // The last record ends with the delimiter 0x02 (RFC 8188 §2).
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

async function subscribe(h: Harness, b: Browser, as = GRACE): Promise<void> {
  const response = await h.engagement.handlers.createPushSubscription(request({ body: b.subscription, caller: caller(as) }));
  expect(response.status).toBe(201);
}

async function notifyGrace(h: Harness, text = "Renewal due"): Promise<void> {
  const response = await h.engagement.handlers.createNotification(
    request({ params: { ws: WS }, body: { recipients: { principals: [GRACE] }, kind: "reminder", level: "info", text }, caller: caller(ADA) }),
  );
  expect(response.status).toBe(201);
}

describe("Web Push", () => {
  it("pushes an encrypted payload the browser decrypts, with a VAPID JWT for the endpoint's origin", async () => {
    const { keys, publicKey } = vapid();
    const h = await setup({ webPush: keys });
    const b = browser();
    await subscribe(h, b);
    await notifyGrace(h);
    await h.jobs.drain();

    expect(h.calls).toHaveLength(1);
    const call = h.calls[0];
    expect(call?.url).toBe(ENDPOINT);
    expect(call?.headers["content-encoding"]).toBe("aes128gcm");
    expect(Number(call?.headers["ttl"])).toBeGreaterThan(0);
    const raw = Buffer.from(call?.raw as Uint8Array);
    // Nothing of the text crosses the push service in the clear.
    expect(raw.toString("latin1")).not.toContain("Renewal");
    expect(JSON.parse(decrypt(raw, b))).toEqual({ title: "reminder", body: "Renewal due", workspaceId: WS });

    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(call?.headers["authorization"] ?? "");
    expect(match).not.toBeNull();
    const [, head, claims, signature, k] = match ?? [];
    expect(k).toBe(keys.publicKey);
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature ?? "", "base64url"))).toBe(true);
    const jwt = JSON.parse(Buffer.from(claims ?? "", "base64url").toString("utf8")) as { aud: string; exp: number; sub: string };
    expect(jwt.aud).toBe("https://push.example.net");
    expect(jwt.sub).toBe("mailto:ops@example.com");
    expect(jwt.exp * 1000).toBeGreaterThan(h.clock.now().getTime());
    expect(jwt.exp * 1000 - h.clock.now().getTime()).toBeLessThanOrEqual(24 * 3600 * 1000);

    const log = [...h.repository.state.deliveries.values()];
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ channelId: null, status: "sent", attemptCount: 1 });
    expect(log[0]?.pushSubscriptionId).not.toBeNull();

    expect(h.engagement.connectors().map((c) => c.kind)).toContain("webPush");
    expect(h.engagement.webPush()).toEqual({ vapidPublicKey: keys.publicKey });
  });

  it("each encryption draws a fresh key and salt", () => {
    const b = browser();
    const one = encryptPushPayload(Buffer.from("x"), b.subscription.keys.p256dh, b.subscription.keys.auth);
    const two = encryptPushPayload(Buffer.from("x"), b.subscription.keys.p256dh, b.subscription.keys.auth);
    expect(one.subarray(0, 16).equals(two.subarray(0, 16))).toBe(false);
    expect(decrypt(one, b)).toBe("x");
  });

  it("a subscription the push service no longer knows (410) is removed, not retried", async () => {
    const h = await setup({ webPush: vapid().keys });
    await subscribe(h, browser());
    h.webhook.status = 410;
    await notifyGrace(h);
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(1);
    expect(h.repository.state.push.size).toBe(0);
    expect(h.jobs.retryDelays.get(CHANNEL_QUEUE)).toBeUndefined();
    expect(h.jobs.dead.get(deadLetterOf(CHANNEL_QUEUE))).toBeUndefined();
  });

  it("a push service error retries with backoff", async () => {
    const h = await setup({ webPush: vapid().keys });
    await subscribe(h, browser());
    h.webhook.status = 500;
    await notifyGrace(h);
    await h.jobs.drain();
    h.webhook.status = 201;
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(2);
    expect([...h.repository.state.deliveries.values()][0]).toMatchObject({ status: "sent", attemptCount: 2 });
  });

  it("the matrix turns webPush off, and quiet hours hold a push until they end", async () => {
    const h = await setup({ webPush: vapid().keys });
    await subscribe(h, browser());
    await h.engagement.handlers.putNotificationPreferences(request({ body: { matrix: { reminder: { webPush: "off" } }, digest: "instant" }, caller: caller(GRACE) }));
    await notifyGrace(h);
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(0);
    expect(h.repository.state.inbox.size).toBe(1);

    // 06:00 UTC is 11:30 in Asia/Kolkata, inside 11:00 to 12:00 (06:30 UTC).
    await h.engagement.handlers.putNotificationPreferences(
      request({ body: { matrix: {}, digest: "daily", quietHours: { start: "11:00", end: "12:00", tz: "Asia/Kolkata" } }, caller: caller(GRACE) }),
    );
    await notifyGrace(h);
    await h.jobs.drain();
    expect(h.calls).toHaveLength(0);
    // Web Push is held by quiet hours only, never batched into a digest.
    h.clock.set("2026-11-01T06:30:00Z");
    await h.jobs.drain();
    expect(h.calls).toHaveLength(1);
  });

  it("without VAPID keys nothing is pushed, no webPush is declared and no subscription is taken (OQ-82)", async () => {
    const h = await setup();
    const refused = await h.engagement.handlers.createPushSubscription(request({ body: browser().subscription, caller: caller(GRACE) }));
    expect(refused.status).toBe(501);
    expect(refused.body).toMatchObject({ type: "urn:chlorofil:problem:not-implemented", status: 501 });
    expect(h.repository.state.push.size).toBe(0);
    await notifyGrace(h);
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(0);
    expect(h.repository.state.deliveries.size).toBe(0);
    expect(h.engagement.connectors().map((c) => c.kind)).not.toContain("webPush");
    expect(h.engagement.webPush()).toBeNull();
  });

  it("refuses an endpoint that is not a public https target, at registration (OQ-82)", async () => {
    const h = await setup({ webPush: vapid().keys });
    h.dns.set("push.internal.example", ["10.0.0.7"]);
    for (const endpoint of ["https://push.internal.example/send/1", "https://127.0.0.1/send/1", "http://push.example.net/send/1", "https://push.example.net:9000/send/1"]) {
      const response = await h.engagement.handlers.createPushSubscription(request({ body: { ...browser(endpoint).subscription }, caller: caller(GRACE) }));
      expect(response.status, endpoint).toBe(400);
      expect((response.body as { errors?: { pointer: string }[] }).errors?.[0]?.pointer).toBe("/endpoint");
    }
    expect(h.repository.state.push.size).toBe(0);
  });

  it("an expired subscription gets nothing", async () => {
    const h = await setup({ webPush: vapid().keys });
    const b = browser();
    const response = await h.engagement.handlers.createPushSubscription(
      request({ body: { ...b.subscription, expirationTime: Date.parse("2026-10-31T00:00:00Z") }, caller: caller(GRACE) }),
    );
    expect(response.status).toBe(201);
    await notifyGrace(h);
    await h.jobs.drainAll();
    expect(h.calls).toHaveLength(0);
  });
});
