// IAM-02 method-policies, the service (specs/16 "## IAM-02"; doc 05 §2 "Policy resolution";
// OQ-39; S14). Methods, MFA, session lifetimes and step-up windows are audited data in
// `iam.method_policies` (11 rows seeded by migration 0002): one row per role, one per action.
//
// Reads are cached per process for a short time: every authenticated request needs the idle
// age of the caller's roles. A write through `updatePolicy` drops the cache of this process;
// other nodes see it after the TTL. (confirm: 30 s, as AP-11 settings)
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { RoleName, StepUpActionName } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";

export type PrimaryMethod = "otp_sms" | "otp_whatsapp" | "magic_link" | "passkey" | "oauth";
export type SecondFactor = "passkey" | "totp";
/** Whole seconds. */
export type Duration = number;

export const PRIMARY_METHODS: readonly PrimaryMethod[] = ["otp_sms", "otp_whatsapp", "magic_link", "passkey", "oauth"];
export const SECOND_FACTORS: readonly SecondFactor[] = ["passkey", "totp"];

export interface RolePolicy {
  primaryMethods: PrimaryMethod[];
  recommendedMethods: PrimaryMethod[];
  mfaRequired: boolean;
  secondFactorMethods: SecondFactor[];
  sessionMaxAge: Duration;
  sessionIdleMaxAge: Duration;
}

export interface ActionPolicy {
  stepUpWindow: Duration;
  secondFactorMethods: SecondFactor[];
}

/** One stored row, as `GET /auth-policies` lists it. */
export interface PolicyRow {
  policyScope: "role" | "action";
  subjectName: string;
  primaryMethods: PrimaryMethod[];
  recommendedMethods: PrimaryMethod[];
  mfaRequired: boolean;
  secondFactorMethods: SecondFactor[];
  sessionMaxAge: Duration | null;
  sessionIdleMaxAge: Duration | null;
  stepUpWindow: Duration | null;
  updatedAt: string;
}

export interface PolicyPatch {
  primaryMethods?: PrimaryMethod[];
  recommendedMethods?: PrimaryMethod[];
  mfaRequired?: boolean;
  secondFactorMethods?: SecondFactor[];
  sessionMaxAge?: Duration;
  sessionIdleMaxAge?: Duration;
  stepUpWindow?: Duration;
}

/** A patch that breaks a rule of behaviour 4, by field (problem `validation_failed`). */
export class PolicyValidationError extends Error {
  readonly errors: Record<string, string[]>;
  constructor(errors: Record<string, string[]>) {
    super(`invalid method policy: ${Object.keys(errors).join(", ")}`);
    this.name = "PolicyValidationError";
    this.errors = errors;
  }
}

export class PolicyNotFoundError extends Error {
  constructor() {
    super("method policy not found");
    this.name = "PolicyNotFoundError";
  }
}

export interface MethodPolicies {
  /** Strictest over the roles (behaviour 2). A user with no role gets the `customer` row. */
  /**
   * `trx`: the caller's open transaction, when there is one. The table is readable by every actor
   * kind, so the rows are read there; opening a `system` transaction inside another actor's would
   * be a nested call that changes the actor, which AP-02 refuses.
   */
  effectivePolicy(roles: readonly RoleName[], trx?: Pick<Db, "selectFrom">): Promise<RolePolicy>;
  actionPolicy(action: StepUpActionName, trx?: Pick<Db, "selectFrom">): Promise<ActionPolicy>;
  listPolicies(): Promise<PolicyRow[]>;
  /** Writes one row in the caller's transaction, checks behaviour 4, audits `method_policy_changed`. */
  updatePolicy(trx: Db, subjectName: string, patch: PolicyPatch): Promise<PolicyRow>;
  clearCache(): void;
}

const CACHE_TTL_MS = 30_000;
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

function seconds(column: string) {
  return sql<number | null>`extract(epoch from ${sql.ref(column)})::integer`;
}

function narrow<T extends string>(values: readonly string[] | null, allowed: readonly T[]): T[] {
  return (values ?? []).filter((value): value is T => (allowed as readonly string[]).includes(value));
}

