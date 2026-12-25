// WS-05 engagement: notifications (specs/19 "## WS-05", behaviours 1, 2, 5 and 6; contract
// createNotification and the inbox; doc 13 §2 "workspace.notify with deliverAt + key, cancel,
// preferences, quiet hours").
//
// Two stages, both AP-08 jobs:
//  1. post (in the caller's transaction): the notification is written to
//     workspace.scheduled_notifications and a `workspace.notification.deliver` job is enqueued
//     with startAfter = deliverAt (at once without one, or with one in the past). A `key` names a
//     pending one, unique per workspace: posting the key again deletes the pending row and writes
//     a new one, so the earlier job finds nothing and does nothing; cancel deletes the row. The job
//     carries the row id only (AP-08 behaviour 2: no text, no PII in a payload).
//  2. fan-out (the worker, as `system`): per recipient who has access to the workspace then, and
//     their preferences, the inbox row, one delivery-log row and `workspace.channel.deliver` job
//     per enabled channel and per Web Push subscription; to `recipients.workspace` also the
//     workspace's channels. Each attempt rewrites its delivery-log row (behaviour 2); a failure is
//     thrown so AP-08 retries with backoff and, after the last retry, moves the job to the
//     dead-letter queue. Both jobs run as `system`, which still sees a workspace archived by WS-07
//     (migration 0051), so each asks the Audience: a pending notification of an archived workspace
//     is taken and delivered to nobody, and a channel delivery from one is `skipped`
//     (`workspace_archived`).
//
// Preferences (behaviour 6, the contract's NotificationPreferences, as the reference server
// applies them): the kind × channel matrix decides each delivery (`webPush` stands for every
// subscription); quiet hours hold Web Push and user channel deliveries until they end; an hourly /
// daily digest holds a user channel's deliveries until the next full hour / midnight (in the
// quiet-hours zone, else UTC; a window ending in quiet hours waits for their end), and the job of
// the first row of a window sends every row of the channel due by then as one delivery. Workspace
// channels and channel tests are never held. Web Push needs the VAPID keys (webpush.ts); without
// them nothing is pushed. Not built (confirm): the per-user stream events of `GET /me/stream`
// (no unit of specs/14 owns the user stream).
//
// Text (behaviour 5): the server's own texts (card.changed, card.deleted, channel test) name
// cards only, never a person; webhook bodies carry no actor and no recipient. The wording of
// application kinds is the calling unit's (doc 07 §7).
import { z } from "zod";
import type { Crypto } from "../../platform/crypto/index.js";
import { DEFAULT_RETRY, deadLetterOf } from "../../platform/jobs/index.js";
import type { Jobs, QueueDef } from "../../platform/jobs/index.js";
import { NotifyError } from "../../platform/notify/index.js";
import type { Logger } from "../../platform/observability/index.js";
import type { FieldError } from "../http.js";
import { isPlainObject } from "../http.js";
import { CARD_ID, chars } from "../store/index.js";
import type { ChannelKind, DeliveryMessage, DigestItem, Transports } from "./connectors.js";
import { SubscriptionGone } from "./webpush.js";
import type { PushPayload, PushSender } from "./webpush.js";
import type {
  Audience,
  ChannelRow,
  DeliveryRow,
  EngagementRepository,
  EngagementTx,
  NotificationBody,
  NotificationLevel,
  PendingNotification,
  Preferences,
  Recipients,
} from "./types.js";

export const DELIVER_QUEUE = "workspace.notification.deliver";
export const CHANNEL_QUEUE = "workspace.channel.deliver";

/** Contract NotificationKind as the reference server checks it. */
export const KIND = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
/** Contract ScheduleKey. */
export const SCHEDULE_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const LEVELS: readonly NotificationLevel[] = ["info", "success", "warning", "error"];
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function isDateTime(value: unknown): value is string {
  return typeof value === "string" && DATE_TIME.test(value) && !Number.isNaN(Date.parse(value));
}

export const DEFAULT_PREFERENCES: Preferences = Object.freeze({ matrix: {}, digest: "instant" }) as Preferences;

/** The text of a channel test delivery. */
const TEST_TEXT = "Test notification";

