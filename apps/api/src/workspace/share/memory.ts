// WS-04 share: an in-memory ShareRepository, the double the handler tests run against (no
// database). It keeps the semantics of the PostgreSQL repository (migration 0049): one direct
// grant per card and user, one grant per link and user, a link's grants live only while the link
// does, links are revoked rather than deleted. It knows no workspace kinds, so the board rule of
// workspace.redeem_link is the database's alone.
import { randomUUID } from "node:crypto";
import type { Actor } from "../../platform/db/index.js";
import type { Grant, GrantInput, LinkInput, LinkToken, Redemption, ShareRepository } from "./types.js";

const copy = <T>(value: T): T => structuredClone(value);

export function createInMemoryShareRepository(now: () => Date = () => new Date()): ShareRepository {
  const grants = new Map<string, Grant>();
  const links = new Map<string, LinkToken>();

  const linkLive = (link: LinkToken | undefined): link is LinkToken =>
    link !== undefined && link.revokedAt === null && (link.expiresAt === null || Date.parse(link.expiresAt) > now().getTime());
  const grantLive = (grant: Grant): boolean => grant.linkId === null || linkLive(links.get(grant.linkId));
  // Oldest first, then by id (the order of the PostgreSQL queries).
  const byAge = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const sortedGrants = (list: Grant[]) =>
    list.sort((a, b) => byAge({ createdAt: a.createdAt, id: a.grantId }, { createdAt: b.createdAt, id: b.grantId })).map(copy);

  const dropGrantsOfLink = (linkId: string) => {
    for (const [id, grant] of grants) if (grant.linkId === linkId) grants.delete(id);
  };

  const repository: ShareRepository = {
    as(_actor: Actor) {
      return repository;
    },

    async grantsHeld(userId, ws) {
      return sortedGrants(
        [...grants.values()].filter((grant) => grant.granteeUserId === userId && (ws === null || grant.workspaceId === ws) && grantLive(grant)),
      );
    },

    async directGrantsOn(ws, cardIds) {
      return sortedGrants(
        [...grants.values()].filter((grant) => grant.workspaceId === ws && grant.linkId === null && cardIds.includes(grant.cardId)),
      );
    },

    async putGrant(input: GrantInput) {
      const existing = [...grants.values()].find(
        (grant) =>
          grant.linkId === null && grant.workspaceId === input.workspaceId && grant.cardId === input.cardId && grant.granteeUserId === input.granteeUserId,
      );
      if (existing !== undefined) {
        // The owner who sets the role becomes its granter (as repository.ts) (confirm).
        existing.role = input.role;
        existing.createdBy = input.createdBy;
        return copy(existing);
      }
      const grant: Grant = { grantId: randomUUID(), ...input, linkId: null, createdAt: now().toISOString() };
      grants.set(grant.grantId, grant);
      return copy(grant);
    },

    async deleteGrant(ws, cardId, grantId) {
      const grant = grants.get(grantId);
      if (grant === undefined || grant.workspaceId !== ws || grant.cardId !== cardId || grant.linkId !== null) return false;
      grants.delete(grantId);
      return true;
    },

    async liveLinksOn(ws, cardId) {
      return [...links.values()]
        .filter((link) => link.workspaceId === ws && link.cardId === cardId && linkLive(link))
        .sort((a, b) => byAge({ createdAt: a.createdAt, id: a.linkId }, { createdAt: b.createdAt, id: b.linkId }))
        .map(copy);
    },

    async insertLink(input: LinkInput) {
      if ([...links.values()].some((link) => link.tokenHash === input.tokenHash)) throw new Error("uq_links_token_hash");
      const link: LinkToken = { linkId: randomUUID(), ...input, revokedAt: null, createdAt: now().toISOString() };
      links.set(link.linkId, link);
      return copy(link);
    },

    async revokeLink(ws, cardId, linkId) {
      const link = links.get(linkId);
      if (link === undefined || link.workspaceId !== ws || link.cardId !== cardId || !linkLive(link)) return false;
      link.revokedAt = now().toISOString();
      dropGrantsOfLink(linkId);
      return true;
    },

    async redeem(tokenHash, redeemer): Promise<Redemption | null> {
      const link = [...links.values()].find((candidate) => candidate.tokenHash === tokenHash);
      if (!linkLive(link)) return null;
      const where = { workspaceId: link.workspaceId, cardId: link.cardId, role: link.role };
      if (redeemer === null) return { ...where, grant: null };
      let grant = [...grants.values()].find((candidate) => candidate.linkId === link.linkId && candidate.granteeUserId === redeemer);
      if (grant === undefined) {
        grant = {
          grantId: randomUUID(),
          workspaceId: link.workspaceId,
          cardId: link.cardId,
          granteeUserId: redeemer,
          role: link.role,
          createdBy: link.createdBy,
          linkId: link.linkId,
          createdAt: now().toISOString(),
        };
        grants.set(grant.grantId, grant);
      }
      return { ...where, grant: copy(grant) };
    },

    async revokeAllOf(userId) {
      let ended = 0;
      for (const link of links.values()) {
        if (link.createdBy === userId && link.revokedAt === null) {
          link.revokedAt = now().toISOString();
          dropGrantsOfLink(link.linkId);
          ended++;
        }
      }
      for (const [id, grant] of grants) {
        if (grant.granteeUserId === userId || grant.createdBy === userId) {
          grants.delete(id);
          ended++;
        }
      }
      return ended;
    },

    async revokeGrantsTo(userId) {
      let ended = 0;
      for (const [id, grant] of grants) {
        if (grant.granteeUserId === userId && grant.linkId === null) {
          grants.delete(id);
          ended++;
        }
      }
      return ended;
    },
  };
  return repository;
}
