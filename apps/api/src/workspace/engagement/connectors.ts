// WS-05 engagement: notification connectors and their transports (specs/19 "## WS-05",
// behaviours 2 and 3; doc 13 §6 "Notification connectors: declare whatsapp (connect: form,
// configSchema, secretFields), sms, email, webhook; delivery logged; signed webhook bodies").
//
//  - A connector is declared to the client in /capabilities (contract NotificationsInfo, WS-07
//    puts `connectors()` there); a channel is created from it with a config the connector's
//    configSchema validates (the spec 07-commands §10 subset the framework's reference server
//    checks: type, enum, minLength, maxLength, pattern, format, minimum, maximum, required,
//    properties, additionalProperties).
//  - The secret fields of a config are never returned and are stored only `*_encrypted` (AP-06).
//  - A transport sends one delivery. The webhook transport is this unit's: a JSON POST signed with
//    HMAC-SHA256 of the raw body under the channel's secret, hex, in
//    `X-Chlorofil-Signature: sha256=<hex>` (contract testChannel). WhatsApp, SMS and email go
//    through AP-13 providers: AP-00 registers a transport per kind, and only a kind with a
//    registered transport is declared. (confirm: AP-13 sends templated messages only, its
//    WhatsAppProvider has sendAuthCode alone, so no free-text notification transport exists yet.)
import { createHmac } from "node:crypto";
import { NotifyError } from "../../platform/notify/index.js";
import type { ProviderRef } from "../../platform/notify/index.js";
import type { FieldError } from "../http.js";
import { isPlainObject } from "../http.js";
import { chars } from "../store/index.js";
import { TargetRefused } from "./targets.js";
import type { ChannelTarget, FetchLike, NotificationLevel } from "./types.js";

/** A connector created by form (specs/19 WS-05 LLD `ConnectorDecl`). */
export interface ConnectorDecl {
  kind: "whatsapp" | "sms" | "email" | "webhook";
  connect: "form";
  configSchema: object;
  secretFields: string[];
  /** Contract Connector.title and .targets, which the client needs too. (confirm: not in the LLD) */
  title: string;
  targets: ChannelTarget[];
}

export type ChannelKind = ConnectorDecl["kind"];

/** Contract Connector as /capabilities lists it. */
export interface Connector {
  kind: string;
  title: string;
  icon?: string;
  connect: "none" | "form" | "oauth";
  configSchema?: Record<string, unknown>;
  secretFields?: string[];
  targets: ChannelTarget[];
}

/** The inbox: built in, no channel to create. */
const IN_APP: Connector = { kind: "inApp", title: "In app", icon: "inbox", connect: "none", targets: ["user"] };
/** Web Push to every subscription of the user: built in (the reference server's declaration). */
const WEB_PUSH: Connector = { kind: "webPush", title: "Browser push", icon: "bell", connect: "none", targets: ["user"] };

/** The webhook connector (the reference server's declaration: HTTPS endpoint and signing secret). */
export const WEBHOOK: ConnectorDecl = {
  kind: "webhook",
  title: "Webhook",
  connect: "form",
  configSchema: {
    type: "object",
    properties: {
      url: { type: "string", format: "uri", pattern: "^https://", maxLength: 2048, title: "Endpoint URL", description: "HTTPS only." },
      secret: { type: "string", minLength: 16, maxLength: 128, title: "Signing secret", description: "At least 16 characters; signs each delivery (HMAC-SHA256)." },
    },
    required: ["url", "secret"],
    additionalProperties: false,
  },
  secretFields: ["secret"],
  targets: ["user", "workspace"],
};

/**
 * The AP-13 connectors. They deliver to the channel owner's own verified contact (AP-13
 * ContactResolver), so their config holds nothing: no address or number of anyone else enters a
 * channel (behaviour 5). (confirm: config fields, if a channel should name another address)
 */
const NO_CONFIG = { type: "object", properties: {}, additionalProperties: false };
export const AP13_CONNECTORS: readonly ConnectorDecl[] = [
  { kind: "whatsapp", title: "WhatsApp", connect: "form", configSchema: NO_CONFIG, secretFields: [], targets: ["user"] },
  { kind: "sms", title: "SMS", connect: "form", configSchema: NO_CONFIG, secretFields: [], targets: ["user"] },
  { kind: "email", title: "Email", connect: "form", configSchema: NO_CONFIG, secretFields: [], targets: ["user"] },
];

