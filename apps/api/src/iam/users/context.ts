// IAM-01 users, the request context of a route (AP-07 "actor, role, ip, request id from request
// context"). AP-05 does not bind the audit context, so a route of an IAM unit runs its work
// inside `inRequest`, which binds the request id, the client address and the role the
// principal acts as. Shared by the IAM units that depend on IAM-01.
import { withAuditContext } from "../../platform/audit/index.js";
import type { AuditRoleName } from "../../platform/audit/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import type { RequestContext } from "../../platform/http/index.js";

/**
 * The role recorded on audit rows: the most privileged role held.
 * (confirm: the specs do not say which role a multi-role user "acts as" for the audit row)
 */
const ROLE_ORDER: readonly RoleName[] = ["super_admin", "finance", "operations", "tariff_admin", "partner", "agent", "customer"];

export function actingRole(principal: Principal | null): AuditRoleName | undefined {
  if (principal === null) return undefined;
  return ROLE_ORDER.find((role) => principal.roles.includes(role));
}

/** Runs `fn` with the audit context of the request. */
export function inRequest<T>(ctx: Pick<RequestContext<unknown, unknown>, "requestId" | "request">, principal: Principal | null, fn: () => Promise<T>): Promise<T> {
  const roleName = actingRole(principal);
  return withAuditContext(
    { requestId: ctx.requestId, ipAddress: ctx.request.ip, ...(roleName === undefined ? {} : { roleName }) },
    fn,
  );
}
