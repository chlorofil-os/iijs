// WS-05 engagement: the contract handlers (specs/19 "## WS-05" public interface), one per
// operation of `@chlorofil-os/core` dist/contract/openapi.d.ts: listPeople, listActivity, the inbox
// (listNotifications, markNotificationsRead, deleteNotification), createNotification,
// listScheduledNotifications, cancelScheduledNotification, the channels of a user and of a
// workspace, preferences, push subscriptions and watches. HTTP-agnostic like WS-01 and WS-07
// (workspace/http.ts); AP-00 mounts them.
//
// Access: the WS-01 access view (WorkspaceAccess, filled by AP-00 from WS-07 and WS-04). An
// unknown workspace and one the caller does not reach are the same 404 (WS-01 behaviour 5); a
// card the caller cannot read is 403 where the contract says so. Workspace channels need the
// owner role on the root (contract: `share` on the root).
//
// Errors: RFC 9457 problems of the contract. A connector config failing its configSchema is
// 400 validation-failed with pointers into /config, as the contract's createChannel says.
// (confirm: specs/19 WS-05 "Errors" says 422 with field errors; the contract is the authority for
// the wire format of the WS-* units, specs/19 header.)
import type { Crypto } from "../../platform/crypto/index.js";
import type { HandlerRequest, HandlerResponse, Handler } from "../http.js";
import {
  forbidden,
  isPlainObject,
  json,
  notFound,
  problem,
  ProblemType,
  unauthenticated,
  validationFailed,
  workspaceIdOf,
} from "../http.js";
import type { Caller, FieldError } from "../http.js";
import {
  CARD_ID,
  DOCUMENT_LIMITS,
  ROOT_ID,
  atLeast,
  chars,
  heldOnCard,
  isResponse,
  readableIds,
  repositoryOf,
  roleTooLow,
  viewOf,
} from "../store/index.js";
import type { AccessView, WorkspaceAccess, WorkspaceRepository, WorkspaceTx } from "../store/index.js";
import { listedActivity, summaryOfTitles } from "./activity.js";
import { splitConfig, schemaProblem } from "./connectors.js";
import type { ConnectorDecl } from "./connectors.js";
import { DEFAULT_PREFERENCES, isDateTime, parseNotificationCreate, parsePreferences, SCHEDULE_KEY } from "./notifications.js";
import type { Notifier } from "./notifications.js";
import { directory } from "./people.js";
import { listedWatch } from "./watches.js";
import type { Audience, ChannelRow, ChannelTarget, EngagementRepository, EngagementTx, InboxNotification, PendingNotification } from "./types.js";

export interface EngagementHandlers {
  listPeople: Handler;
  listActivity: Handler;
  listNotifications: Handler;
  markNotificationsRead: Handler;
  deleteNotification: Handler;
  createNotification: Handler;
  listScheduledNotifications: Handler;
  cancelScheduledNotification: Handler;
  listChannels: Handler;
  createChannel: Handler;
  updateChannel: Handler;
  deleteChannel: Handler;
  testChannel: Handler;
  connectChannel: Handler;
  listWorkspaceChannels: Handler;
  createWorkspaceChannel: Handler;
  updateWorkspaceChannel: Handler;
  deleteWorkspaceChannel: Handler;
  testWorkspaceChannel: Handler;
  connectWorkspaceChannel: Handler;
  getNotificationPreferences: Handler;
  putNotificationPreferences: Handler;
  createPushSubscription: Handler;
  deletePushSubscription: Handler;
  listWatches: Handler;
  putWatch: Handler;
  deleteWatch: Handler;
}

export interface HandlerDeps {
  repository: EngagementRepository;
  store: WorkspaceRepository;
  access?: WorkspaceAccess | undefined;
  audience: Audience;
  crypto: Pick<Crypto, "encryptField" | "decryptField">;
  notifier: Notifier;
  connectors: () => readonly ConnectorDecl[];
  /**
   * The request-forgery guard (targets.ts) at registration: the field-error detail of a refused
   * webhook URL or push endpoint, null for an allowed one (OQ-82).
   */
  targetProblem: (url: string) => Promise<string | null>;
  /** Web Push is offered (VAPID keys configured); without it a subscription is 501. */
  webPush: boolean;
  now: () => Date;
  newId: () => string;
}