// ---------------------------------------------------------------- input checks

/** A valid NotificationCreate (contract). */
export interface NotificationCreate {
  recipients: Recipients;
  body: NotificationBody;
  deliverAt?: string;
  key?: string;
}

/** The contract NotificationCreate in `body`, or the first field error (the reference server's rules). */
export function parseNotificationCreate(body: unknown): NotificationCreate | FieldError {
  if (!isPlainObject(body)) return { pointer: "", detail: "body must be an object" };
  const extra = Object.keys(body).find((k) => !["recipients", "kind", "level", "text", "cardId", "action", "deliverAt", "key"].includes(k));
  if (extra !== undefined) return { pointer: `/${extra}`, detail: `${extra} is not allowed` };
  const r = body["recipients"];
  if (!isPlainObject(r) || Object.keys(r).length === 0) return { pointer: "/recipients", detail: "recipients must name principals or the workspace" };
  const rExtra = Object.keys(r).find((k) => k !== "principals" && k !== "workspace");
  if (rExtra !== undefined) return { pointer: `/recipients/${rExtra}`, detail: `${rExtra} is not allowed` };
  const recipients: Recipients = {};
  if (r["principals"] !== undefined) {
    const list = r["principals"];
    if (!Array.isArray(list) || list.length === 0 || list.length > 500) return { pointer: "/recipients/principals", detail: "principals must hold 1 to 500 ids" };
    const bad = list.findIndex((p: unknown, i) => typeof p !== "string" || p === "" || chars(p) > 200 || list.indexOf(p) !== i);
    if (bad >= 0) return { pointer: `/recipients/principals/${bad}`, detail: "a unique principal id" };
    recipients.principals = list as string[];
  }
  if (r["workspace"] !== undefined) {
    if (r["workspace"] !== true) return { pointer: "/recipients/workspace", detail: "workspace must be true" };
    recipients.workspace = true;
  }
  const kind = body["kind"];
  if (typeof kind !== "string" || !KIND.test(kind) || chars(kind) > 64) return { pointer: "/kind", detail: "invalid kind" };
  const level = body["level"];
  if (!LEVELS.includes(level as NotificationLevel)) return { pointer: "/level", detail: "level must be info, success, warning or error" };
  const text = body["text"];
  if (typeof text !== "string" || text === "" || chars(text) > 500) return { pointer: "/text", detail: "text must be 1 to 500 characters" };
  const out: NotificationBody = { kind, level: level as NotificationLevel, text };
  const cardId = body["cardId"];
  if (cardId !== undefined) {
    if (typeof cardId !== "string" || !CARD_ID.test(cardId)) return { pointer: "/cardId", detail: "invalid card id" };
    out.cardId = cardId;
  }
  const action = body["action"];
  if (action !== undefined) {
    if (!isPlainObject(action) || typeof action["label"] !== "string" || action["label"] === "" || chars(action["label"]) > 40) {
      return { pointer: "/action/label", detail: "label must be 1 to 40 characters" };
    }
    if (typeof action["tool"] !== "string" || action["tool"] === "" || chars(action["tool"]) > 60) return { pointer: "/action/tool", detail: "tool must be 1 to 60 characters" };
    if (action["args"] !== undefined && !isPlainObject(action["args"])) return { pointer: "/action/args", detail: "args must be an object" };
    if (Object.keys(action).some((k) => !["label", "tool", "args"].includes(k))) return { pointer: "/action", detail: "only label, tool and args" };
    out.action = { label: action["label"], tool: action["tool"], ...(action["args"] === undefined ? {} : { args: action["args"] as Record<string, unknown> }) };
  }
  const result: NotificationCreate = { recipients, body: out };
  const deliverAt = body["deliverAt"];
  if (deliverAt !== undefined) {
    if (!isDateTime(deliverAt)) return { pointer: "/deliverAt", detail: "deliverAt must be a date-time" };
    result.deliverAt = deliverAt;
  }
  const key = body["key"];
  if (key !== undefined) {
    if (typeof key !== "string" || !SCHEDULE_KEY.test(key)) return { pointer: "/key", detail: "invalid key" };
    result.key = key;
  }
  return result;
}

