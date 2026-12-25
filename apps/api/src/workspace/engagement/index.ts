// WS-05 engagement: public interface (specs/19 "## WS-05"). The contract's engagement features:
// the activity feed, in-app and channel notifications with schedule (`deliverAt` + `key`), card
// watches, the people directory and delivery connectors; the tables of migration 0050
// (workspace.activity, workspace.scheduled_notifications, workspace.notifications,
// workspace.watches, workspace.connectors, workspace.delivery_log,
// workspace.notification_preferences, workspace.push_subscriptions).
//
// AP-00 builds one Engagement (`createEngagement`, like AP-13 `createNotify`; confirm: factory
// shape) in both roles, before jobs.start(): it defines the two AP-08 queues. It then
//  - mounts `handlers` on the contract surface (paths of `@chlorofil-os/core`
//    dist/contract/openapi.d.ts),
//  - passes `notify` / `cancel` to the domain modules that send reminders (doc 13 §2, POL-05,
//    COM-*, AI-5 anomalies),
//  - lets WS-07 list `connectors()` under /capabilities `notifications` (with `webPush()` as its
//    `webPush` member) and declare the features `activity` and `notifications`,
//  - wraps the workspace repository of the WS-01 handlers and the WS-02 push with `recording`, so
//    each write transaction calls `recordWrites` before it commits (recording.ts, OQ-87).
//
// Apart from the Engagement, AP-00 registers on AP-13 the in-app channel (`createInAppChannel`, doc 14
// §6 `InAppChannel`), which writes every notification AP-13 queues into the recipient's inbox, and on
// IAM-10 the `Anonymiser` and `DataExporter` of the unit (privacy.ts).
import { logger as rootLogger } from "../../platform/observability/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Jobs, QueueDef } from "../../platform/jobs/index.js";
import type { Logger } from "../../platform/observability/index.js";
import { uuidV7 } from "../../iam/users/index.js";
import type { StreamActivity } from "../stream/index.js";
import type { WorkspaceAccess, WorkspaceRepository } from "../store/index.js";
import { appendActivity, readableActivity } from "./activity.js";
import type { RecordWritesInput } from "./activity.js";
import { contractConnectors, declaredConnectors, webhookTransport } from "./connectors.js";
import type { Connector, ConnectorDecl, Transports } from "./connectors.js";
import { KIND, SCHEDULE_KEY, createNotifier, isDateTime } from "./notifications.js";
import { createEngagementHandlers } from "./routes.js";
import type { EngagementHandlers } from "./routes.js";
import type { Audience, EngagementRepository, FetchLike } from "./types.js";
import { defaultTargetPolicy, guardedFetch, targetProblem } from "./targets.js";
import type { TargetPolicy } from "./targets.js";
import { recordingRepository } from "./recording.js";
import { lockWatchFeeds, watchNotices } from "./watches.js";
import { webPushSender } from "./webpush.js";
import type { WebPushKeys } from "./webpush.js";

export { AP13_CONNECTORS, WEBHOOK, schemaProblem, signWebhookBody, webhookBody, webhookTransport } from "./connectors.js";
export type { ChannelForDelivery, ChannelKind, ChannelTransport, Connector, ConnectorDecl, DeliveryMessage, Transports } from "./connectors.js";
export { CHANNEL_QUEUE, DELIVER_QUEUE, DEFAULT_PREFERENCES, allowed, quietUntil } from "./notifications.js";
export type { Receipt } from "./notifications.js";
export { workspaceAudience } from "./people.js";
export { createInAppChannel, inAppNotificationId } from "./inapp.js";
export type { InAppDelivery, InAppDeps, InAppInput, InAppOutcome } from "./inapp.js";
export { ENGAGEMENT_PRIVACY_NAME, engagementAnonymiser, engagementExporter } from "./privacy.js";
export { SubscriptionGone, encryptPushPayload, vapidAuthorization, webPushSender } from "./webpush.js";
export type { PushPayload, PushSender, PushTarget, WebPushKeys } from "./webpush.js";
export { ALLOWED_PORTS, TargetRefused, checkTarget, defaultTargetPolicy, guardedFetch, isPublicAddress, systemResolver, targetProblem } from "./targets.js";
export type { CheckedTarget, ResolvedAddress, Resolver, TargetPolicy } from "./targets.js";
export { USER_EVENT_RETENTION_DAYS, createEngagementRepository, userEventsPurger } from "./repository.js";
export { recordingRepository } from "./recording.js";
export type { RecordWritesPort, RecordingOptions } from "./recording.js";
export { listedNotification, withUserEvents } from "./userevents.js";
export { createUserStreamService, registerUserStreamRoutes, userCloudEvent } from "./userstream.js";
export type { UserStreamOptions, UserStreamRouteOptions, UserStreamService } from "./userstream.js";
export { createInMemoryEngagementRepository } from "./memory.js";
export type { InMemoryEngagementRepository, InMemoryEngagementState } from "./memory.js";
export type { RecordWritesInput, WriteMeta, WriteRecord } from "./activity.js";
export type { EngagementHandlers } from "./routes.js";
export type { Audience, EngagementRepository, EngagementTx, FetchLike, Person, UserEventRow, UserEventType } from "./types.js";

