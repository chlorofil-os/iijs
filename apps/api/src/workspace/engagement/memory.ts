// WS-05 engagement: an in-memory EngagementRepository, the double the unit's tests run against
// (no database). It keeps the orderings and uniqueness rules of the PostgreSQL repository
// (repository.ts, migration 0050): newest first by id, one pending notification per (workspace,
// key), one watch per (user, workspace, card), one push subscription per (user, endpoint).
// `state` is open for the tests to inspect. No rollback: a failing `fn` leaves its writes.
import type {
  ActivityRow,
  ChannelRow,
  DeliveryRow,
  EngagementRepository,
  EngagementTx,
  InboxNotification,
  PendingNotification,
  Preferences,
  PushSubscriptionRow,
  UserEventRow,
  WatchRow,
} from "./types.js";
import { withUserEvents } from "./userevents.js";

export interface InMemoryEngagementState {
  activity: Map<string, ActivityRow>;
  pending: Map<string, PendingNotification>;
  inbox: Map<string, InboxNotification>;
  watches: Map<string, WatchRow>;
  channels: Map<string, ChannelRow>;
  preferences: Map<string, Preferences>;
  push: Map<string, PushSubscriptionRow>;
  deliveries: Map<string, DeliveryRow>;
  /** The user stream feed (migration 0055), oldest first; ids from one counter across users. */
  userEvents: UserEventRow[];
}

export interface InMemoryEngagementRepository extends EngagementRepository {
  readonly state: InMemoryEngagementState;
}

const copy = <T>(value: T): T => structuredClone(value);

/** Newest first by id, older than `before`, at most `limit` + 1. */
function newestFirst<T extends { id: string }>(rows: Iterable<T>, before: string | undefined, limit: number): T[] {
  return [...rows]
    .filter((row) => before === undefined || row.id < before)
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, limit + 1)
    .map(copy);
}