/** The contract NotificationPreferences in `body`, or the first field error. */
export function parsePreferences(body: unknown): Preferences | FieldError {
  if (!isPlainObject(body)) return { pointer: "", detail: "body must be an object" };
  const extra = Object.keys(body).find((k) => !["matrix", "digest", "quietHours"].includes(k));
  if (extra !== undefined) return { pointer: `/${extra}`, detail: `${extra} is not allowed` };
  const matrix = body["matrix"];
  if (!isPlainObject(matrix)) return { pointer: "/matrix", detail: "matrix must be an object" };
  for (const [kind, row] of Object.entries(matrix)) {
    if (!isPlainObject(row)) return { pointer: `/matrix/${kind}`, detail: "must be an object" };
    for (const [channel, state] of Object.entries(row)) {
      if (state !== "on" && state !== "off") return { pointer: `/matrix/${kind}/${channel}`, detail: "must be on or off" };
    }
  }
  const digest = body["digest"];
  if (digest !== "instant" && digest !== "hourly" && digest !== "daily") return { pointer: "/digest", detail: "digest must be instant, hourly or daily" };
  const stored: Preferences = { matrix: matrix as Preferences["matrix"], digest };
  const q = body["quietHours"];
  if (q !== undefined) {
    if (
      !isPlainObject(q) ||
      typeof q["start"] !== "string" ||
      !HHMM.test(q["start"]) ||
      typeof q["end"] !== "string" ||
      !HHMM.test(q["end"]) ||
      typeof q["tz"] !== "string" ||
      q["tz"] === "" ||
      chars(q["tz"]) > 64
    ) {
      return { pointer: "/quietHours", detail: "quietHours needs start and end (HH:MM) and tz (1 to 64 characters)" };
    }
    stored.quietHours = { start: q["start"], end: q["end"], tz: q["tz"] };
  }
  return stored;
}

// ---------------------------------------------------------------- preferences

/** `on` unless the matrix turns `kind` × `channel` off (kind `*` is the default of kinds not listed). */
export function allowed(preferences: Preferences, kind: string, channel: string): boolean {
  return (preferences.matrix[kind]?.[channel] ?? preferences.matrix["*"]?.[channel] ?? "on") === "on";
}

function localMinutes(at: Date, tz: string): number {
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = format(tz);
  } catch {
    // An unknown tz counts as UTC (contract quietHours).
    parts = format("UTC");
  }
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hour * 60 + minute;
}

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * When the digest window holding a delivery made at `at` closes: the next full hour or the next
 * midnight in the quiet-hours zone (else UTC); null for `instant`.
 */
export function digestUntil(preferences: Preferences, at: Date): Date | null {
  if (preferences.digest === "instant") return null;
  const local = localMinutes(at, preferences.quietHours?.tz ?? "UTC");
  const wait = preferences.digest === "hourly" ? 60 - (local % 60) : 1440 - local;
  const minute = at.getTime() - (at.getTime() % 60_000);
  return new Date(minute + wait * 60_000);
}

/** When the user's quiet hours end, if `at` falls inside them; else null. */
export function quietUntil(preferences: Preferences, at: Date): Date | null {
  const q = preferences.quietHours;
  if (q === undefined || q.start === q.end) return null;
  const now = localMinutes(at, q.tz);
  const start = minutesOf(q.start);
  const end = minutesOf(q.end);
  const inside = start < end ? now >= start && now < end : now >= start || now < end;
  if (!inside) return null;
  const wait = (end - now + 1440) % 1440;
  const minute = at.getTime() - (at.getTime() % 60_000);
  return new Date(minute + wait * 60_000);
}

// ---------------------------------------------------------------- the notifier

export interface NotifierDeps {
  repository: EngagementRepository;
  audience: Audience;
  jobs: Jobs;
  crypto: Pick<Crypto, "decryptField">;
  transports: Transports;
  /** Web Push with the VAPID keys; absent: nothing is pushed. */
  push?: PushSender | undefined;
  now: () => Date;
  newId: () => string;
  log: Logger;
}