/** What a domain module sends (specs/19 WS-05 LLD). */
export interface NotifyInput {
  workspaceId: string;
  userId: string;
  kind: string;
  /** Names the pending one: the same key replaces it (behaviour 1). */
  key?: string;
  /** Delivery instant (ISO 8601); absent or past delivers at once. */
  deliverAt?: string;
  /** The notification text (doc 07 §7; never a credential, an OTP or another person's data). */
  title: string;
  cardId?: string;
}

export interface EngagementDeps {
  repository: EngagementRepository;
  /** WS-01: cards, for the access checks and watches. */
  store: WorkspaceRepository;
  /** WS-01 access port (WS-07 memberships, WS-04 grants); without it every caller is an owner. */
  access?: WorkspaceAccess;
  audience: Audience;
  jobs: Jobs;
  /** AP-06: connector secrets are stored `*_encrypted`. */
  crypto: Pick<Crypto, "encryptField" | "decryptField">;
  /** Transports for the AP-13 kinds (WhatsApp, SMS, email); the webhook one is built in. */
  transports?: Transports;
  /**
   * The request-forgery guard of the webhook and Web Push targets (targets.ts, OQ-82): checked at
   * registration and, through the default fetch, at each delivery. `defaultTargetPolicy()` (the
   * system DNS, public https targets) by default; tests pass their own resolver.
   */
  targets?: TargetPolicy;
  /**
   * The fetch of the webhook transport and of Web Push: by default `guardedFetch(targets)`, which
   * connects only to the address it checked. A test double replaces it (and the delivery check).
   */
  fetch?: FetchLike;
  /**
   * The VAPID keys of Web Push (AP-01 `webPush`, OQ-82); without them nothing is pushed, no
   * `webPush` connector or member is declared and a subscription is refused (501).
   */
  webPush?: WebPushKeys;
  now?: () => Date;
  /** Server-minted ids (UUID v7, doc 05 §0). */
  newId?: () => string;
  log?: Logger;
}

