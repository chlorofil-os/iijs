// WS-04 share: the types of grants and link tokens and the repository port over
// `workspace.grants` and `workspace.links` (migration 0049; specs/19 "## WS-04" LLD).
import type { Actor } from "../../platform/db/index.js";
import type { Role } from "../http.js";

/**
 * A role on a card subtree held by one user (specs/19 WS-04 LLD `Grant`). Beside the LLD fields:
 * the id (contract Grant.id), the instant it was made and the link a redemption came from
 * (null for a direct grant). (confirm: fields beyond the LLD)
 */
export interface Grant {
  grantId: string;
  workspaceId: string;
  cardId: string;
  granteeUserId: string;
  role: Role;
  /** The owner who shared, or for a redeemed link the link's creator. */
  createdBy: string;
  linkId: string | null;
  /** ISO 8601 UTC. */
  createdAt: string;
}

/** A direct grant to make or to replace (one per card and grantee). */
export interface GrantInput {
  workspaceId: string;
  cardId: string;
  granteeUserId: string;
  role: Role;
  createdBy: string;
}

/**
 * A link token as stored (specs/19 WS-04 LLD `LinkToken`): the token itself is never kept, only
 * its SHA-256. Beside the LLD fields: the id (contract LinkToken.id), creator and instant made.
 */
export interface LinkToken {
  linkId: string;
  tokenHash: string;
  workspaceId: string;
  cardId: string;
  role: "viewer";
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface LinkInput {
  workspaceId: string;
  cardId: string;
  tokenHash: string;
  role: "viewer";
  expiresAt: string | null;
  createdBy: string;
}

/**
 * What a link redeemed without a signed-in user gives: where it points, no grant (contract
 * redeemLinkToken: "for an anonymous caller it may issue a session (backend-specific)"). The
 * card data is still read only under a session. (confirm: no anonymous session is issued)
 */
export interface AnonymousView {
  kind: "anonymous";
  workspaceId: string;
  cardId: string;
  role: "viewer";
}

/** The outcome of redeeming a live link: where it points and, for a user, the grant it made. */
export interface Redemption {
  workspaceId: string;
  cardId: string;
  role: "viewer";
  grant: Grant | null;
}

/**
 * The share unit's port to PostgreSQL. "Live" means: a direct grant, or a grant from a link that
 * is neither revoked nor expired; a link that is neither revoked nor expired.
 */
export interface ShareRepository {
  /** The same repository with every statement run as `actor` (AP-02). The in-memory one returns itself. */
  as(actor: Actor): ShareRepository;
  /** The live grants `userId` holds in workspace `ws`, or in every workspace when `ws` is null. */
  grantsHeld(userId: string, ws: string | null): Promise<Grant[]>;
  /** The direct grants (not from a link) on these cards of `ws`, oldest first. */
  directGrantsOn(ws: string, cardIds: readonly string[]): Promise<Grant[]>;
  /** Makes the direct grant, or replaces the role of the one on the same card for the same user. */
  putGrant(input: GrantInput): Promise<Grant>;
  /** Deletes the direct grant `grantId` held on `cardId`; false when there is none. */
  deleteGrant(ws: string, cardId: string, grantId: string): Promise<boolean>;
  /** The live links on the card, oldest first. */
  liveLinksOn(ws: string, cardId: string): Promise<LinkToken[]>;
  insertLink(input: LinkInput): Promise<LinkToken>;
  /** Revokes the live link `linkId` on `cardId` and deletes the grants it gave; false when there is none. */
  revokeLink(ws: string, cardId: string, linkId: string): Promise<boolean>;
  /**
   * Redeems the live link with this token hash. With a `redeemer` (the actor's user), records its
   * viewer grant once per link and user. Null for an unknown, revoked or expired link, and for a
   * board or tariff board when the actor is not staff (specs/19 WS-01 behaviour 5).
   */
  redeem(tokenHash: string, redeemer: string | null): Promise<Redemption | null>;
  /**
   * Revokes every grant to or by `userId` and every link the user made (specs/19 WS-04
   * behaviour 4); returns how many grants and links it ended. Idempotent.
   */
  revokeAllOf(userId: string): Promise<number>;
  /**
   * Deletes every direct grant to `userId` (not those from a redeemed link, which any signed-in
   * user may hold), for someone who no longer holds a staff role (OQ-88); returns how many. Idempotent.
   */
  revokeGrantsTo(userId: string): Promise<number>;
}