/** Contract Limit default; the cap is limits.maxPullLimit. (confirm: default 50, the reference server's) */
const DEFAULT_LIMIT = 50;
/** An id cursor: the id of the last item of the previous page. */
const ID_CURSOR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OFFSET_CURSOR = /^o(0|[1-9][0-9]{0,8})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URI = /^[a-z][a-z0-9+.-]*:[^\s]+$/i;
const MAX_TITLE = 100;

/** The config members of a connector that name an outgoing target (the webhook's `url`). */
const TARGET_FIELDS: Partial<Record<ConnectorDecl["kind"], string>> = { webhook: "url" };

/** A request answer thrown from inside a transaction. */
class Answer extends Error {
  constructor(readonly response: HandlerResponse) {
    super("answer");
  }
}

const invalid = (pointer: string, detail: string): HandlerResponse => validationFailed([{ pointer, detail }]);
const invalidOf = (error: FieldError): HandlerResponse => validationFailed([error]);
const isFieldError = (value: unknown): value is FieldError => isPlainObject(value) && typeof value["pointer"] === "string" && typeof value["detail"] === "string";
const noContent = (): HandlerResponse => ({ status: 204, headers: {} });
const gone = (title: string): HandlerResponse => problem(404, ProblemType.notFound, title);

function limitOf(raw: string | undefined): number | HandlerResponse {
  if (raw === undefined) return DEFAULT_LIMIT;
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) return invalid("/limit", "limit must be an integer of at least 1");
  return Math.min(Number(raw), DOCUMENT_LIMITS.maxPullLimit);
}

function idCursorOf(raw: string | undefined): string | undefined | HandlerResponse {
  if (raw === undefined) return undefined;
  if (!ID_CURSOR.test(raw)) return invalid("/cursor", "unknown cursor");
  return raw;
}

/** A page from `limit` + 1 rows: the items and the cursor of the next page. */
function pageOf<T extends { id: string }>(rows: T[], limit: number): { rows: T[]; next: string | null } {
  const more = rows.length > limit;
  const kept = more ? rows.slice(0, limit) : rows;
  return { rows: kept, next: more ? (kept.at(-1)?.id ?? null) : null };
}

const isAnswer = (value: unknown): value is HandlerResponse =>
  isPlainObject(value) && typeof value["status"] === "number" && isPlainObject(value["headers"]);

function listedNotification(row: InboxNotification): Record<string, unknown> {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kind: row.kind,
    level: row.level,
    text: row.text,
    ...(row.cardId === null ? {} : { cardId: row.cardId }),
    ...(row.action === null ? {} : { action: row.action }),
    // The sender's id only: the client names people from listPeople (behaviour 4).
    ...(row.actorUserId === null ? {} : { actor: { id: row.actorUserId } }),
    createdAt: row.createdAt,
    readAt: row.readAt,
  };
}

function listedScheduled(row: PendingNotification): Record<string, unknown> {
  return {
    id: row.id,
    ...(row.key === null ? {} : { key: row.key }),
    deliverAt: row.deliverAt,
    kind: row.body.kind,
    level: row.body.level,
    text: row.body.text,
    ...(row.body.cardId === undefined ? {} : { cardId: row.body.cardId }),
    recipients: row.recipients,
    ...(row.createdBy === null ? {} : { createdBy: row.createdBy }),
  };
}

function listedChannel(row: ChannelRow): Record<string, unknown> {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    target: row.target,
    ...(row.workspaceId === null ? {} : { workspaceId: row.workspaceId }),
    config: row.config,
    enabled: row.enabled,
    status: row.status,
    createdAt: row.createdAt,
  };
}