export interface Engagement {
  readonly handlers: EngagementHandlers;
  /** Notifies one user, now or at `deliverAt`; with `tx` it exists only if the caller commits. */
  notify(tx: Db | null, input: NotifyInput): Promise<void>;
  /** Cancels the pending notification under `key`; nothing pending is no error. */
  cancel(tx: Db | null, workspaceId: string, key: string): Promise<void>;
  /** Records applied writes: one activity entry, and the watchers' notifications. */
  recordWrites(tx: Db | null, input: RecordWritesInput): Promise<void>;
  /**
   * `store` with every write transaction recording its card writes through `recordWrites` before
   * it commits (recording.ts): AP-00 gives it to the WS-01 handlers and the WS-02 push (OQ-87).
   */
  recording(store: WorkspaceRepository): WorkspaceRepository;
  /**
   * The WS-03 stream's `activity` port: the entries recorded between two checkpoints, as the
   * caller may read them (GET …/activity's cut). AP-00 gives it to `createStreamService`.
   */
  readonly streamActivity: StreamActivity;
  /** The connectors to declare under /capabilities `notifications.connectors`. */
  connectors(): Connector[];
  /** /capabilities `notifications.webPush` (contract NotificationsInfo); null without VAPID keys. */
  webPush(): { vapidPublicKey: string } | null;
  readonly queues: { readonly deliver: QueueDef<{ pendingId: string }>; readonly channel: QueueDef<{ deliveryId: string }> };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD = /^(root|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** A domain call that breaks the input rules is a programming error, not a user's. */
function checkNotifyInput(input: NotifyInput): void {
  const bad = (what: string) => new TypeError(`notify: ${what}`);
  if (!UUID.test(input.workspaceId)) throw bad("workspaceId must be a UUID");
  if (input.userId === "" || input.userId.length > 200) throw bad("userId must be a user id");
  if (!KIND.test(input.kind) || input.kind.length > 64) throw bad("invalid kind");
  if (input.title === "" || [...input.title].length > 500) throw bad("title must be 1 to 500 characters");
  if (input.key !== undefined && !SCHEDULE_KEY.test(input.key)) throw bad("invalid key");
  if (input.deliverAt !== undefined && !isDateTime(input.deliverAt)) throw bad("deliverAt must be a date-time");
  if (input.cardId !== undefined && !CARD.test(input.cardId)) throw bad("invalid card id");
}

export function createEngagement(deps: EngagementDeps): Engagement {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => uuidV7(now().getTime()));
  const log = deps.log ?? rootLogger;
  const targets = deps.targets ?? defaultTargetPolicy();
  const fetchImpl = deps.fetch ?? guardedFetch(targets);
  const transports: Transports = { webhook: webhookTransport(fetchImpl), ...deps.transports };
  const push = deps.webPush === undefined ? undefined : webPushSender(deps.webPush, fetchImpl, now);
  const declared: ConnectorDecl[] = declaredConnectors(transports);
  const { repository, audience } = deps;

  const notifier = createNotifier({ repository, audience, jobs: deps.jobs, crypto: deps.crypto, transports, push, now, newId, log });

  const handlers = createEngagementHandlers({
    repository,
    store: deps.store,
    access: deps.access,
    audience,
    crypto: deps.crypto,
    notifier,
    connectors: () => declared,
    targetProblem: (url) => targetProblem(url, targets),
    webPush: push !== undefined,
    now,
    newId,
  });

  const engagement: Engagement = {
    handlers,

    async notify(tx, input) {
      checkNotifyInput(input);
      const workspaceId = input.workspaceId.toLowerCase();
      await repository.run(tx, (etx) =>
        notifier.post(etx, {
          workspaceId,
          // The server's own kind: no sender (contract Notification.actor absent).
          sender: null,
          create: {
            recipients: { principals: [input.userId] },
            body: { kind: input.kind, level: "info", text: input.title, ...(input.cardId === undefined ? {} : { cardId: input.cardId }) },
            ...(input.deliverAt === undefined ? {} : { deliverAt: input.deliverAt }),
            ...(input.key === undefined ? {} : { key: input.key }),
          },
          recipientCount: 1,
        }),
      );
    },

    async cancel(tx, workspaceId, key) {
      if (!SCHEDULE_KEY.test(key)) throw new TypeError("cancel: invalid key");
      await repository.run(tx, (etx) => etx.removePendingByKey(workspaceId.toLowerCase(), key));
    },

    async recordWrites(tx, input) {
      await repository.run(tx, async (etx) => {
        const entry = await appendActivity(etx, newId(), now().toISOString(), input);
        if (entry === null) return;
        const members = async () => new Set((await audience.people(etx.db, input.workspaceId)).map((p) => p.id));
        for (const notice of await watchNotices(etx, entry, input.writes, members)) {
          await notifier.post(etx, { workspaceId: input.workspaceId, sender: input.actorUserId, create: notice.create, recipientCount: 1 });
        }
      });
    },

    recording(store) {
      return recordingRepository(store, {
        record: (tx, input) => engagement.recordWrites(tx, input),
        prepare: (db, inputs) =>
          repository.run(db, async (etx) => {
            const writes = inputs.flatMap((input) => input.writes);
            await lockWatchFeeds(etx, inputs[0]?.workspaceId ?? "", writes);
          }),
        log,
      });
    },

    async streamActivity({ caller, repository: store, view, ws, after, upTo }) {
      if (BigInt(upTo) <= BigInt(after)) return [];
      const rows = await repository.as(caller.actor).run(null, (tx) => tx.activityBetween(ws, after, upTo));
      if (rows.length === 0) return [];
      return (await store.transact(ws, { write: false }, (wtx) => readableActivity(wtx, view, rows))) ?? [];
    },

    connectors: () => contractConnectors(declared, push !== undefined),

    webPush: () => (push === undefined ? null : { vapidPublicKey: push.vapidPublicKey }),

    queues: { deliver: notifier.deliverQueue, channel: notifier.channelQueue },
  };
  return engagement;
}