async function readRows(trx: Pick<Db, "selectFrom">): Promise<PolicyRow[]> {
  const rows = await trx
    .selectFrom("iam.method_policies")
    .select([
      "policy_scope",
      "subject_name",
      "primary_authentication_methods",
      "recommended_authentication_methods",
      "is_multi_factor_required",
      "second_factor_methods",
      seconds("session_max_age").as("session_max_age"),
      seconds("session_idle_max_age").as("session_idle_max_age"),
      seconds("step_up_window").as("step_up_window"),
      sql<string>`to_char(updated_at at time zone 'UTC', ${ISO_UTC})`.as("updated_at"),
    ])
    .orderBy("policy_scope", "desc")
    .orderBy("subject_name")
    .execute();
  return rows.map((row) => ({
    policyScope: row.policy_scope === "action" ? "action" : "role",
    subjectName: row.subject_name,
    primaryMethods: narrow(row.primary_authentication_methods, PRIMARY_METHODS),
    recommendedMethods: narrow(row.recommended_authentication_methods, PRIMARY_METHODS),
    mfaRequired: row.is_multi_factor_required,
    secondFactorMethods: narrow(row.second_factor_methods, SECOND_FACTORS),
    sessionMaxAge: row.session_max_age,
    sessionIdleMaxAge: row.session_idle_max_age,
    stepUpWindow: row.step_up_window,
    updatedAt: row.updated_at,
  }));
}

/** Behaviour 2: minimum of the ages, MFA if any requires it, intersection of the primary methods, union of the second factors. */
export function strictest(rows: readonly PolicyRow[]): RolePolicy {
  const first = rows[0];
  if (first === undefined) throw new PolicyNotFoundError();
  let primary = [...first.primaryMethods];
  const recommended: PrimaryMethod[] = [];
  const secondFactors = new Set<SecondFactor>();
  let mfaRequired = false;
  let maxAge = Number.POSITIVE_INFINITY;
  let idleAge = Number.POSITIVE_INFINITY;
  // MFA rows first, so their recommendations lead the merged order.
  const ordered = [...rows].sort((a, b) => Number(b.mfaRequired) - Number(a.mfaRequired));
  for (const row of ordered) {
    primary = primary.filter((method) => row.primaryMethods.includes(method));
    for (const method of row.recommendedMethods) if (!recommended.includes(method)) recommended.push(method);
    if (row.mfaRequired) {
      mfaRequired = true;
      for (const factor of row.secondFactorMethods) secondFactors.add(factor);
    }
    if (row.sessionMaxAge !== null) maxAge = Math.min(maxAge, row.sessionMaxAge);
    if (row.sessionIdleMaxAge !== null) idleAge = Math.min(idleAge, row.sessionIdleMaxAge);
  }
  if (!Number.isFinite(maxAge) || !Number.isFinite(idleAge)) throw new PolicyNotFoundError();
  return {
    primaryMethods: primary,
    // Recommendations only order the sign-in UI (behaviour 5); one that is not allowed is dropped.
    // (confirm: merge order of the recommendations of several roles)
    recommendedMethods: recommended.filter((method) => primary.includes(method)),
    mfaRequired,
    secondFactorMethods: SECOND_FACTORS.filter((factor) => secondFactors.has(factor)),
    sessionMaxAge: maxAge,
    sessionIdleMaxAge: Math.min(idleAge, maxAge),
  };
}

function checkPatched(row: PolicyRow): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string): void => {
    (errors[field] ??= []).push(message);
  };
  if (row.mfaRequired && row.secondFactorMethods.length === 0) add("second_factor_methods", "Required when a second factor is required");
  if (row.policyScope === "role") {
    if (row.primaryMethods.length === 0) add("primary_authentication_methods", "At least one method");
    if (row.recommendedMethods.length === 0) add("recommended_authentication_methods", "At least one method");
    if (row.sessionMaxAge !== null && row.sessionIdleMaxAge !== null && row.sessionIdleMaxAge > row.sessionMaxAge) {
      add("session_idle_max_age", "Must not exceed session_max_age");
    }
  } else {
    if (!row.mfaRequired) add("is_multi_factor_required", "Always true for an action");
  }
  return errors;
}

