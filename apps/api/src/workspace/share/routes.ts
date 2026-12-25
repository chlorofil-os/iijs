// WS-04 share: the L4 handlers of the ChloroFilOS contract (`@chlorofil-os/core`
// dist/contract/openapi.d.ts): getEffectivePermissions, listGrants, createGrant, deleteGrant,
// listLinkTokens, createLinkToken, revokeLinkToken and redeemLinkToken. HTTP-agnostic like the
// WS-01 handlers: the route layer (AP-00 wiring/contract.ts) passes params, body and caller.
//
// Roles follow the reference server (contract/fake/server.mjs): reading grants, links and
// permissions needs viewer on the card, changing them owner. The rules of specs/19 WS-04 win
// over the contract where they differ:
//  - a link gives the viewer role only (behaviour 2; the contract also allows editor): any other
//    role is 400;
//  - an unknown, expired or revoked token is one uniform 404 (the contract has 410 link-expired);
//  - only `user` principals are granted: the workspace schema holds no e-mail address, and
//    calc-v2 has no groups (confirm).
import { forbidden, isPlainObject, isRole, json, notFound, unauthenticated, validationFailed, workspaceIdOf } from "../http.js";
import type { Caller, Handler, HandlerRequest, HandlerResponse, Role } from "../http.js";
import { CARD_ID, ROOT_ID, actionsOf, atLeast, heldOn, isResponse, lineageOf, repositoryOf, roleTooLow, viewOf } from "../store/index.js";
import type { Held, WorkspaceAccess, WorkspaceRepository } from "../store/index.js";
import { createShare } from "./grants.js";
import { newLinkToken } from "./links.js";
import type { Grant, LinkToken, ShareRepository } from "./types.js";

export interface ShareHandlers {
  /** GET /workspaces/{ws}/cards/{id}/permissions */
  getEffectivePermissions: Handler;
  /** GET /workspaces/{ws}/cards/{id}/grants */
  listGrants: Handler;
  /** POST /workspaces/{ws}/cards/{id}/grants */
  createGrant: Handler;
  /** DELETE /workspaces/{ws}/cards/{id}/grants/{grantId} */
  deleteGrant: Handler;
  /** GET /workspaces/{ws}/cards/{id}/links */
  listLinkTokens: Handler;
  /** POST /workspaces/{ws}/cards/{id}/links */
  createLinkToken: Handler;
  /** DELETE /workspaces/{ws}/cards/{id}/links/{linkId} */
  revokeLinkToken: Handler;
  /** POST /links/{token} */
  redeemLinkToken: Handler;
}

export interface ShareHandlerOptions {
  /** WS-01: card existence and lineage. */
  repository: WorkspaceRepository;
  shares: ShareRepository;
  /** What a caller holds (WS-07 membership and WS-04 grants, composed by AP-00); without it every caller is an owner. */
  access?: WorkspaceAccess | undefined;
  /**
   * IAM-01, filled by AP-00: with it a card is shared with named staff (OQ-81). Only staff share,
   * a grant or a link, never on the root card, and a grant goes to another active member of staff;
   * listed grants carry the person's name. Without it the reference server's rules apply.
   */
  people?: SharePeople | undefined;
}

/** A person a card may be shared with. */
export interface SharePerson {
  /** Full name, the grant's `displayName`. */
  name: string;
  /** An active account holding a staff role. */
  activeStaff: boolean;
}

export interface SharePeople {
  /** The user with this id, or null when there is none. */
  find(userId: string): Promise<SharePerson | null>;
}

/** Contract Timestamp (RFC 3339 date-time). */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const noContent = (): HandlerResponse => ({ status: 204, headers: {} });

/** Contract Grant of a stored grant as listed on card `onCard`. */
function grantJson(grant: Grant, onCard: string, displayName?: string): Record<string, unknown> {
  return {
    id: grant.grantId,
    cardId: grant.cardId,
    principal: { kind: "user", id: grant.granteeUserId, ...(displayName === undefined ? {} : { displayName }) },
    role: grant.role,
    ...(grant.cardId === onCard ? {} : { inheritedFrom: grant.cardId }),
    createdAt: grant.createdAt,
  };
}

