// AP-00 wiring: WS-05 engagement (specs/19 "## WS-05") on the ChloroFilOS contract surface. One
// Engagement per process, built in both roles before `jobs.start()`: it defines the two AP-08 queues
// (`engagement.deliver`, `engagement.channel`), whose workers run in the worker role and which the
// web role enqueues into. The web role mounts its contract operations and declares the feature
// `notifications` in /capabilities, with the connectors and, with VAPID keys, `webPush`.
//
// Outgoing requests (webhook channels, Web Push) go through the request-forgery guard of
// `workspace/engagement` (public https targets only, checked at registration and at each delivery,
// OQ-82). Web Push is offered only when AP-01 has the three WEB_PUSH_* keys; without them the
// server starts as before and offers the inbox and the webhook.
//
// The WS-01 card and document handlers and the WS-02 push write through `Engagement.recording`, so
// each write transaction records its activity entry and the watchers' notifications before it
// commits; the feature `activity` is declared. The per-user stream (`GET /me/stream`, with its
// ticket route) is mounted beside the WS-03 routes (OQ-87), and the WS-03 workspace stream sends
// the entries as `activity.appended` through `Engagement.streamActivity` (server.ts).
import type { Config } from "../platform/config/index.js";
import type { Database } from "../platform/db/index.js";
import type { Users } from "../iam/users/index.js";
import type { WorkspaceAccess, WorkspaceRepository } from "../workspace/store/index.js";
import { createEngagement, createEngagementRepository, createUserStreamService, userEventsPurger, workspaceAudience } from "../workspace/engagement/index.js";
import type { Engagement, EngagementHandlers, UserStreamService, WebPushKeys } from "../workspace/engagement/index.js";
import { createStreamTickets, revalidateWith } from "../workspace/stream/index.js";
import type { Authenticator } from "../iam/sessions/index.js";
import type { ContractRoute } from "./contract.js";
import type { PlatformUnits } from "./platform.js";

/** The VAPID keys of AP-01, if configured. */
export function webPushKeys(config: Config): WebPushKeys | undefined {
  const keys = config.webPush;
  return keys === undefined ? undefined : { publicKey: keys.publicKey, privateKey: keys.privateKey.reveal(), subject: keys.subject };
}

export function buildEngagement(config: Config, db: Database, platform: PlatformUnits, units: {
  store: WorkspaceRepository;
  access: WorkspaceAccess;
  users: Pick<Users, "listUsers">;
}): Engagement {
  const webPush = webPushKeys(config);
  // AP-20: the user stream keeps its events USER_EVENT_RETENTION_DAYS (migration 0055).
  platform.housekeeping.registerPurger(userEventsPurger(db));
  return createEngagement({
    repository: createEngagementRepository(db),
    store: units.store,
    access: units.access,
    audience: workspaceAudience(units.users),
    jobs: platform.jobs,
    crypto: platform.crypto,
    ...(webPush === undefined ? {} : { webPush }),
  });
}

/** The per-user stream (`GET /me/stream`, OQ-87): the feed in the database, tickets in WS-03's table, sessions through IAM-04. */
export function buildUserStream(db: Database, authenticator: Pick<Authenticator, "principalOfSession">): UserStreamService {
  return createUserStreamService({ repository: createEngagementRepository(db), revalidate: revalidateWith(authenticator), tickets: createStreamTickets(db) });
}

/**
 * /capabilities: the features `notifications` and `activity` (the WS-01 / WS-02 writes are recorded,
 * `Engagement.recording`) and the `notifications` member (contract NotificationsInfo).
 */
export function engagementCapabilities(engagement: Engagement): { features: { notifications: true; activity: true }; notifications: Record<string, unknown> } {
  const webPush = engagement.webPush();
  return {
    features: { notifications: true, activity: true },
    notifications: { connectors: engagement.connectors(), ...(webPush === null ? {} : { webPush }) },
  };
}

/** The contract operations of WS-05, paths of `@chlorofil-os/core` dist/contract/openapi.d.ts. */
export function engagementRoutes(h: EngagementHandlers): ContractRoute[] {
  return [
    { method: "GET", path: "/workspaces/:ws/people", handler: h.listPeople },
    { method: "GET", path: "/workspaces/:ws/activity", handler: h.listActivity },
    { method: "GET", path: "/me/notifications", handler: h.listNotifications },
    { method: "POST", path: "/me/notifications/read", handler: h.markNotificationsRead },
    { method: "DELETE", path: "/me/notifications/:notificationId", handler: h.deleteNotification },
    { method: "POST", path: "/workspaces/:ws/notifications", handler: h.createNotification },
    { method: "GET", path: "/workspaces/:ws/notifications/scheduled", handler: h.listScheduledNotifications },
    { method: "DELETE", path: "/workspaces/:ws/notifications/scheduled/:key", handler: h.cancelScheduledNotification },
    { method: "GET", path: "/me/notification-channels", handler: h.listChannels },
    { method: "POST", path: "/me/notification-channels", handler: h.createChannel },
    { method: "PATCH", path: "/me/notification-channels/:channelId", handler: h.updateChannel },
    { method: "DELETE", path: "/me/notification-channels/:channelId", handler: h.deleteChannel },
    { method: "POST", path: "/me/notification-channels/:channelId/test", handler: h.testChannel },
    { method: "POST", path: "/me/notification-channels/connect/:kind", handler: h.connectChannel },
    { method: "GET", path: "/workspaces/:ws/notification-channels", handler: h.listWorkspaceChannels },
    { method: "POST", path: "/workspaces/:ws/notification-channels", handler: h.createWorkspaceChannel },
    { method: "PATCH", path: "/workspaces/:ws/notification-channels/:channelId", handler: h.updateWorkspaceChannel },
    { method: "DELETE", path: "/workspaces/:ws/notification-channels/:channelId", handler: h.deleteWorkspaceChannel },
    { method: "POST", path: "/workspaces/:ws/notification-channels/:channelId/test", handler: h.testWorkspaceChannel },
    { method: "POST", path: "/workspaces/:ws/notification-channels/connect/:kind", handler: h.connectWorkspaceChannel },
    { method: "GET", path: "/me/notification-preferences", handler: h.getNotificationPreferences },
    { method: "PUT", path: "/me/notification-preferences", handler: h.putNotificationPreferences },
    { method: "POST", path: "/me/push-subscriptions", handler: h.createPushSubscription },
    { method: "DELETE", path: "/me/push-subscriptions", handler: h.deletePushSubscription },
    { method: "GET", path: "/me/watches", handler: h.listWatches },
    { method: "POST", path: "/me/watches", handler: h.putWatch },
    { method: "DELETE", path: "/me/watches/:watchId", handler: h.deleteWatch },
  ];
}