const ICONS: Record<ChannelKind, string> = { webhook: "webhook", whatsapp: "message-circle", sms: "message-square", email: "mail" };

/** The channel a transport delivers through, its secrets decrypted. */
export interface ChannelForDelivery {
  id: string;
  kind: ChannelKind;
  target: ChannelTarget;
  ownerUserId: string;
  workspaceId: string | null;
  config: Record<string, unknown>;
  secrets: Record<string, unknown>;
}

/** What one delivery says. */
export interface DeliveryMessage {
  /** The delivery-log id: the idempotency key a transport may pass on. */
  deliveryId: string;
  isTest: boolean;
  notificationId: string | null;
  workspaceId: string | null;
  kind: string;
  level: NotificationLevel;
  text: string;
  cardId: string | null;
  /**
   * A digest (contract NotificationPreferences.digest): every notification it batches, oldest
   * first. The fields above then sum it up (kind `digest`).
   */
  digest?: { window: "hourly" | "daily"; notifications: DigestItem[] };
}

/** One notification of a digest. */
export interface DigestItem {
  notificationId: string | null;
  workspaceId: string | null;
  kind: string;
  level: NotificationLevel;
  text: string;
  cardId: string | null;
}

/**
 * Port: sends one delivery through one channel. Throws on failure (NotifyError where it can tell
 * the kind); the delivery job then retries with backoff (AP-08).
 */
export interface ChannelTransport {
  deliver(channel: ChannelForDelivery, message: DeliveryMessage, signal: AbortSignal): Promise<ProviderRef>;
}

export type Transports = Partial<Record<ChannelKind, ChannelTransport>>;

/** The connectors declared with these transports: the inbox, the webhook, each AP-13 kind wired. */
export function declaredConnectors(transports: Transports): ConnectorDecl[] {
  return [WEBHOOK, ...AP13_CONNECTORS].filter((decl) => transports[decl.kind] !== undefined);
}

/** Contract Connector list for /capabilities `notifications.connectors`. */
export function contractConnectors(declared: readonly ConnectorDecl[], webPush = false): Connector[] {
  return [
    IN_APP,
    ...(webPush ? [WEB_PUSH] : []),
    ...declared.map((decl) => ({
      kind: decl.kind,
      title: decl.title,
      icon: ICONS[decl.kind],
      connect: decl.connect,
      configSchema: decl.configSchema as Record<string, unknown>,
      secretFields: [...decl.secretFields],
      targets: [...decl.targets],
    })),
  ];
}

// ---------------------------------------------------------------- config validation

const FORMATS: Record<string, RegExp> = {
  uri: /^[a-z][a-z0-9+.-]*:[^\s]+$/i,
  email: /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  date: /^\d{4}-\d{2}-\d{2}$/,
  "date-time": /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i,
};

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean;
};

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

