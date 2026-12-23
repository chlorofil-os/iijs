// AP-18 authz: public interface (specs/16 "## AP-18"). Deny-by-default authorisation for every
// route: `Principal`, `AccessRule`, `requireAccess(rule)` (built by `createAccessGuard`),
// `toActor(principal)`, `matrix`. Other units import from here only.
export { actorOf, createAccessGuard, optionalPrincipalOf, ownPartnerId, principalOf } from "./guard.js";
export type { PrincipalResolver } from "./guard.js";
export { accessFor, matrix, routeKey, stepUpActions, stepUpFor } from "./matrix.js";
export type { AccessRule, StepUpActionName } from "./matrix.js";
export { ROLE_NAMES, STAFF_ROLES, isRoleName, isStaff, toActor } from "./principal.js";
export type { Principal, RoleName } from "./principal.js";
export { MODULES, canStart } from "./entitlements.js";
export type { AccessSnapshot, BusinessSession, ModuleName } from "./entitlements.js";
export { moduleEnabled, moduleRoutes, requireModule } from "./modules.js";