export function createEngagementHandlers(deps: HandlerDeps): EngagementHandlers {
  const { store, access, audience, crypto, notifier, now, newId } = deps;

  /** The guard's field error for the target a connector config names, if it refuses it. */
  async function targetOfConfig(decl: ConnectorDecl, config: Record<string, unknown>): Promise<HandlerResponse | null> {
    const field = TARGET_FIELDS[decl.kind];
    const url = field === undefined ? undefined : config[field];
    if (typeof url !== "string") return null;
    const detail = await deps.targetProblem(url);
    return detail === null ? null : invalid(`/config/${field ?? ""}`, `${field ?? ""} ${detail}`);
  }

  const engagementOf = (request: HandlerRequest): EngagementRepository =>
    request.caller ? deps.repository.as(request.caller.actor) : deps.repository;

  /** The caller of a `/me` route: 401 without one. */
  function me(request: HandlerRequest): Caller | HandlerResponse {
    return request.caller === undefined || request.caller === null ? unauthenticated() : request.caller;
  }

  async function run(request: HandlerRequest, fn: (tx: EngagementTx) => Promise<HandlerResponse>): Promise<HandlerResponse> {
    try {
      return await engagementOf(request).run(null, fn);
    } catch (error) {
      if (error instanceof Answer) return error.response;
      throw error;
    }
  }

  /**
   * Runs `fn` on workspace `ws` with the caller's access view: 401 for an anonymous caller, the
   * same 404 for an unknown workspace and one the caller does not reach.
   */
  async function inWorkspace(
    request: HandlerRequest,
    ws: string | null,
    fn: (wtx: WorkspaceTx, view: AccessView) => Promise<HandlerResponse>,
  ): Promise<HandlerResponse> {
    if (request.caller === null) return unauthenticated();
    if (ws === null) return notFound();
    const view = await viewOf(access, request, ws);
    if (isResponse(view)) return view;
    try {
      const result = await repositoryOf(store, request).transact(ws, { write: false }, (wtx) => fn(wtx, view));
      return result ?? notFound();
    } catch (error) {
      if (error instanceof Answer) return error.response;
      throw error;
    }
  }

  /** 404 for an unknown card, 403 for one the caller cannot read. */
  async function readableCard(wtx: WorkspaceTx, view: AccessView, cardId: string): Promise<void> {
    if ((await wtx.getCard(cardId)) === null) throw new Answer(gone("Card not found"));
    if ((await heldOnCard(wtx, view, cardId)) === null) throw new Answer(forbidden("You cannot read this card"));
  }

  /**
   * The caller's role on what a pending notification is about: its card, or the root without
   * one. A card deleted since keeps only the workspace-wide role.
   */
  async function heldOnPending(wtx: WorkspaceTx, view: AccessView, pending: PendingNotification) {
    const about = pending.body.cardId ?? ROOT_ID;
    if ((await wtx.getCard(about)) === null) return view.workspace;
    return heldOnCard(wtx, view, about);
  }

  async function peopleOf(request: HandlerRequest, ws: string) {
    return engagementOf(request).run(null, async (tx) => directory(await audience.people(tx.db, ws)));
  }

  // ---------------------------------------------------------------- channels (user and workspace)

  type Scope = { target: "user"; userId: string } | { target: "workspace"; userId: string; workspaceId: string };

  const scopeQuery = (scope: Scope) => (scope.target === "user" ? { userId: scope.userId } : { workspaceId: scope.workspaceId });

  function inScope(row: ChannelRow | null, scope: Scope): row is ChannelRow {
    if (row === null) return false;
    if (scope.target === "user") return row.target === "user" && row.ownerUserId === scope.userId;
    return row.target === "workspace" && row.workspaceId === scope.workspaceId;
  }

  async function sealed(decl: ConnectorDecl, secrets: Record<string, unknown>): Promise<Uint8Array | null> {
    if (decl.secretFields.length === 0 || Object.keys(secrets).length === 0) return null;
    return crypto.encryptField(JSON.stringify(secrets));
  }

  async function unsealed(row: ChannelRow): Promise<Record<string, unknown>> {
    return row.secretsEncrypted === null ? {} : (JSON.parse(await crypto.decryptField(row.secretsEncrypted)) as Record<string, unknown>);
  }

  function declFor(kind: unknown, target: ChannelTarget): ConnectorDecl | HandlerResponse {
    if (typeof kind !== "string") return invalid("/kind", "kind is required");
    const decl = deps.connectors().find((d) => d.kind === kind);
    if (decl === undefined) return invalid("/kind", `unknown connector kind ${kind}`);
    if (!decl.targets.includes(target)) return invalid("/kind", `${kind} has no ${target} target`);
    return decl;
  }

  function checkTitle(body: Record<string, unknown>): HandlerResponse | null {
    const title = body["title"];
    if (title !== undefined && (typeof title !== "string" || chars(title) > MAX_TITLE)) return invalid("/title", "title must be at most 100 characters");
    return null;
  }

  async function listChannelsIn(request: HandlerRequest, scope: Scope): Promise<HandlerResponse> {
    return run(request, async (tx) => json(200, { items: (await tx.listChannels(scopeQuery(scope))).map(listedChannel) }));
  }

  async function createChannelIn(request: HandlerRequest, scope: Scope): Promise<HandlerResponse> {
    const body = request.body;
    if (!isPlainObject(body)) return invalid("", "body must be an object");
    const extra = Object.keys(body).find((k) => !["kind", "title", "config"].includes(k));
    if (extra !== undefined) return invalid(`/${extra}`, `${extra} is not allowed`);
    const decl = declFor(body["kind"], scope.target);
    if (isAnswer(decl)) return decl;
    const badTitle = checkTitle(body);
    if (badTitle !== null) return badTitle;
    const config = body["config"];
    if (!isPlainObject(config)) return invalid("/config", "config must be an object");
    const problemOfConfig = schemaProblem(decl.configSchema, config, "/config");
    if (problemOfConfig !== null) return invalidOf(problemOfConfig);
    const refused = await targetOfConfig(decl, config);
    if (refused !== null) return refused;
    const split = splitConfig(decl, config);
    const title = typeof body["title"] === "string" && body["title"] !== "" ? body["title"] : decl.title;
    const row: ChannelRow = {
      id: newId(),
      kind: decl.kind,
      title,
      target: scope.target,
      ownerUserId: scope.userId,
      workspaceId: scope.target === "workspace" ? scope.workspaceId : null,
      config: split.config,
      secretsEncrypted: await sealed(decl, split.secrets),
      enabled: true,
      status: "active",
      createdAt: now().toISOString(),
    };
    return run(request, async (tx) => {
      await tx.insertChannel(row);
      return json(201, listedChannel(row));
    });
  }

  async function updateChannelIn(request: HandlerRequest, scope: Scope): Promise<HandlerResponse> {
    const id = request.params["channelId"] ?? "";
    const body = request.body;
    return run(request, async (tx) => {
      const row = await tx.getChannel(id);
      if (!inScope(row, scope)) return gone("Channel not found");
      if (!isPlainObject(body) || Object.keys(body).length === 0) return invalid("", "patch must be a non-empty object");
      const extra = Object.keys(body).find((k) => !["title", "config", "enabled"].includes(k));
      if (extra !== undefined) return invalid(`/${extra}`, `${extra} is not allowed`);
      const badTitle = checkTitle(body);
      if (badTitle !== null) return badTitle;
      if (body["enabled"] !== undefined && typeof body["enabled"] !== "boolean") return invalid("/enabled", "enabled must be a boolean");
      const next: ChannelRow = { ...row };
      if (body["config"] !== undefined) {
        const config = body["config"];
        if (!isPlainObject(config)) return invalid("/config", "config must be an object");
        const decl = deps.connectors().find((d) => d.kind === row.kind);
        if (decl === undefined) return invalid("/config", `connector ${row.kind} is no longer offered`);
        // Omitted secret fields keep their value (contract ChannelPatch.config).
        const merged = { ...(await unsealed(row)), ...config };
        const bad = schemaProblem(decl.configSchema, merged, "/config");
        if (bad !== null) return invalidOf(bad);
        const refused = await targetOfConfig(decl, merged);
        if (refused !== null) return refused;
        const split = splitConfig(decl, merged);
        next.config = split.config;
        next.secretsEncrypted = await sealed(decl, split.secrets);
      }
      if (typeof body["title"] === "string") next.title = body["title"] === "" ? row.title : body["title"];
      if (typeof body["enabled"] === "boolean") next.enabled = body["enabled"];
      await tx.updateChannel(next);
      return json(200, listedChannel(next));
    });
  }

  async function deleteChannelIn(request: HandlerRequest, scope: Scope): Promise<HandlerResponse> {
    const id = request.params["channelId"] ?? "";
    return run(request, async (tx) => {
      if (!inScope(await tx.getChannel(id), scope)) return gone("Channel not found");
      await tx.deleteChannel(id);
      return noContent();
    });
  }

  async function testChannelIn(request: HandlerRequest, scope: Scope): Promise<HandlerResponse> {
    const id = request.params["channelId"] ?? "";
    return run(request, async (tx) => {
      const row = await tx.getChannel(id);
      if (!inScope(row, scope)) return gone("Channel not found");
      await notifier.queueTest(tx, row);
      return { status: 202, headers: {} };
    });
  }

  /** No connector connects by OAuth, so every connect is the contract's 400. */
  function connectIn(request: HandlerRequest, target: ChannelTarget): HandlerResponse {
    const body = request.body;
    if (!isPlainObject(body) || typeof body["returnUrl"] !== "string" || !URI.test(body["returnUrl"])) return invalid("/returnUrl", "returnUrl must be a URI");
    const badTitle = checkTitle(body);
    if (badTitle !== null) return badTitle;
    const kind = request.params["kind"] ?? "";
    const decl = deps.connectors().find((d) => d.kind === kind);
    if (decl === undefined) return invalid("/kind", `unknown connector kind ${kind}`);
    return invalid("/kind", `${kind} connects by ${decl.connect}${decl.targets.includes(target) ? "" : `, and has no ${target} target`}`);
  }

  /** A workspace channel route: the owner role on the root (contract: `share` on the root). */
  async function asWorkspaceOwner(request: HandlerRequest, fn: (scope: Scope) => Promise<HandlerResponse> | HandlerResponse): Promise<HandlerResponse> {
    const ws = workspaceIdOf(request.params["ws"]);
    const caller = request.caller;
    return inWorkspace(request, ws, async (wtx, view) => {
      const held = await heldOnCard(wtx, view, ROOT_ID);
      if (!atLeast(held, "owner")) return roleTooLow(held, "manage the workspace's channels");
      if (caller === undefined || caller === null || ws === null) return unauthenticated();
      return fn({ target: "workspace", userId: caller.userId, workspaceId: ws });
    });
  }

  async function asUser(request: HandlerRequest, fn: (scope: Scope) => Promise<HandlerResponse> | HandlerResponse): Promise<HandlerResponse> {
    const caller = me(request);
    if (isAnswer(caller)) return caller;
    return fn({ target: "user", userId: caller.userId });
  }

  // ---------------------------------------------------------------- handlers

  return {
    async listPeople(request) {
      const ws = workspaceIdOf(request.params["ws"]);
      const cardId = request.query["cardId"];
      if (cardId !== undefined && !CARD_ID.test(cardId)) return invalid("/cardId", "invalid card id");
      return inWorkspace(request, ws, async (wtx, view) => {
        if (cardId !== undefined) await readableCard(wtx, view, cardId);
        return json(200, { items: await peopleOf(request, wtx.workspaceId) });
      });
    },

    async listActivity(request) {
      const ws = workspaceIdOf(request.params["ws"]);
      const { query } = request;
      const before = idCursorOf(query["cursor"]);
      if (isAnswer(before)) return before;
      const limit = limitOf(query["limit"]);
      if (isAnswer(limit)) return limit;
      const cardId = query["cardId"];
      if (cardId !== undefined && !CARD_ID.test(cardId)) return invalid("/cardId", "invalid card id");
      const actor = query["actor"];
      if (actor !== undefined && chars(actor) > 200) return invalid("/actor", "actor must be at most 200 characters");
      const since = query["since"];
      if (since !== undefined && !isDateTime(since)) return invalid("/since", "since must be a date-time");
      return inWorkspace(request, ws, async (wtx, view) => {
        const rows = await engagementOf(request).run(null, (tx) =>
          tx.listActivity(wtx.workspaceId, {
            limit,
            ...(before === undefined ? {} : { before }),
            ...(cardId === undefined ? {} : { cardId }),
            ...(actor === undefined ? {} : { actorUserId: actor }),
            ...(since === undefined ? {} : { since }),
          }),
        );
        const page = pageOf(rows, limit);
        // Only what the caller can read (L4). A caller with a workspace-wide role sees every entry
        // as stored. Any other caller sees the entry's cards it can read now, and a summary built
        // from their titles only (the stored one names every card of the batch); an entry left
        // with none is dropped. A deleted card is shown to no such caller: nothing tells whether
        // it was in a subtree the caller holds. (confirm: the reference server keeps one summary)
        const readable = await readableIds(wtx, view);
        const items: Record<string, unknown>[] = [];
        for (const row of page.rows) {
          if (readable === "all") {
            items.push(listedActivity(row));
            continue;
          }
          const shown = row.cardIds.filter((id) => readable.has(id));
          if (shown.length === 0) continue;
          if (shown.length === row.cardIds.length) {
            items.push(listedActivity(row));
            continue;
          }
          const titles: (string | null)[] = [];
          for (const id of shown) titles.push((await wtx.getCard(id))?.title ?? null);
          items.push(listedActivity(row, shown, summaryOfTitles(row.operation, titles)));
        }
        return json(200, { items, next: page.next });
      });
    },

    async listNotifications(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const { query } = request;
      const unread = query["unread"];
      if (unread !== undefined && unread !== "true" && unread !== "false") return invalid("/unread", "unread must be true or false");
      const ws = query["workspace"];
      if (ws !== undefined && !UUID.test(ws)) return invalid("/workspace", "workspace must be a UUID");
      const before = idCursorOf(query["cursor"]);
      if (isAnswer(before)) return before;
      const limit = limitOf(query["limit"]);
      if (isAnswer(limit)) return limit;
      const workspaceId = ws?.toLowerCase();
      return run(request, async (tx) => {
        const rows = await tx.listInbox(caller.userId, {
          unreadOnly: unread === "true",
          limit,
          ...(workspaceId === undefined ? {} : { workspaceId }),
          ...(before === undefined ? {} : { before }),
        });
        const page = pageOf(rows, limit);
        const count = await tx.countUnread(caller.userId, workspaceId);
        return json(200, { items: page.rows.map(listedNotification), next: page.next, unread: count });
      });
    },

    async markNotificationsRead(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const body = request.body;
      const byIds = isPlainObject(body) && Array.isArray(body["ids"]) && Object.keys(body).length === 1;
      const byTime = isPlainObject(body) && isDateTime(body["before"]) && Object.keys(body).length === 1;
      if (!byIds && !byTime) return invalid("", "give ids (1 to 500) or before (a date-time)");
      let selection: { ids: string[] } | { before: string };
      if (byIds) {
        const ids = (body as { ids: unknown[] }).ids;
        if (ids.length === 0 || ids.length > 500 || ids.some((id) => typeof id !== "string" || chars(id) > 128)) {
          return invalid("/ids", "ids must hold 1 to 500 strings of at most 128 characters");
        }
        selection = { ids: ids as string[] };
      } else {
        selection = { before: (body as { before: string }).before };
      }
      return run(request, async (tx) => json(200, { ids: await tx.markRead(caller.userId, selection, now().toISOString()) }));
    },

    async deleteNotification(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const id = request.params["notificationId"] ?? "";
      return run(request, async (tx) => ((await tx.deleteInbox(caller.userId, id)) ? noContent() : gone("Notification not found")));
    },

    async createNotification(request) {
      if (request.caller === null) return unauthenticated();
      const ws = workspaceIdOf(request.params["ws"]);
      if (ws === null) return notFound();
      const create = parseNotificationCreate(request.body);
      if (isFieldError(create)) return invalidOf(create);
      const sender = request.caller?.userId ?? null;
      return inWorkspace(request, ws, async (wtx, view) => {
        if (create.body.cardId !== undefined) await readableCard(wtx, view, create.body.cardId);
        const people = await peopleOf(request, ws);
        const members = new Set(people.map((p) => p.id));
        const outsider = (create.recipients.principals ?? []).findIndex((p) => !members.has(p));
        if (outsider >= 0) return invalid(`/recipients/principals/${outsider}`, "this principal has no access to the workspace");
        const recipientCount = create.recipients.workspace === true
          ? people.length
          : (create.recipients.principals ?? []).length;
        const receipt = await engagementOf(request).run(null, (tx) => notifier.post(tx, { workspaceId: ws, sender, create, recipientCount }));
        return json(201, receipt);
      });
    },

    async listScheduledNotifications(request) {
      const ws = workspaceIdOf(request.params["ws"]);
      const cursor = request.query["cursor"];
      if (cursor !== undefined && !OFFSET_CURSOR.test(cursor)) return invalid("/cursor", "unknown cursor");
      const offset = cursor === undefined ? 0 : Number(cursor.slice(1));
      const limit = DEFAULT_LIMIT;
      return inWorkspace(request, ws, async (wtx, view) => {
        const rows = await engagementOf(request).run(null, (tx) => tx.listScheduled(wtx.workspaceId, offset, limit));
        const more = rows.length > limit;
        // Only what the caller can read (L4): a pending notification is listed to a caller with a
        // role on its card (the root without one). A page may hold fewer than `limit` items.
        const items: Record<string, unknown>[] = [];
        for (const row of rows.slice(0, limit)) if ((await heldOnPending(wtx, view, row)) !== null) items.push(listedScheduled(row));
        return json(200, { items, next: more ? `o${offset + limit}` : null });
      });
    },

    async cancelScheduledNotification(request) {
      const ws = workspaceIdOf(request.params["ws"]);
      const key = request.params["key"] ?? "";
      if (!SCHEDULE_KEY.test(key)) return invalid("/key", "invalid key");
      const cardId = request.query["cardId"];
      if (cardId !== undefined && !CARD_ID.test(cardId)) return invalid("/cardId", "invalid card id");
      const callerId = request.caller?.userId ?? null;
      return inWorkspace(request, ws, async (wtx, view) => {
        const pending = await engagementOf(request).run(null, (tx) => tx.findPendingByKey(wtx.workspaceId, key, cardId));
        if (pending === null) return gone("Nothing is scheduled under this key");
        // Its sender, or an editor of its card (the root without one), cancels it; a caller who
        // cannot read the card is 403 too. (confirm: the reference server only asks for access to
        // the workspace; the contract declares 403 and specs/08 denies by default)
        const held = await heldOnPending(wtx, view, pending);
        if (held === null) return forbidden("You cannot read the card of this notification");
        const ownSender = callerId !== null && pending.createdBy === callerId;
        if (!ownSender && !atLeast(held, "editor")) return roleTooLow(held, "cancel a notification someone else scheduled");
        const removed = await engagementOf(request).run(null, (tx) => tx.removePendingByKey(wtx.workspaceId, key, cardId));
        return removed === null ? gone("Nothing is scheduled under this key") : noContent();
      });
    },

    listChannels: (request) => asUser(request, (scope) => listChannelsIn(request, scope)),
    createChannel: (request) => asUser(request, (scope) => createChannelIn(request, scope)),
    updateChannel: (request) => asUser(request, (scope) => updateChannelIn(request, scope)),
    deleteChannel: (request) => asUser(request, (scope) => deleteChannelIn(request, scope)),
    testChannel: (request) => asUser(request, (scope) => testChannelIn(request, scope)),
    connectChannel: (request) => asUser(request, () => connectIn(request, "user")),
    listWorkspaceChannels: (request) => asWorkspaceOwner(request, (scope) => listChannelsIn(request, scope)),
    createWorkspaceChannel: (request) => asWorkspaceOwner(request, (scope) => createChannelIn(request, scope)),
    updateWorkspaceChannel: (request) => asWorkspaceOwner(request, (scope) => updateChannelIn(request, scope)),
    deleteWorkspaceChannel: (request) => asWorkspaceOwner(request, (scope) => deleteChannelIn(request, scope)),
    testWorkspaceChannel: (request) => asWorkspaceOwner(request, (scope) => testChannelIn(request, scope)),
    connectWorkspaceChannel: (request) => asWorkspaceOwner(request, () => connectIn(request, "workspace")),

    async getNotificationPreferences(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      return run(request, async (tx) => json(200, (await tx.getPreferences(caller.userId)) ?? DEFAULT_PREFERENCES));
    },

    async putNotificationPreferences(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const preferences = parsePreferences(request.body);
      if (isFieldError(preferences)) return invalidOf(preferences);
      return run(request, async (tx) => {
        await tx.putPreferences(caller.userId, preferences);
        return json(200, preferences);
      });
    },

    async createPushSubscription(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const body = request.body;
      if (!isPlainObject(body) || typeof body["endpoint"] !== "string" || chars(body["endpoint"]) > 2048 || !URI.test(body["endpoint"])) {
        return invalid("/endpoint", "endpoint must be a URI of at most 2048 characters");
      }
      const keys = body["keys"];
      if (!isPlainObject(keys) || typeof keys["p256dh"] !== "string" || typeof keys["auth"] !== "string" || chars(keys["p256dh"]) > 256 || chars(keys["auth"]) > 256) {
        return invalid("/keys", "keys needs p256dh and auth of at most 256 characters");
      }
      const expirationTime = body["expirationTime"];
      if (expirationTime !== undefined && expirationTime !== null && typeof expirationTime !== "number") {
        return invalid("/expirationTime", "expirationTime must be a number or null");
      }
      const endpoint = body["endpoint"];
      // Without VAPID keys no push is sent, so no subscription is taken (contract 501).
      if (!deps.webPush) return problem(501, "urn:chlorofil:problem:not-implemented", "Web Push not offered");
      const refused = await deps.targetProblem(endpoint);
      if (refused !== null) return invalid("/endpoint", `endpoint ${refused}`);
      const expiresAt = typeof expirationTime === "number" && Number.isFinite(expirationTime) ? new Date(expirationTime) : null;
      if (expiresAt !== null && Number.isNaN(expiresAt.getTime())) return invalid("/expirationTime", "expirationTime is out of range");
      const authEncrypted = await crypto.encryptField(keys["auth"] as string);
      return run(request, async (tx) => {
        const id = await tx.upsertPushSubscription({
          id: newId(),
          userId: caller.userId,
          endpoint,
          p256dhKey: keys["p256dh"] as string,
          authEncrypted,
          expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
        });
        return json(201, { id });
      });
    },

    async deletePushSubscription(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const endpoint = request.query["endpoint"];
      if (endpoint === undefined || endpoint === "" || chars(endpoint) > 2048 || !URI.test(endpoint)) {
        return invalid("/endpoint", "endpoint must be a URI of at most 2048 characters");
      }
      return run(request, async (tx) => {
        await tx.deletePushSubscription(caller.userId, endpoint);
        return noContent();
      });
    },

    async listWatches(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const { query } = request;
      const ws = query["workspace"];
      if (ws !== undefined && !UUID.test(ws)) return invalid("/workspace", "workspace must be a UUID");
      const before = idCursorOf(query["cursor"]);
      if (isAnswer(before)) return before;
      const limit = limitOf(query["limit"]);
      if (isAnswer(limit)) return limit;
      const rows = await engagementOf(request).run(null, (tx) =>
        tx.listWatches(caller.userId, {
          limit,
          ...(ws === undefined ? {} : { workspaceId: ws.toLowerCase() }),
          ...(before === undefined ? {} : { before }),
        }),
      );
      const page = pageOf(rows, limit);
      // A watch whose owner no longer reaches the workspace, or whose card is gone, is inaccessible.
      const membersOf = new Map<string, Set<string>>();
      const items: Record<string, unknown>[] = [];
      for (const row of page.rows) {
        let members = membersOf.get(row.workspaceId);
        if (members === undefined) {
          members = new Set((await peopleOf(request, row.workspaceId)).map((p) => p.id));
          membersOf.set(row.workspaceId, members);
        }
        const card = await repositoryOf(store, request).transact(row.workspaceId, { write: false }, (wtx) => wtx.getCard(row.cardId));
        items.push(listedWatch(row, !members.has(caller.userId) || card === null || card === undefined));
      }
      return json(200, { items, next: page.next });
    },

    async putWatch(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const body = request.body;
      if (!isPlainObject(body)) return invalid("", "body must be an object");
      const extra = Object.keys(body).find((k) => !["workspaceId", "cardId", "subtree"].includes(k));
      if (extra !== undefined) return invalid(`/${extra}`, `${extra} is not allowed`);
      const ws = workspaceIdOf(body["workspaceId"]);
      if (ws === null) return invalid("/workspaceId", "workspaceId must be a UUID");
      const cardId = body["cardId"];
      if (typeof cardId !== "string" || !CARD_ID.test(cardId)) return invalid("/cardId", "invalid card id");
      const subtree = body["subtree"];
      if (typeof subtree !== "boolean") return invalid("/subtree", "subtree must be a boolean");
      return inWorkspace(request, ws, async (wtx, view) => {
        await readableCard(wtx, view, cardId);
        return engagementOf(request).run(null, async (tx) => {
          const existing = await tx.findWatch(caller.userId, ws, cardId);
          if (existing !== null) {
            await tx.setWatchSubtree(existing.id, subtree);
            return json(200, listedWatch({ ...existing, subtree }, false));
          }
          const row = { id: newId(), userId: caller.userId, workspaceId: ws, cardId, subtree, createdAt: now().toISOString() };
          await tx.insertWatch(row);
          return json(201, listedWatch(row, false));
        });
      });
    },

    async deleteWatch(request) {
      const caller = me(request);
      if (isAnswer(caller)) return caller;
      const id = request.params["watchId"] ?? "";
      return run(request, async (tx) => {
        const watch = await tx.getWatch(id);
        if (watch === null || watch.userId !== caller.userId) return gone("Watch not found");
        await tx.deleteWatch(id);
        return noContent();
      });
    },
  };
}
