// AP-18 authz, the principal (specs/16 "## AP-18"): who is calling, as IAM-04 builds it from the
// session, and the AP-02 actor a transaction runs as (behaviour 3).
import type { Actor } from "../db/index.js";

export const ROLE_NAMES = ["customer", "agent", "partner", "operations", "finance", "tariff_admin", "super_admin"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

/** The roles that act as `staff` (doc 05 §2 roles; behaviour 3). */
export const STAFF_ROLES: readonly RoleName[] = ["operations", "finance", "tariff_admin", "super_admin"];

export interface Principal {
  userId: string;
  roles: RoleName[];
  sessionId: string;
  /** `iam.sessions.authentication_level`. */
  authLevel: 1 | 2;
  /** Set by IAM-04 through the `PrincipalEnricher` port when the user is a partner's login. */
  partnerId?: string;
  loginBlocked?: boolean;
  /** `iam.sessions.step_up_at`, ISO instant. */
  stepUpAt?: string;
  stepUpMethod?: string;
  /**
   * The effective method policy of the user (IAM-02) requires a second factor. Behaviour 4
   * needs it: `authLevel 1` alone does not say whether the role requires MFA, since a
   * customer signed in by OTP is also at level 1.
   * (confirm: not in the LLD's `Principal`; IAM-04 fills it from IAM-02)
   */
  multiFactorRequired?: boolean;
}

export function isRoleName(value: unknown): value is RoleName {
  return typeof value === "string" && (ROLE_NAMES as readonly string[]).includes(value);
}

export function isStaff(principal: Principal): boolean {
  return principal.roles.some((role) => STAFF_ROLES.includes(role));
}

/**
 * The actor of a principal (behaviour 3): any staff role → `staff`; a partner role with a
 * partner id → `partner`; agent or customer → `agent`; no principal or none of these →
 * `authentication`.
 *
 * `scope` is the `own` of the route: a user who is both agent and partner acts as `agent` on
 * a route scoped to the user (quotes) and as `partner` on one scoped to the partner.
 * Without a scope the partner role wins.
 */
export function toActor(principal: Principal | null, scope?: "partner" | "user"): Actor {
  if (principal === null) return { kind: "authentication" };
  const { userId, partnerId, roles } = principal;
  if (isStaff(principal)) return { kind: "staff", userId };
  const asPartner = roles.includes("partner") && partnerId !== undefined;
  const asAgent = roles.includes("agent") || roles.includes("customer");
  if (asPartner && !(scope === "user" && asAgent)) return { kind: "partner", userId, partnerId };
  if (asAgent) return { kind: "agent", userId };
  return { kind: "authentication" };
}