/** Contract LinkToken; `token` only in the create response. */
function linkJson(link: LinkToken, token?: string): Record<string, unknown> {
  return {
    id: link.linkId,
    cardId: link.cardId,
    role: link.role,
    ...(token === undefined ? {} : { token }),
    expiresAt: link.expiresAt,
    createdAt: link.createdAt,
  };
}

/** The 400 of a GrantCreate body, or the grantee and role. */
function grantBody(body: unknown): HandlerResponse | { granteeUserId: string; role: Role } {
  if (!isPlainObject(body)) return validationFailed([{ pointer: "", detail: "body must be an object" }]);
  const principal = body["principal"];
  if (!isPlainObject(principal)) return validationFailed([{ pointer: "/principal", detail: "principal must be an object" }]);
  if (principal["kind"] !== "user") {
    return validationFailed([{ pointer: "/principal/kind", detail: "only user principals can be granted" }]);
  }
  const id = principal["id"];
  if (typeof id !== "string" || !UUID.test(id)) return validationFailed([{ pointer: "/principal/id", detail: "id must be a user id" }]);
  const role = body["role"];
  if (!isRole(role)) return validationFailed([{ pointer: "/role", detail: "role must be viewer, editor or owner" }]);
  return { granteeUserId: id.toLowerCase(), role };
}

/** The 400 of a LinkTokenCreate body, or its expiry (ISO 8601 UTC, or null). */
function linkBody(body: unknown): HandlerResponse | { expiresAt: string | null } {
  if (!isPlainObject(body)) return validationFailed([{ pointer: "", detail: "body must be an object" }]);
  if (body["role"] !== "viewer") return validationFailed([{ pointer: "/role", detail: "a link gives the viewer role only" }]);
  const expiresAt = body["expiresAt"] ?? null;
  if (expiresAt === null) return { expiresAt: null };
  if (typeof expiresAt !== "string" || !DATE_TIME.test(expiresAt) || Number.isNaN(Date.parse(expiresAt))) {
    return validationFailed([{ pointer: "/expiresAt", detail: "expiresAt must be a date-time or null" }]);
  }
  return { expiresAt: new Date(Date.parse(expiresAt)).toISOString() };
}

/** What a card handler works with once the card and the caller's role on it are known. */
interface OnCard {
  ws: string;
  id: string;
  /** The card and its ancestors, card first, root last. */
  lineage: string[];
  held: Held | null;
  /** The caller; null only without a route layer (handler tests without a caller). */
  caller: Caller | null;
  shares: ShareRepository;
}