export function createInMemoryEngagementRepository(): InMemoryEngagementRepository {
  const state: InMemoryEngagementState = {
    activity: new Map(),
    pending: new Map(),
    inbox: new Map(),
    watches: new Map(),
    channels: new Map(),
    preferences: new Map(),
    push: new Map(),
    deliveries: new Map(),
    userEvents: [],
  };
  let userEventSeq = 0;

  const tx: EngagementTx = {
    db: null,

    async appendActivity(row) {
      state.activity.set(row.id, copy(row));
    },
    async listActivity(workspaceId, query) {
      const since = query.since === undefined ? null : Date.parse(query.since);
      const rows = [...state.activity.values()].filter(
        (row) =>
          row.workspaceId === workspaceId &&
          (query.cardId === undefined || row.cardIds.includes(query.cardId)) &&
          (query.actorUserId === undefined || row.actorUserId === query.actorUserId) &&
          (since === null || Date.parse(row.at) >= since),
      );
      return newestFirst(rows, query.before, query.limit);
    },

    async activityBetween(workspaceId, after, upTo) {
      const [from, to] = [BigInt(after), BigInt(upTo)];
      return [...state.activity.values()]
        .filter((row) => row.workspaceId === workspaceId && row.sequence !== null && BigInt(row.sequence) > from && BigInt(row.sequence) <= to)
        .sort((a, b) => {
          const [x, y] = [BigInt(a.sequence ?? "0"), BigInt(b.sequence ?? "0")];
          return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        })
        .map(copy);
    },

    async insertPending(row) {
      if (row.key !== null && [...state.pending.values()].some((p) => p.workspaceId === row.workspaceId && p.key === row.key)) {
        throw new Error("uq_scheduled_notifications_workspace_id_schedule_key");
      }
      state.pending.set(row.id, copy(row));
    },
    async removePendingByKey(workspaceId, key, cardId) {
      const found = [...state.pending.values()].find(
        (p) => p.workspaceId === workspaceId && p.key === key && (cardId === undefined || p.body.cardId === cardId),
      );
      if (found === undefined) return null;
      state.pending.delete(found.id);
      return copy(found);
    },
    async findPendingByKey(workspaceId, key, cardId) {
      const found = [...state.pending.values()].find(
        (p) => p.workspaceId === workspaceId && p.key === key && (cardId === undefined || p.body.cardId === cardId),
      );
      return found === undefined ? null : copy(found);
    },
    async takePending(id) {
      const found = state.pending.get(id);
      if (found === undefined) return null;
      state.pending.delete(id);
      return copy(found);
    },
    async listScheduled(workspaceId, offset, limit) {
      return [...state.pending.values()]
        .filter((p) => p.workspaceId === workspaceId && p.isScheduled)
        .sort((a, b) => Date.parse(a.deliverAt) - Date.parse(b.deliverAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(offset, offset + limit + 1)
        .map(copy);
    },

    async insertInbox(row) {
      state.inbox.set(row.id, copy(row));
    },
    async insertInboxOnce(row) {
      if (state.inbox.has(row.id)) return false;
      state.inbox.set(row.id, copy(row));
      return true;
    },
    async listInbox(userId, query) {
      const rows = [...state.inbox.values()].filter(
        (n) =>
          n.recipientUserId === userId &&
          (query.workspaceId === undefined || n.workspaceId === query.workspaceId) &&
          (!query.unreadOnly || n.readAt === null),
      );
      return newestFirst(rows, query.before, query.limit);
    },
    async countUnread(userId, workspaceId) {
      return [...state.inbox.values()].filter(
        (n) => n.recipientUserId === userId && n.readAt === null && (workspaceId === undefined || n.workspaceId === workspaceId),
      ).length;
    },
    async markRead(userId, selection, readAt) {
      const changed: string[] = [];
      for (const n of state.inbox.values()) {
        if (n.recipientUserId !== userId || n.readAt !== null) continue;
        const hit = "ids" in selection ? selection.ids.includes(n.id) : Date.parse(n.createdAt) <= Date.parse(selection.before);
        if (!hit) continue;
        n.readAt = readAt;
        changed.push(n.id);
      }
      return changed;
    },
    async deleteInbox(userId, id) {
      const found = state.inbox.get(id);
      if (found === undefined || found.recipientUserId !== userId) return false;
      state.inbox.delete(id);
      return true;
    },

    async findWatch(userId, workspaceId, cardId) {
      const found = [...state.watches.values()].find((w) => w.userId === userId && w.workspaceId === workspaceId && w.cardId === cardId);
      return found === undefined ? null : copy(found);
    },
    async getWatch(id) {
      const found = state.watches.get(id);
      return found === undefined ? null : copy(found);
    },
    async insertWatch(row) {
      state.watches.set(row.id, copy(row));
    },
    async setWatchSubtree(id, subtree) {
      const found = state.watches.get(id);
      if (found !== undefined) found.subtree = subtree;
    },
    async deleteWatch(id) {
      return state.watches.delete(id);
    },
    async listWatches(userId, query) {
      const rows = [...state.watches.values()].filter(
        (w) => w.userId === userId && (query.workspaceId === undefined || w.workspaceId === query.workspaceId),
      );
      return newestFirst(rows, query.before, query.limit);
    },
    async watchesIn(workspaceId) {
      return [...state.watches.values()].filter((w) => w.workspaceId === workspaceId).map(copy);
    },

    async insertChannel(row) {
      state.channels.set(row.id, copy(row));
    },
    async getChannel(id) {
      const found = state.channels.get(id);
      return found === undefined ? null : copy(found);
    },
    async listChannels(scope) {
      return [...state.channels.values()]
        .filter((c) => ("userId" in scope ? c.target === "user" && c.ownerUserId === scope.userId : c.target === "workspace" && c.workspaceId === scope.workspaceId))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(copy);
    },
    async updateChannel(row) {
      if (state.channels.has(row.id)) state.channels.set(row.id, copy(row));
    },
    async deleteChannel(id) {
      return state.channels.delete(id);
    },

    async getPreferences(userId) {
      const found = state.preferences.get(userId);
      return found === undefined ? null : copy(found);
    },
    async putPreferences(userId, preferences) {
      state.preferences.set(userId, copy(preferences));
    },

    async listPushSubscriptions(userId) {
      return [...state.push.values()]
        .filter((sub) => sub.userId === userId)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(copy);
    },
    async getPushSubscription(id) {
      const found = state.push.get(id);
      return found === undefined ? null : copy(found);
    },
    async deletePushSubscriptionById(id) {
      state.push.delete(id);
      // The log rows go with the subscription (on delete cascade).
      for (const [key, row] of state.deliveries) if (row.pushSubscriptionId === id) state.deliveries.delete(key);
    },
    async upsertPushSubscription(row) {
      const existing = [...state.push.values()].find((s) => s.userId === row.userId && s.endpoint === row.endpoint);
      const id = existing?.id ?? row.id;
      state.push.set(id, copy({ ...row, id }));
      return id;
    },
    async deletePushSubscription(userId, endpoint) {
      for (const [id, s] of state.push) if (s.userId === userId && s.endpoint === endpoint) state.push.delete(id);
    },

    async insertDelivery(row) {
      state.deliveries.set(row.id, copy(row));
    },
    async getDelivery(id) {
      const found = state.deliveries.get(id);
      return found === undefined ? null : copy(found);
    },
    async updateDelivery(row) {
      if (state.deliveries.has(row.id)) state.deliveries.set(row.id, copy(row));
    },
    async digestRows(channelId, upTo) {
      const until = Date.parse(upTo);
      return [...state.deliveries.values()]
        .filter(
          (row) =>
            row.channelId === channelId &&
            row.digestAt !== null &&
            Date.parse(row.digestAt) <= until &&
            (row.status === "pending" || row.status === "retrying"),
        )
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(copy);
    },

    async lockUserFeeds() {
      // One process, no concurrent transactions: nothing to wait for.
    },

    async appendUserEvent(userId, type, data) {
      userEventSeq++;
      state.userEvents.push({ id: String(userEventSeq), userId, type, data: copy(data), at: new Date().toISOString() });
    },

    async userEventsAfter(userId, after, limit) {
      const from = BigInt(after);
      return state.userEvents.filter((e) => e.userId === userId && BigInt(e.id) > from).slice(0, limit).map(copy);
    },

    async userEventKept(userId, position) {
      return position === "0" || state.userEvents.some((e) => e.userId === userId && e.id === position);
    },

    async userEventHead(userId) {
      return state.userEvents.filter((e) => e.userId === userId).at(-1)?.id ?? "0";
    },

    async removeUserData(userId) {
      state.userEvents = state.userEvents.filter((e) => e.userId !== userId);
      const gone = new Set<string>();
      for (const [id, sub] of state.push) {
        if (sub.userId !== userId) continue;
        state.push.delete(id);
        gone.add(id);
      }
      for (const [id, channel] of state.channels) {
        if (channel.target !== "user" || channel.ownerUserId !== userId) continue;
        state.channels.delete(id);
        gone.add(id);
      }
      // The log rows go with their subscription or channel (on delete cascade).
      for (const [id, row] of state.deliveries) if (gone.has(row.pushSubscriptionId ?? "") || gone.has(row.channelId ?? "")) state.deliveries.delete(id);
      for (const [id, watch] of state.watches) if (watch.userId === userId) state.watches.delete(id);
      for (const [id, notification] of state.inbox) if (notification.recipientUserId === userId) state.inbox.delete(id);
      if (state.preferences.has(userId)) state.preferences.set(userId, { matrix: {}, digest: "instant" });
    },
  };

  const repository: InMemoryEngagementRepository = {
    state,
    as: () => repository,
    run: (_trx, fn) => fn(withUserEvents(tx)),
  };
  return repository;
}
