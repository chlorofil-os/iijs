// AP-07 audit, the request context (specs/16 "## AP-07": "actor, role, ip, request id from request
// context"). The HTTP base (AP-05) and the session guard (IAM-04/AP-18) bind it for the duration
// of one request with `withAuditContext`; `audit()` reads it. Jobs run without one.
//
// The acting user is not taken from here: the audit row records `platform.actor_user_id()`, the
// user of the transaction's actor (AP-02), so a row can never claim a user other than the one
// the row level security policy `policy_audit_log_insert` accepts.
// (confirm: AsyncLocalStorage as the carrier; AP-05 is not built yet and must call withAuditContext)
import { AsyncLocalStorage } from "node:async_hooks";

/** The role names `platform.audit_log.actor_role_name` accepts (migration 0009). */
export type AuditRoleName =
  | "customer"
  | "agent"
  | "partner"
  | "operations"
  | "finance"
  | "tariff_admin"
  | "super_admin"
  | "system";

export interface AuditContext {
  /** Request id of AP-05, for correlation with the logs. */
  requestId?: string;
  /** Client IP address (inet text). */
  ipAddress?: string;
  /** The role the principal acts as in this request. */
  roleName?: AuditRoleName;
}

const store = new AsyncLocalStorage<AuditContext>();

/** Runs `fn` with `context` as the audit context of everything it awaits. */
export function withAuditContext<T>(context: AuditContext, fn: () => Promise<T>): Promise<T> {
  return store.run(Object.freeze({ ...context }), fn);
}

/** Adds to the current context (the session guard sets the role after AP-05 set the request id). */
export function setAuditRole(roleName: AuditRoleName): void {
  const current = store.getStore();
  // The stored object is frozen; enterWith replaces it for the rest of this async path.
  store.enterWith(Object.freeze({ ...(current ?? {}), roleName }));
}

export function currentAuditContext(): AuditContext {
  return store.getStore() ?? {};
}
