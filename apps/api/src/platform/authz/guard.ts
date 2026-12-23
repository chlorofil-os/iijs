// AP-18 authz, the guard (specs/16 "## AP-18", behaviours 1, 3, 4, 5): deny by default in
// front of every route. RBAC lives here; which rows a caller sees is RLS and the owning unit.
//
// The principal comes from IAM-04 `authenticateRequest`, a higher unit: AP-00 hands it in as
// the `PrincipalResolver` port (doc 14 §6 pattern). The guard resolves it once per request and
// keeps it for the handler (`principalOf`, `actorOf`, `ownPartnerId`).
// (confirm: the port; the LLD gives `requireAccess(rule)` with no way to reach the session)
import type { FastifyRequest } from "fastify";
import type { Actor } from "../db/index.js";
import { problem } from "../http/index.js";
import type { AccessRule as HttpAccessRule, RouteHook } from "../http/index.js";
import type { AccessRule } from "./matrix.js";
import { isRoleName, isStaff, toActor } from "./principal.js";
import type { Principal } from "./principal.js";

/** IAM-04 `authenticateRequest`: the principal of the request, or null without a valid session. */
export type PrincipalResolver = (request: FastifyRequest) => Promise<Principal | null>;

interface Resolved {
  principal: Principal | null;
  rule: AccessRule;
}

const resolved = new WeakMap<FastifyRequest, Resolved>();

/** Checks a rule handed to AP-05 `route()` against the role names of this unit. */
function checkedRule(rule: HttpAccessRule): AccessRule {
  if (rule.public === true) return { public: true };
  const unknown = rule.roles.filter((role) => !isRoleName(role));
  if (unknown.length > 0) throw new TypeError(`authz: unknown role(s) ${unknown.join(", ")}`);
  return rule as AccessRule;
}

function hasRole(principal: Principal, rule: Exclude<AccessRule, { public: true }>): boolean {
  return principal.roles.some((role) => rule.roles.includes(role));
}

/**
 * The caller as the route admitted it: on a route for staff and partners, a staff role the route does not name (a tariff
 * administrator who is also a partner) gives no more than the partner role does.
 */
function asAdmitted(principal: Principal, rule: Exclude<AccessRule, { public: true }>): Principal {
  if (rule.own !== "partner" || principal.roles.some((role) => role !== "partner" && rule.roles.includes(role))) return principal;
  return { ...principal, roles: ["partner"] };
}

/**
 * Builds `requireAccess(rule)`, the AP-05 `RouteGuards.access` (AP-00 wires it). Called once
 * per route at registration: an unknown role fails the start-up.
 */
export function createAccessGuard(resolve: PrincipalResolver): (rule: HttpAccessRule) => RouteHook {
  return function requireAccess(input: HttpAccessRule): RouteHook {
    const rule = checkedRule(input);
    return async (request) => {
      let principal = await resolve(request);
      resolved.set(request, { principal, rule });
      if (rule.public === true) return;

      if (principal === null) throw problem("session_expired", { status: 401 });
      // Behaviour 4: a session that still owes its second factor reaches only the
      // second-factor endpoints.
      if (principal.authLevel === 1 && principal.multiFactorRequired === true && rule.secondFactor !== true) {
        throw problem("second_factor_required", { status: 403 });
      }
      if (!hasRole(principal, rule)) throw problem("forbidden");
      principal = asAdmitted(principal, rule);
      resolved.set(request, { principal, rule });

      // A caller let in only by its partner role acts for its own partner (behaviour 5): it
      // needs a partner id from the session, and a blocked partner is refused.
      // (confirm: a blocked partner is refused everywhere here; IAM-04 behaviour 5 may allow
      // read-only statements by setting, which it decides before this guard)
      const actor = toActor(principal, rule.own);
      if (actor.kind === "partner" || (principal.roles.includes("partner") && !isStaff(principal) && rule.own === "partner")) {
        if (principal.partnerId === undefined) throw problem("forbidden");
        if (principal.loginBlocked === true) throw problem("forbidden", { detail: "Partner login is blocked" });
      }
    };
  };
}

function resolvedOf(request: FastifyRequest): Resolved {
  const entry = resolved.get(request);
  // A handler asking before the guard ran is a wiring error of AP-00 or AP-05.
  if (entry === undefined) throw new Error("authz: the access guard did not run for this request");
  return entry;
}

/** The principal of a guarded request; 401 when there is none (a public route without a session). */
export function principalOf(request: FastifyRequest): Principal {
  const { principal } = resolvedOf(request);
  if (principal === null) throw problem("session_expired", { status: 401 });
  return principal;
}

/** The principal when there is one: for public routes that behave differently with a session. */
export function optionalPrincipalOf(request: FastifyRequest): Principal | null {
  return resolvedOf(request).principal;
}

/** The AP-02 actor of the request, decided by the route's `own` (behaviour 3). */
export function actorOf(request: FastifyRequest): Actor {
  const { principal, rule } = resolvedOf(request);
  return toActor(principal, rule.public === true ? undefined : rule.own);
}

/**
 * The partner the request is limited to (behaviour 5): the session's partner id when the
 * caller acts as partner, undefined for staff (all partners). A `partner_id` in the body or
 * query is never used in its place (S6): the handler takes this value when it is set.
 */
export function ownPartnerId(request: FastifyRequest): string | undefined {
  const actor = actorOf(request);
  return actor.kind === "partner" ? actor.partnerId : undefined;
}