export interface PostInput {
  workspaceId: string;
  /** The sending user; null for the server's own kinds. */
  sender: string | null;
  create: NotificationCreate;
  /** Principals it is (or will be) delivered to, for the receipt. */
  recipientCount: number;
}

/** Contract NotificationReceipt. */
export interface Receipt {
  status: "delivered" | "scheduled";
  id?: string;
  key?: string;
  deliverAt?: string;
  replaced?: boolean;
  recipients: number;
}

export interface Notifier {
  readonly deliverQueue: QueueDef<{ pendingId: string }>;
  readonly channelQueue: QueueDef<{ deliveryId: string }>;
  /** Stage 1: writes the pending notification and enqueues its delivery job. */
  post(tx: EngagementTx, input: PostInput): Promise<Receipt>;
  /** Queues a channel test delivery. */
  queueTest(tx: EngagementTx, channel: ChannelRow): Promise<void>;
}

/** Delivery job retry settings: AP-08's defaults. */
const CHANNEL_RETRY = DEFAULT_RETRY;

const itemOf = (row: DeliveryRow): DigestItem => ({
  notificationId: row.notificationId,
  workspaceId: row.workspaceId,
  kind: row.kind,
  level: row.level,
  text: row.text,
  cardId: row.cardId,
});

/** One delivery as its transport sends it. */
function messageOf(row: DeliveryRow): DeliveryMessage {
  return { deliveryId: row.id, isTest: row.isTest, ...itemOf(row) };
}

/** A digest of `rows` (oldest first), keyed by the id of the row whose job sends it. */
function digestMessageOf(lead: DeliveryRow, window: "hourly" | "daily", rows: readonly DeliveryRow[]): DeliveryMessage {
  const count = rows.length;
  return {
    deliveryId: lead.id,
    isTest: false,
    notificationId: null,
    workspaceId: null,
    kind: "digest",
    level: "info",
    // The reference server's wording of a digest.
    text: `${count} notification${count === 1 ? "" : "s"}: ${rows.map((row) => row.text).join(" · ")}`,
    cardId: null,
    digest: { window, notifications: rows.map(itemOf) },
  };
}

