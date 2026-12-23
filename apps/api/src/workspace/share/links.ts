// WS-04 share: link tokens (specs/19 "## WS-04" behaviours 1 and 2). A token is at least 128 bits
// from the CSPRNG (AP-06 randomToken) and is stored only as its SHA-256 (AP-06 sha256, doc 05 §0);
// a link gives the viewer role only (doc 13 §2). An unknown, expired or revoked token is one
// uniform "not found" (null here, the same 404 at the route).
import { randomToken, sha256 } from "../../platform/crypto/index.js";
import type { Caller } from "../http.js";
import type { AnonymousView, Grant, ShareRepository } from "./types.js";

/** Bytes of a link token: 256 bits (AP-06 default; the rule is at least 128). */
export const LINK_TOKEN_BYTES = 32;

/** The text form of a token AP-06 issues (base64url, no padding); anything else is never a token. */
const TOKEN_FORM = /^[A-Za-z0-9_-]{22,1400}$/;

/** A new link token and the hash that alone is stored. */
export function newLinkToken(): { token: string; tokenHash: string } {
  const token = randomToken(LINK_TOKEN_BYTES);
  return { token, tokenHash: sha256(token) };
}

/** The stored form of a presented token, or null when it cannot be one of ours. */
export function linkTokenHash(token: string): string | null {
  return TOKEN_FORM.test(token) ? sha256(token) : null;
}

/**
 * Redeems a link token for `principal` (specs/19 WS-04 LLD `redeemLink`). A signed-in caller gets
 * the viewer grant of the link (once per link and user); without one, the link only tells where
 * it points. Null when the token is unknown, expired or revoked (one uniform answer).
 * (confirm: null instead of an error for the uniform not-found)
 */
export async function redeemLink(
  shares: ShareRepository,
  token: string,
  principal: Caller | null,
): Promise<Grant | AnonymousView | null> {
  const tokenHash = linkTokenHash(token);
  if (tokenHash === null) return null;
  const repository = principal === null ? shares : shares.as(principal.actor);
  const redeemed = await repository.redeem(tokenHash, principal?.userId ?? null);
  if (redeemed === null) return null;
  if (redeemed.grant !== null) return redeemed.grant;
  return { kind: "anonymous", workspaceId: redeemed.workspaceId, cardId: redeemed.cardId, role: redeemed.role };
}
