// WS-04 share: grants (specs/19 "## WS-04"). What a caller holds on the cards of a workspace
// through grants and redeemed links, the access check `hasAccess` and the handlers of
// `UserDisabled` and `UserAnonymised` (doc 14 §5: every grant to or by the user is revoked).
//
// WS-01 does not import this unit: AP-00 fills the store's `WorkspaceAccess` port with WS-07's
// membership and `cardsHeld` below ("access check through an injected function, no import cycle").
// A role on a card covers its subtree; the role on a card is the best held on it or an ancestor
// (the reference server's rule, store access.ts).
//
// The LLD gives free functions; they need the two repositories, so AP-00 builds one Share with
// createShare, as it does for AP-06 createCrypto. (confirm: factory shape)
import type { Events } from "../../platform/events/index.js";
import { ROLE_RANK } from "../http.js";
import type { Caller, Role } from "../http.js";
import { ROOT_ID, atLeast, heldOn, lineageOf } from "../store/index.js";
import type { Held, WorkspaceRepository } from "../store/index.js";
import { redeemLink } from "./links.js";
import type { AnonymousView, Grant, ShareRepository } from "./types.js";

export interface ShareDeps {
  shares: ShareRepository;
  /** WS-01: the card lineage of an access check. */
  workspaces: WorkspaceRepository;
}

export interface Share {
  /**
   * Whether `principal` holds at least `role` on card `cardId` of `ws` through a live grant or a
   * redeemed live link on the card or an ancestor (specs/19 WS-04 public interface). Workspace
   * membership (owner, shared staff workspace) is WS-07's and is not looked at here.
   */
  hasAccess(principal: Caller, ws: string, cardId: string, role: Role): Promise<boolean>;
  /** Card id → the best role `principal` holds on that card by grant or link (store AccessView.cards). */
  cardsHeld(principal: Caller, ws: string): Promise<Map<string, Held>>;
  /**
   * Workspace id → the role `principal` holds on its root by grant or link, null when it holds
   * only a subtree (WS-07 listFor `granted`).
   */
  workspacesGranted(principal: Caller): Promise<Map<string, Role | null>>;
  /** See links.ts `redeemLink`. */
  redeemLink(token: string, principal: Caller | null): Promise<Grant | AnonymousView | null>;
}

/** The source of a held role (contract EffectivePermissions.source). */
function heldOf(grant: Grant): Held {
  return { role: grant.role, source: { kind: grant.linkId === null ? "grant" : "link", cardId: grant.cardId } };
}

/** Card id → the best role among `grants` on each card. */
export function cardsOf(grants: readonly Grant[]): Map<string, Held> {
  const out = new Map<string, Held>();
  for (const grant of grants) {
    const current = out.get(grant.cardId);
    if (current === undefined || ROLE_RANK[grant.role] > ROLE_RANK[current.role]) out.set(grant.cardId, heldOf(grant));
  }
  return out;
}

export function createShare({ shares, workspaces }: ShareDeps): Share {
  const cardsHeld = async (principal: Caller, ws: string) =>
    cardsOf(await shares.as(principal.actor).grantsHeld(principal.userId, ws));

  return {
    async hasAccess(principal, ws, cardId, role) {
      const cards = await cardsHeld(principal, ws);
      if (cards.size === 0) return false;
      const lineage = await workspaces.as(principal.actor).transact(ws, { write: false }, (tx) => lineageOf(tx, cardId));
      if (lineage === null || lineage.length === 0) return false;
      return atLeast(heldOn({ workspace: null, cards }, lineage), role);
    },

    cardsHeld,

    async workspacesGranted(principal) {
      const grants = await shares.as(principal.actor).grantsHeld(principal.userId, null);
      const byWorkspace = new Map<string, Grant[]>();
      for (const grant of grants) byWorkspace.set(grant.workspaceId, [...(byWorkspace.get(grant.workspaceId) ?? []), grant]);
      const out = new Map<string, Role | null>();
      for (const [ws, held] of byWorkspace) out.set(ws, cardsOf(held).get(ROOT_ID)?.role ?? null);
      return out;
    },

    redeemLink: (token, principal) => redeemLink(shares, token, principal),
  };
}

/**
 * Subscribes the WS-04 handlers of `UserDisabled` (IAM-01) and `UserAnonymised` (IAM-10): every
 * grant to or by the user is revoked, and so are the links the user made, whose redemptions
 * are grants by that user (specs/19 WS-04 behaviour 4; confirm: links too). Idempotent, so an
 * at-least-once redelivery changes nothing. AP-00 calls it once it builds AP-16. With `ports`,
 * `UserRolesChanged` (IAM-01) ends the direct grants to a user left without a staff role (OQ-88).
 */
export function subscribeShareHandlers(events: Events, shares: ShareRepository, ports?: ShareEventPorts): void {
  events.subscribe("UserDisabled", "WS-04.revoke", async (event, _id, ctx) => {
    await shares.as(ctx.actor).revokeAllOf(event.userId);
  });
  events.subscribe("UserAnonymised", "WS-04.revoke", async (event, _id, ctx) => {
    await shares.as(ctx.actor).revokeAllOf(event.userId);
  });
  if (ports === undefined) return;
  // OQ-88: a card is shared with staff only (OQ-81), so someone who no longer holds a staff role
  // loses every direct grant to them. The roles are read when the job runs, not taken from the
  // event, so a late redelivery after the role came back ends nothing.
  events.subscribe("UserRolesChanged", "WS-04.staff", async (event, _id, ctx) => {
    if (await ports.holdsStaffRole(event.userId)) return;
    await shares.as(ctx.actor).revokeGrantsTo(event.userId);
  });
}

/** What the WS-04 event handlers ask IAM-01, filled by AP-00. */
export interface ShareEventPorts {
  /** Whether the user holds a staff role now (operations, finance, tariff admin, super admin). */
  holdsStaffRole(userId: string): Promise<boolean>;
}