export function createMethodPolicies(db: Database): MethodPolicies {
  let cache: { rows: PolicyRow[]; expiresAt: number } | undefined;

  async function rows(trx?: Pick<Db, "selectFrom">): Promise<PolicyRow[]> {
    const now = Date.now();
    if (cache !== undefined && cache.expiresAt > now) return cache.rows;
    // The table is readable by any actor kind (policy_method_policies_read): the caller's
    // transaction when given, otherwise a system one.
    const fresh = trx !== undefined ? await readRows(trx) : await db.withTransaction({ kind: "system" }, (own) => readRows(own));
    cache = { rows: fresh, expiresAt: now + CACHE_TTL_MS };
    return fresh;
  }

  return {
    async effectivePolicy(roles, trx) {
      const all = await rows(trx);
      const wanted: readonly string[] = roles.length === 0 ? ["customer"] : roles;
      return strictest(all.filter((row) => row.policyScope === "role" && wanted.includes(row.subjectName)));
    },

    async actionPolicy(action, trx) {
      const row = (await rows(trx)).find((item) => item.policyScope === "action" && item.subjectName === action);
      if (row === undefined || row.stepUpWindow === null) throw new PolicyNotFoundError();
      return { stepUpWindow: row.stepUpWindow, secondFactorMethods: row.secondFactorMethods };
    },

    listPolicies: () => rows(),

    async updatePolicy(trx, subjectName, patch) {
      const before = (await readRows(trx)).find((row) => row.subjectName === subjectName);
      if (before === undefined) throw new PolicyNotFoundError();
      const errors: Record<string, string[]> = {};
      if (before.policyScope === "action") {
        for (const field of ["primaryMethods", "recommendedMethods", "sessionMaxAge", "sessionIdleMaxAge"] as const) {
          if (patch[field] !== undefined) errors[field] = ["Not used by an action policy"];
        }
      } else if (patch.stepUpWindow !== undefined) {
        errors.step_up_window = ["Not used by a role policy"];
      }
      const after: PolicyRow = {
        ...before,
        ...(patch.primaryMethods === undefined ? {} : { primaryMethods: [...new Set(patch.primaryMethods)] }),
        ...(patch.recommendedMethods === undefined ? {} : { recommendedMethods: [...new Set(patch.recommendedMethods)] }),
        ...(patch.mfaRequired === undefined ? {} : { mfaRequired: patch.mfaRequired }),
        ...(patch.secondFactorMethods === undefined ? {} : { secondFactorMethods: [...new Set(patch.secondFactorMethods)] }),
        ...(patch.sessionMaxAge === undefined ? {} : { sessionMaxAge: patch.sessionMaxAge }),
        ...(patch.sessionIdleMaxAge === undefined ? {} : { sessionIdleMaxAge: patch.sessionIdleMaxAge }),
        ...(patch.stepUpWindow === undefined ? {} : { stepUpWindow: patch.stepUpWindow }),
      };
      Object.assign(errors, checkPatched(after));
      if (Object.keys(errors).length > 0) throw new PolicyValidationError(errors);

      const interval = (value: number | null) => (value === null ? null : sql<string>`make_interval(secs => ${value})`);
      await trx
        .updateTable("iam.method_policies")
        .set({
          primary_authentication_methods: after.primaryMethods,
          recommended_authentication_methods: after.recommendedMethods,
          is_multi_factor_required: after.mfaRequired,
          second_factor_methods: after.secondFactorMethods,
          session_max_age: interval(after.sessionMaxAge),
          session_idle_max_age: interval(after.sessionIdleMaxAge),
          step_up_window: interval(after.stepUpWindow),
        })
        .where("policy_scope", "=", before.policyScope)
        .where("subject_name", "=", subjectName)
        .execute();

      const changes: Record<string, { before: unknown; after: unknown }> = {};
      const columns: [keyof PolicyRow, string][] = [
        ["primaryMethods", "primary_authentication_methods"],
        ["recommendedMethods", "recommended_authentication_methods"],
        ["mfaRequired", "is_multi_factor_required"],
        ["secondFactorMethods", "second_factor_methods"],
        ["sessionMaxAge", "session_max_age"],
        ["sessionIdleMaxAge", "session_idle_max_age"],
        ["stepUpWindow", "step_up_window"],
      ];
      for (const [key, column] of columns) {
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes[column] = { before: before[key], after: after[key] };
      }
      if (Object.keys(changes).length > 0) {
        await audit(trx, {
          action: "method_policy_changed",
          entityType: "method_policy",
          entityId: `${before.policyScope}:${subjectName}`,
          fieldChanges: changes,
        });
      }
      cache = undefined;
      const updated = (await readRows(trx)).find((row) => row.subjectName === subjectName);
      if (updated === undefined) throw new PolicyNotFoundError();
      return updated;
    },

    clearCache() {
      cache = undefined;
    },
  };
}
