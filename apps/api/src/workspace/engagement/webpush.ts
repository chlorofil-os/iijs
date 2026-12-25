// WS-05 engagement: Web Push sending (specs/19 "## WS-05" purpose "in-app and pushed
// notifications"; Web Push subscriptions belong to the contract, doc 06 §2). One push to one
// browser subscription:
//
//  - the payload is the one the framework's host service worker shows (chlorofil
//    test/e2e/fixtures/push-sw.js, the reference server's `pushTo`): `{ title, body, cardId?,
//    workspaceId? }` as JSON, the title being the notification kind;
//  - it is encrypted for the subscription by RFC 8291 (`aes128gcm`, RFC 8188, one record) with
//    the browser's p256dh key and auth secret, so the push service never reads it;
//  - the request is authenticated by VAPID (RFC 8292): an ES256 JWT for the endpoint's origin,
//    signed with the application server key whose public half the client subscribed with
//    (contract NotificationsInfo.webPush.vapidPublicKey).
//
// node:crypto only. The keys come from AP-00 (confirm: AP-01 has no VAPID key in its config yet;
// without keys nothing is pushed and no webPush is declared).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";
import type { ECDH, KeyObject } from "node:crypto";
import { NotifyError } from "../../platform/notify/index.js";
import { TargetRefused } from "./targets.js";
import type { FetchLike } from "./types.js";

/** The VAPID application server key pair and contact (RFC 8292 §2.1 `sub`). */
export interface WebPushKeys {
  /** The uncompressed P-256 public point, base64url (65 bytes): contract vapidPublicKey. */
  publicKey: string;
  /** The private scalar `d`, base64url (32 bytes). Secret. */
  privateKey: string;
  /** A `mailto:` or `https:` URI the push service may contact. */
  subject: string;
}

/** The browser side of one subscription, its auth secret decrypted. */
export interface PushTarget {
  endpoint: string;
  /** keys.p256dh, base64url. */
  p256dh: string;
  /** keys.auth, base64url. */
  auth: string;
}

/** What the service worker shows. */
export interface PushPayload {
  title: string;
  body: string;
  cardId?: string;
  workspaceId?: string;
}

/** The push service answered 404 or 410: the subscription is gone and is removed (RFC 8030 §7.3). */
export class SubscriptionGone extends Error {
  constructor(readonly status: number) {
    super(`push subscription gone (${status})`);
  }
}

export interface PushSender {
  readonly vapidPublicKey: string;
  send(target: PushTarget, payload: PushPayload, signal: AbortSignal): Promise<void>;
}

/** Record size of the one aes128gcm record (RFC 8188 §2.1). */
const RECORD_SIZE = 4096;
/** How long a push service keeps an undelivered push (RFC 8030 §5.2). (confirm) */
const TTL_SECONDS = 86_400;
/** VAPID JWT lifetime; RFC 8292 §2 allows up to 24 hours. */
const JWT_SECONDS = 12 * 3600;
/** Time a push service gets to answer. (confirm) */
const PUSH_TIMEOUT_MS = 10_000;

const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const fromB64u = (text: string): Buffer => Buffer.from(text, "base64url");

/**
 * The RFC 8291 body: salt (16) | rs (4) | idlen (1) | the sender's ephemeral public key (65) |
 * one encrypted record (the plaintext, the last-record delimiter 0x02, the GCM tag). `local` and
 * `salt` are drawn fresh per message; tests pass their own.
 */
export function encryptPushPayload(plaintext: Uint8Array, p256dh: string, auth: string, local?: ECDH, salt: Buffer = randomBytes(16)): Buffer {
  const uaPublic = fromB64u(p256dh);
  const authSecret = fromB64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new NotifyError("invalid_target", "p256dh is not an uncompressed P-256 point");
  if (authSecret.length < 16) throw new NotifyError("invalid_target", "auth secret is too short");
  const ecdh = local ?? createECDH("prime256v1");
  if (local === undefined) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "latin1"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "latin1"), 12));
  const record = Buffer.concat([Buffer.from(plaintext), Buffer.from([2])]);
  if (record.length + 16 > RECORD_SIZE) throw new NotifyError("provider_failed", "push payload is too large");
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const sealed = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, sealed]);
}

function privateKeyOf(keys: WebPushKeys): KeyObject {
  const point = fromB64u(keys.publicKey);
  if (point.length !== 65 || point[0] !== 4) throw new NotifyError("provider_not_configured", "VAPID public key is not an uncompressed P-256 point");
  return createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33, 65)) },
    format: "jwk",
  });
}

/** `vapid t=<JWT>, k=<public key>` for `endpoint` (RFC 8292 §3). */
export function vapidAuthorization(endpoint: string, keys: WebPushKeys, at: Date, key: KeyObject = privateKeyOf(keys)): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(at.getTime() / 1000) + JWT_SECONDS, sub: keys.subject })));
  const signed = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(signed), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${signed}.${b64u(signature)}, k=${keys.publicKey}`;
}

/** Sends pushes with `keys` through `fetchImpl`. Redirects are not followed. */
export function webPushSender(keys: WebPushKeys, fetchImpl: FetchLike, now: () => Date): PushSender {
  const key = privateKeyOf(keys);
  return {
    vapidPublicKey: keys.publicKey,
    async send(target, payload, signal) {
      if (!/^https:\/\//i.test(target.endpoint)) throw new NotifyError("invalid_target", "push endpoint is not https");
      const body = encryptPushPayload(Buffer.from(JSON.stringify(payload), "utf8"), target.p256dh, target.auth);
      let response: { ok: boolean; status: number };
      try {
        response = await fetchImpl(target.endpoint, {
          method: "POST",
          headers: {
            authorization: vapidAuthorization(target.endpoint, keys, now(), key),
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: String(TTL_SECONDS),
            urgency: "normal",
          },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(PUSH_TIMEOUT_MS)]),
          redirect: "manual",
        });
      } catch (error) {
        if (error instanceof TargetRefused) throw new NotifyError("invalid_target", "push endpoint refused", { cause: error });
        throw new NotifyError("provider_failed", "push request failed", { cause: error });
      }
      if (response.status === 404 || response.status === 410) throw new SubscriptionGone(response.status);
      if (!response.ok) throw new NotifyError("provider_failed", `push service answered ${response.status}`);
    },
  };
}
