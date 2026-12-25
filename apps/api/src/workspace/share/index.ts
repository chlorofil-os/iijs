// WS-04 share: public interface (specs/19 "## WS-04"). Grants of a role on a card subtree and
// link tokens that give the viewer role (workspace.grants, workspace.links, migration 0049):
//  - the L4 handlers of the ChloroFilOS contract (createShareHandlers), mounted by AP-00;
//  - `hasAccess` and `cardsHeld` on the Share AP-00 builds (createShare): AP-00 fills WS-01's
//    WorkspaceAccess port with them, so WS-01 never imports this unit; `workspacesGranted` feeds
//    the WS-07 workspace list;
//  - `redeemLink` (links.ts) and the handlers of `UserDisabled` and `UserAnonymised`
//    (subscribeShareHandlers).
export { cardsOf, createShare, subscribeShareHandlers } from "./grants.js";
export type { Share, ShareDeps, ShareEventPorts } from "./grants.js";
export { LINK_TOKEN_BYTES, linkTokenHash, newLinkToken, redeemLink } from "./links.js";
export { createShareHandlers } from "./routes.js";
export type { ShareHandlerOptions, ShareHandlers, SharePeople, SharePerson } from "./routes.js";
export { createShareRepository } from "./repository.js";
export { createInMemoryShareRepository } from "./memory.js";
export type { AnonymousView, Grant, GrantInput, LinkInput, LinkToken, Redemption, ShareRepository } from "./types.js";