/** The first way `value` fails `schema` (the §10 subset), as a field error, else null. */
export function schemaProblem(schema: object, value: unknown, pointer = ""): FieldError | null {
  const s = schema as JsonSchema;
  const types = s.type === undefined ? [] : [s.type].flat();
  if (types.length > 0) {
    const t = typeOf(value);
    if (!types.includes(t) && !(t === "integer" && types.includes("number"))) return { pointer, detail: `must be ${types.join(" or ")}` };
  }
  if (s.enum !== undefined && !s.enum.includes(value)) return { pointer, detail: `must be one of ${s.enum.join(", ")}` };
  if (typeof value === "string") {
    if (s.minLength !== undefined && chars(value) < s.minLength) return { pointer, detail: `must be at least ${s.minLength} characters` };
    if (s.maxLength !== undefined && chars(value) > s.maxLength) return { pointer, detail: `must be at most ${s.maxLength} characters` };
    if (s.pattern !== undefined && !new RegExp(s.pattern, "u").test(value)) return { pointer, detail: `must match ${s.pattern}` };
    const format = s.format === undefined ? undefined : FORMATS[s.format];
    if (format !== undefined && !format.test(value)) return { pointer, detail: `must be a ${s.format}` };
  }
  if (typeof value === "number") {
    if (s.minimum !== undefined && value < s.minimum) return { pointer, detail: `must be at least ${s.minimum}` };
    if (s.maximum !== undefined && value > s.maximum) return { pointer, detail: `must be at most ${s.maximum}` };
  }
  if (isPlainObject(value)) {
    for (const key of s.required ?? []) if (!Object.hasOwn(value, key)) return { pointer: `${pointer}/${key}`, detail: "is required" };
    for (const [key, item] of Object.entries(value)) {
      const sub = s.properties?.[key];
      if (sub === undefined) {
        if (s.additionalProperties === false) return { pointer: `${pointer}/${key}`, detail: "is not allowed" };
        continue;
      }
      const problem = schemaProblem(sub, item, `${pointer}/${key}`);
      if (problem !== null) return problem;
    }
  }
  return null;
}

/** Splits a config into what is listed and the connector's secret fields. */
export function splitConfig(decl: ConnectorDecl, config: Record<string, unknown>): { config: Record<string, unknown>; secrets: Record<string, unknown> } {
  const shown: Record<string, unknown> = {};
  const secrets: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (decl.secretFields.includes(key)) secrets[key] = value;
    else shown[key] = value;
  }
  return { config: shown, secrets };
}

// ---------------------------------------------------------------- webhook transport

/**
 * `sha256=<hex>`: HMAC-SHA256 of the raw body under the channel's signing secret (contract
 * testChannel). (confirm: AP-06 has no keyed HMAC for a caller's own key, its `hmac` uses the
 * server pepper; this signature needs the channel's secret, so node:crypto is used here.)
 */
export function signWebhookBody(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

/** Time a webhook endpoint gets to answer. (confirm) */
const WEBHOOK_TIMEOUT_MS = 10_000;

function webhookNotification(item: DigestItem): Record<string, unknown> {
  const notification: Record<string, unknown> = { kind: item.kind, level: item.level, text: item.text };
  if (item.notificationId !== null) notification["id"] = item.notificationId;
  if (item.workspaceId !== null) notification["workspaceId"] = item.workspaceId;
  if (item.cardId !== null) notification["cardId"] = item.cardId;
  return notification;
}

/**
 * The webhook body: the reference server's `{ type, notification }`, or for a digest
 * `{ type: "digest", digest, notifications }`. No actor, no recipient.
 */
export function webhookBody(message: DeliveryMessage): string {
  if (message.digest !== undefined) {
    return JSON.stringify({ type: "digest", digest: message.digest.window, notifications: message.digest.notifications.map(webhookNotification) });
  }
  return JSON.stringify({ type: message.isTest ? "test" : "notification", notification: webhookNotification(message) });
}

/**
 * The webhook transport. Redirects are not followed (a signed body goes to the configured URL
 * only); a non-2xx answer is a failure the job retries. AP-00's fetch is the request-forgery guard
 * of targets.ts (public https targets only, checked again at each delivery); a target it refuses
 * fails as `invalid_target` (OQ-82).
 */
export function webhookTransport(fetchImpl: FetchLike): ChannelTransport {
  return {
    async deliver(channel, message, signal) {
      const url = channel.config["url"];
      const secret = channel.secrets["secret"];
      if (typeof url !== "string" || typeof secret !== "string") throw new NotifyError("provider_not_configured", "webhook channel has no url or secret");
      const body = webhookBody(message);
      let response: { ok: boolean; status: number };
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-chlorofil-signature": signWebhookBody(body, secret) },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)]),
          redirect: "manual",
        });
      } catch (error) {
        if (error instanceof TargetRefused) throw new NotifyError("invalid_target", "webhook target refused", { cause: error });
        throw new NotifyError("provider_failed", "webhook request failed", { cause: error });
      }
      if (!response.ok) throw new NotifyError("provider_failed", `webhook answered ${response.status}`);
      return { provider: "webhook" };
    },
  };
}