export function createNotifier(deps: NotifierDeps): Notifier {
  const { repository, audience, jobs, crypto, transports, push, now, newId } = deps;
  const log = deps.log.child({ unit: "engagement" });

  type Message = Omit<DeliveryMessage, "deliveryId" | "digest">;
  type Target = { channelId: string; pushSubscriptionId?: never } | { pushSubscriptionId: string; channelId?: never };

  /**
   * Writes one delivery-log row. Instant: its own job at `startAfter` (now when null). In a
   * digest: a job only for the first row of the channel's window, which sends them all.
   */
  async function queueDelivery(
    tx: EngagementTx,
    target: Target,
    message: Message,
    startAfter: Date | null,
    digest: { window: "hourly" | "daily"; at: Date } | null = null,
  ): Promise<void> {
    const row: DeliveryRow = {
      id: newId(),
      channelId: target.channelId ?? null,
      pushSubscriptionId: target.pushSubscriptionId ?? null,
      notificationId: message.notificationId,
      workspaceId: message.workspaceId,
      kind: message.kind,
      level: message.level,
      text: message.text,
      cardId: message.cardId,
      isTest: message.isTest,
      status: "pending",
      attemptCount: 0,
      lastAttemptAt: null,
      errorKind: null,
      digest: digest?.window ?? null,
      digestAt: digest?.at.toISOString() ?? null,
      createdAt: now().toISOString(),
    };
    if (digest !== null && row.channelId !== null) {
      const waiting = await tx.digestRows(row.channelId, digest.at.toISOString());
      const opened = waiting.some((other) => other.digestAt !== null && Date.parse(other.digestAt) === digest.at.getTime());
      await tx.insertDelivery(row);
      if (!opened) await jobs.enqueue(tx.db, channelQueue, { deliveryId: row.id }, { startAfter: digest.at });
      return;
    }
    await tx.insertDelivery(row);
    await jobs.enqueue(tx.db, channelQueue, { deliveryId: row.id }, startAfter === null ? undefined : { startAfter });
  }

  /** The workspaces of `rows` archived since the rows were queued (WS-07, migration 0051). */
  async function archivedOf(tx: EngagementTx, rows: readonly DeliveryRow[]): Promise<Set<string>> {
    const archived = new Set<string>();
    for (const workspaceId of new Set(rows.map((row) => row.workspaceId))) {
      if (workspaceId !== null && (await audience.archived(tx.db, workspaceId))) archived.add(workspaceId);
    }
    return archived;
  }

  /** Stage 2: the fan-out of one pending notification (worker, `system`). */
  async function fanOut(tx: EngagementTx, pending: PendingNotification): Promise<void> {
    const { body, workspaceId } = pending;
    // Recipients must have access to the workspace (contract createNotification, L4) when it is
    // delivered, not only when it was posted: a scheduled one may wait weeks, and the exported
    // notify() names a user without asking. A principal who has no access now gets nothing.
    // (confirm: access is the workspace's people (Audience), not a role on `cardId`)
    const members = (await audience.people(tx.db, workspaceId)).map((person) => person.id);
    const memberSet = new Set(members);
    const named = pending.recipients.principals ?? [];
    const users = pending.recipients.workspace === true ? members : named.filter((id) => memberSet.has(id));
    const dropped = pending.recipients.workspace === true ? 0 : named.length - users.length;
    if (dropped > 0) log.info("notification recipients without access skipped", { workspace_id: workspaceId, kind: body.kind, skipped: dropped });
    const at = now();
    // Several users' inboxes in one transaction: all their feed locks first, ascending (userevents.ts).
    await tx.lockUserFeeds(users);
    for (const userId of new Set(users)) {
      const preferences = (await tx.getPreferences(userId)) ?? DEFAULT_PREFERENCES;
      let notificationId: string | null = null;
      if (allowed(preferences, body.kind, "inApp")) {
        notificationId = newId();
        await tx.insertInbox({
          id: notificationId,
          recipientUserId: userId,
          workspaceId,
          kind: body.kind,
          level: body.level,
          text: body.text,
          cardId: body.cardId ?? null,
          action: body.action ?? null,
          actorUserId: pending.createdBy,
          createdAt: at.toISOString(),
          readAt: null,
        });
      }
      const hold = quietUntil(preferences, at);
      const message: Message = { isTest: false, notificationId, workspaceId, kind: body.kind, level: body.level, text: body.text, cardId: body.cardId ?? null };
      if (push !== undefined && allowed(preferences, body.kind, "webPush")) {
        for (const sub of await tx.listPushSubscriptions(userId)) {
          if (sub.expiresAt !== null && Date.parse(sub.expiresAt) <= at.getTime()) continue;
          await queueDelivery(tx, { pushSubscriptionId: sub.id }, message, hold);
        }
      }
      const closes = digestUntil(preferences, at);
      const digest =
        closes === null || preferences.digest === "instant"
          ? null
          : { window: preferences.digest, at: hold !== null && hold.getTime() > closes.getTime() ? hold : closes };
      for (const channel of await tx.listChannels({ userId })) {
        if (!channel.enabled || !allowed(preferences, body.kind, channel.id)) continue;
        await queueDelivery(tx, { channelId: channel.id }, message, hold, digest);
      }
    }
    if (pending.recipients.workspace === true) {
      // Workspace channels are never held by a user's quiet hours (contract).
      for (const channel of await tx.listChannels({ workspaceId })) {
        if (!channel.enabled) continue;
        await queueDelivery(tx, { channelId: channel.id }, { isTest: false, notificationId: null, workspaceId, kind: body.kind, level: body.level, text: body.text, cardId: body.cardId ?? null }, null);
      }
    }
  }

  const deliverQueue: QueueDef<{ pendingId: string }> = jobs.defineQueue({
    name: DELIVER_QUEUE,
    schema: z.object({ pendingId: z.string().min(1).max(64) }).strict(),
    retryLimit: DEFAULT_RETRY.retryLimit,
    retryBackoff: DEFAULT_RETRY.retryBackoff,
    deadLetter: deadLetterOf(DELIVER_QUEUE),
    handler: async (payload, ctx) => {
      await ctx.withTransaction((trx) =>
        repository.run(trx, async (tx) => {
          // Replaced or cancelled: the row is gone and this job does nothing.
          const pending = await tx.takePending(payload.pendingId);
          if (pending === null) return;
          // Archived since it was posted (WS-07, migration 0051): the pending row is taken, as a cancel takes it, and
          // nothing reaches its people or channels.
          if (await audience.archived(tx.db, pending.workspaceId)) {
            log.info("notification dropped: workspace archived", { workspace_id: pending.workspaceId, kind: pending.body.kind });
            return;
          }
          await fanOut(tx, pending);
        }),
      );
    },
  });

  const channelQueue: QueueDef<{ deliveryId: string }> = jobs.defineQueue({
    name: CHANNEL_QUEUE,
    schema: z.object({ deliveryId: z.string().min(1).max(64) }).strict(),
    retryLimit: CHANNEL_RETRY.retryLimit,
    retryBackoff: CHANNEL_RETRY.retryBackoff,
    deadLetter: deadLetterOf(CHANNEL_QUEUE),
    handler: async (payload, ctx) => {
      const loaded = await ctx.withTransaction((trx) =>
        repository.run(trx, async (tx) => {
          const delivery = await tx.getDelivery(payload.deliveryId);
          if (delivery === null) return null;
          if (delivery.pushSubscriptionId !== null) {
            const sub = await tx.getPushSubscription(delivery.pushSubscriptionId);
            return { delivery, rows: [delivery], channel: null, sub, archived: await archivedOf(tx, [delivery]) };
          }
          const channel = delivery.channelId === null ? null : await tx.getChannel(delivery.channelId);
          // A digest: every unsent row of the channel due by this one's window, this one included.
          const due = delivery.digestAt !== null && delivery.channelId !== null ? await tx.digestRows(delivery.channelId, delivery.digestAt) : [];
          const rows = due.some((row) => row.id === delivery.id) ? due : [delivery, ...due];
          return { delivery, rows, channel, sub: null, archived: await archivedOf(tx, rows) };
        }),
      );
      if (loaded === null) return;
      const { delivery, channel, sub, archived } = loaded;
      // Done before (a retry after a lost acknowledgement): never sent twice by this job.
      if (delivery.status === "sent" || delivery.status === "skipped" || delivery.status === "failed") return;

      // What came from a workspace archived since it was queued (WS-07, migration 0051) is not sent; the rest of a
      // digest still is. Those rows are settled (`skipped`) with the outcome, not before it: this job is found again
      // by its own row, so a retry must still see that row unsent.
      const fromArchived = (row: DeliveryRow): boolean => row.workspaceId !== null && archived.has(row.workspaceId);
      const dropped = loaded.rows.filter(fromArchived);
      const rows = loaded.rows.filter((row) => !fromArchived(row));
      const writeAll = (next: (row: DeliveryRow) => DeliveryRow, settled = true) =>
        ctx.withTransaction((trx) =>
          repository.run(trx, async (tx) => {
            for (const row of rows) await tx.updateDelivery(next(row));
            if (settled) for (const row of dropped) await tx.updateDelivery({ ...row, status: "skipped", errorKind: "workspace_archived" });
          }),
        );
      const skip = async (reason: string) => {
        await writeAll((row) => ({ ...row, status: "skipped", errorKind: reason }));
        ctx.logger.info("delivery skipped", { delivery_id: delivery.id, reason });
      };
      if (rows.length === 0) return skip("workspace_archived");

      let send: () => Promise<unknown>;
      let via: string;
      if (delivery.pushSubscriptionId !== null) {
        if (sub === null) return skip("subscription_removed");
        if (push === undefined) return skip("channel_unsupported");
        const auth = await crypto.decryptField(sub.authEncrypted);
        const shown: PushPayload = {
          title: delivery.kind,
          body: delivery.text,
          ...(delivery.cardId === null ? {} : { cardId: delivery.cardId }),
          ...(delivery.workspaceId === null ? {} : { workspaceId: delivery.workspaceId }),
        };
        send = () => push.send({ endpoint: sub.endpoint, p256dh: sub.p256dhKey, auth }, shown, ctx.signal);
        via = "webPush";
      } else {
        const transport = channel === null ? undefined : transports[channel.kind as ChannelKind];
        if (channel === null) return skip("channel_removed");
        if (!channel.enabled && !delivery.isTest) return skip("channel_disabled");
        if (transport === undefined) return skip("channel_unsupported");
        const secrets = channel.secretsEncrypted === null ? {} : (JSON.parse(await crypto.decryptField(channel.secretsEncrypted)) as Record<string, unknown>);
        const message = delivery.digest === null ? messageOf(delivery) : digestMessageOf(delivery, delivery.digest, rows);
        const target = {
          id: channel.id,
          kind: channel.kind as ChannelKind,
          target: channel.target,
          ownerUserId: channel.ownerUserId,
          workspaceId: channel.workspaceId,
          config: channel.config,
          secrets,
        };
        send = () => transport.deliver(target, message, ctx.signal);
        via = channel.kind;
      }

      const attemptAt = now().toISOString();
      const attempted = (row: DeliveryRow) => ({ ...row, attemptCount: row.attemptCount + 1, lastAttemptAt: attemptAt });
      try {
        await send();
      } catch (error) {
        if (error instanceof SubscriptionGone && delivery.pushSubscriptionId !== null) {
          // The browser unsubscribed: the subscription goes, with its log rows (RFC 8030 §7.3).
          const gone = delivery.pushSubscriptionId;
          await ctx.withTransaction((trx) => repository.run(trx, (tx) => tx.deletePushSubscriptionById(gone)));
          ctx.logger.info("push subscription gone, removed", { delivery_id: delivery.id, status: error.status });
          return;
        }
        const last = ctx.retryCount >= CHANNEL_RETRY.retryLimit;
        const errorKind = error instanceof NotifyError ? error.kind : "unexpected";
        await writeAll((row) => ({ ...attempted(row), status: last ? "failed" : "retrying", errorKind }), last);
        // No target, no text in the line (AP-13 behaviour 6).
        ctx.logger.warn("delivery failed", { delivery_id: delivery.id, kind: via, error_kind: errorKind, last });
        throw error;
      }
      await writeAll((row) => ({ ...attempted(row), status: "sent", errorKind: null }));
      ctx.logger.info("delivery sent", { delivery_id: delivery.id, kind: via, batched: rows.length });
    },
  });

  return {
    deliverQueue,
    channelQueue,

    async post(tx, input) {
      const { create } = input;
      const at = now();
      const later = create.deliverAt !== undefined && Date.parse(create.deliverAt) > at.getTime();
      const previous = create.key === undefined ? null : await tx.removePendingByKey(input.workspaceId, create.key);
      const row: PendingNotification = {
        id: newId(),
        workspaceId: input.workspaceId,
        // A key names a pending one only; delivered at once, the key is free again (contract).
        key: later ? (create.key ?? null) : null,
        deliverAt: later && create.deliverAt !== undefined ? create.deliverAt : at.toISOString(),
        isScheduled: later,
        body: create.body,
        recipients: create.recipients,
        createdBy: input.sender,
        createdAt: at.toISOString(),
      };
      await tx.insertPending(row);
      await jobs.enqueue(tx.db, deliverQueue, { pendingId: row.id }, later ? { startAfter: new Date(row.deliverAt) } : undefined);
      log.info("notification posted", { workspace_id: input.workspaceId, kind: create.body.kind, scheduled: later, replaced: previous !== null });
      const replaced = previous !== null ? { replaced: true } : {};
      if (!later) return { status: "delivered", recipients: input.recipientCount, ...replaced };
      return {
        status: "scheduled",
        id: row.id,
        ...(create.key === undefined ? {} : { key: create.key }),
        deliverAt: row.deliverAt,
        recipients: input.recipientCount,
        ...replaced,
      };
    },

    async queueTest(tx, channel) {
      await queueDelivery(
        tx,
        { channelId: channel.id },
        { isTest: true, notificationId: null, workspaceId: channel.workspaceId, kind: "test", level: "info", text: TEST_TEXT, cardId: null },
        null,
      );
    },
  };
}