export function createShareHandlers({ repository, shares, access, people }: ShareHandlerOptions): ShareHandlers {
  const share = createShare({ shares, workspaces: repository });

  /**
   * Resolves workspace, card and the caller's role; 404 for an unknown workspace or card or a
   * caller who reaches nothing there, 403 below `min` (`min` null: any role, even none).
   */
  async function onCard(
    request: HandlerRequest,
    min: Role | null,
    action: string,
    fn: (target: OnCard) => Promise<HandlerResponse>,
  ): Promise<HandlerResponse> {
    const ws = workspaceIdOf(request.params["ws"]);
    const id = request.params["id"];
    if (ws === null || id === undefined || !CARD_ID.test(id)) return notFound();
    const view = await viewOf(access, request, ws);
    if (isResponse(view)) return view;
    const caller = request.caller ?? null;
    const scoped = caller === null ? shares : shares.as(caller.actor);
    const found = await repositoryOf(repository, request).transact(ws, { write: false }, async (tx) => {
      if ((await tx.getCard(id)) === null) return null;
      return lineageOf(tx, id);
    });
    if (found === null || found.length === 0) return notFound();
    const held = heldOn(view, found);
    if (min !== null && !atLeast(held, min)) return roleTooLow(held, action);
    return fn({ ws, id, lineage: found, held, caller, shares: scoped });
  }

  /** The caller who makes a change (a change always names who made it). */
  const changer = (target: OnCard): Caller | HandlerResponse => target.caller ?? unauthenticated();

  /** With named staff (OQ-81): why `who` may not share card `id`, or null when they may. */
  const notShared = (who: Caller | null, id: string): HandlerResponse | null => {
    if (people === undefined) return null;
    if (who?.staff !== true) return forbidden("Only staff share cards");
    if (id === ROOT_ID) return forbidden("Share a card, not the whole workspace");
    return null;
  };

  /** The name of each grantee that `people` knows, by user id. */
  const namesOf = async (grants: readonly Grant[]): Promise<Map<string, string>> => {
    const names = new Map<string, string>();
    if (people === undefined) return names;
    for (const userId of new Set(grants.map((grant) => grant.granteeUserId))) {
      const person = await people.find(userId);
      if (person !== null) names.set(userId, person.name);
    }
    return names;
  };

  return {
    getEffectivePermissions: (request) =>
      onCard(request, null, "read this card", async ({ id, held, caller }) => {
        const actions = actionsOf(held?.role ?? null);
        if (notShared(caller, id) !== null) actions["share"] = false;
        return json(200, { role: held?.role ?? null, source: held?.source ?? { kind: "anonymous" }, actions });
      }),

    listGrants: (request) =>
      onCard(request, "viewer", "see the grants of this card", async ({ ws, id, lineage, shares: scoped }) => {
        const grants = await scoped.directGrantsOn(ws, lineage);
        const names = await namesOf(grants);
        // Root first, down to the card (the reference server's order); oldest first per card.
        const depth = (grant: Grant) => lineage.length - lineage.indexOf(grant.cardId);
        const items = [...grants].sort((a, b) => depth(a) - depth(b)).map((grant) => grantJson(grant, id, names.get(grant.granteeUserId)));
        return json(200, { items });
      }),

    createGrant: (request) =>
      onCard(request, "owner", "share this card", async (target) => {
        const who = changer(target);
        if ("status" in who) return who;
        const refused = notShared(who, target.id);
        if (refused !== null) return refused;
        const input = grantBody(request.body);
        if ("status" in input) return input;
        let name: string | undefined;
        if (people !== undefined) {
          const person = input.granteeUserId === who.userId.toLowerCase() ? null : await people.find(input.granteeUserId);
          if (person === null || !person.activeStaff) {
            return validationFailed([{ pointer: "/principal/id", detail: "Name another member of staff with an active account" }]);
          }
          name = person.name;
        }
        const grant = await target.shares.putGrant({ workspaceId: target.ws, cardId: target.id, ...input, createdBy: who.userId });
        return json(201, grantJson(grant, target.id, name));
      }),

    deleteGrant: (request) =>
      onCard(request, "owner", "revoke a grant on this card", async ({ ws, id, shares: scoped }) => {
        const grantId = request.params["grantId"] ?? "";
        if (!UUID.test(grantId)) return notFound();
        return (await scoped.deleteGrant(ws, id, grantId.toLowerCase())) ? noContent() : notFound();
      }),

    listLinkTokens: (request) =>
      onCard(request, "viewer", "see the links of this card", async ({ ws, id, shares: scoped }) => {
        const links = await scoped.liveLinksOn(ws, id);
        return json(200, { items: links.map((link) => linkJson(link)) });
      }),

    createLinkToken: (request) =>
      onCard(request, "owner", "share this card", async (target) => {
        const who = changer(target);
        if ("status" in who) return who;
        const refused = notShared(who, target.id);
        if (refused !== null) return refused;
        const input = linkBody(request.body);
        if ("status" in input) return input;
        const { token, tokenHash } = newLinkToken();
        const link = await target.shares.insertLink({
          workspaceId: target.ws,
          cardId: target.id,
          tokenHash,
          role: "viewer",
          expiresAt: input.expiresAt,
          createdBy: who.userId,
        });
        return json(201, linkJson(link, token));
      }),

    revokeLinkToken: (request) =>
      onCard(request, "owner", "revoke a link on this card", async ({ ws, id, shares: scoped }) => {
        const linkId = request.params["linkId"] ?? "";
        if (!UUID.test(linkId)) return notFound();
        return (await scoped.revokeLink(ws, id, linkId.toLowerCase())) ? noContent() : notFound();
      }),

    async redeemLinkToken(request) {
      const token = request.params["token"] ?? "";
      const redeemed = await share.redeemLink(token, request.caller ?? null);
      // Unknown, expired and revoked are one answer (specs/19 WS-04 "Errors").
      if (redeemed === null) return notFound();
      return json(200, { workspaceId: redeemed.workspaceId, cardId: redeemed.cardId, role: redeemed.role });
    },
  };
}
