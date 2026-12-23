// IAM-02 method-policies, the routes (specs/16 "## IAM-02"; doc 06 §8 `GET/PATCH /auth-policies`):
// super_admin, step-up `user_admin`, audited as `method_policy_changed`.
import { z } from "zod";
import { withAuditContext } from "../../platform/audit/index.js";
import { accessFor, actorOf, stepUpFor } from "../../platform/authz/index.js";
import type { Database } from "../../platform/db/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { PRIMARY_METHODS, PolicyNotFoundError, PolicyValidationError, SECOND_FACTORS } from "./policies.js";
import type { MethodPolicies, PolicyRow, RolePolicy } from "./policies.js";

/** The wire form of a row (doc 05 column names; durations in seconds). */
export function policyRowJson(row: PolicyRow): Record<string, unknown> {
  return {
    id: row.subjectName,
    policy_scope: row.policyScope,
    subject_name: row.subjectName,
    primary_authentication_methods: row.primaryMethods,
    recommended_authentication_methods: row.recommendedMethods,
    is_multi_factor_required: row.mfaRequired,
    second_factor_methods: row.secondFactorMethods,
    session_max_age_seconds: row.sessionMaxAge,
    session_idle_max_age_seconds: row.sessionIdleMaxAge,
    step_up_window_seconds: row.stepUpWindow,
    updated_at: row.updatedAt,
  };
}

/** The effective policy as `/me` shows it (WEB-06 orders the sign-in and factor UI by it). */
export function rolePolicyJson(policy: RolePolicy): Record<string, unknown> {
  return {
    primary_authentication_methods: policy.primaryMethods,
    recommended_authentication_methods: policy.recommendedMethods,
    is_multi_factor_required: policy.mfaRequired,
    second_factor_methods: policy.secondFactorMethods,
    session_max_age_seconds: policy.sessionMaxAge,
    session_idle_max_age_seconds: policy.sessionIdleMaxAge,
  };
}

// (confirm: durations in whole seconds on the wire; the specs give intervals without a format.
// Bounds: up to 400 days, the longest seeded value is 90 days)
const duration = z.number().int().min(60).max(400 * 24 * 3600);

const patchBody = z.object({
  primary_authentication_methods: z.array(z.enum(PRIMARY_METHODS)).max(PRIMARY_METHODS.length).optional(),
  recommended_authentication_methods: z.array(z.enum(PRIMARY_METHODS)).max(PRIMARY_METHODS.length).optional(),
  is_multi_factor_required: z.boolean().optional(),
  second_factor_methods: z.array(z.enum(SECOND_FACTORS)).max(SECOND_FACTORS.length).optional(),
  session_max_age_seconds: duration.optional(),
  session_idle_max_age_seconds: duration.optional(),
  step_up_window_seconds: duration.optional(),
});

const FIELD_OF: Record<string, string> = {
  primaryMethods: "primary_authentication_methods",
  recommendedMethods: "recommended_authentication_methods",
  sessionMaxAge: "session_max_age_seconds",
  sessionIdleMaxAge: "session_idle_max_age_seconds",
  step_up_window: "step_up_window_seconds",
  session_idle_max_age: "session_idle_max_age_seconds",
};

export function methodPolicyRoutes(deps: { db: Database; policies: MethodPolicies }): Route[] {
  const { db, policies } = deps;
  return [
    route({
      method: "GET",
      path: "/auth-policies",
      access: accessFor("GET", "/auth-policies"),
      handler: async () => ({ data: (await policies.listPolicies()).map(policyRowJson) }),
    }),

    // `{id}` is the subject name (`operations`, `user_admin`): role and action names are disjoint.
    // (confirm: the id of a row whose key is (policy_scope, subject_name))
    route({
      method: "PATCH",
      path: "/auth-policies/:id",
      access: accessFor("PATCH", "/auth-policies/:id"),
      stepUp: stepUpFor("PATCH", "/auth-policies/:id"),
      body: patchBody,
      handler: async (ctx) => {
        const subject = ctx.params.id ?? "";
        const { body } = ctx;
        try {
          const row = await withAuditContext({ requestId: ctx.requestId, ipAddress: ctx.request.ip, roleName: "super_admin" }, () =>
            db.withTransaction(actorOf(ctx.request), (trx) =>
              policies.updatePolicy(trx, subject, {
                ...(body.primary_authentication_methods === undefined ? {} : { primaryMethods: body.primary_authentication_methods }),
                ...(body.recommended_authentication_methods === undefined ? {} : { recommendedMethods: body.recommended_authentication_methods }),
                ...(body.is_multi_factor_required === undefined ? {} : { mfaRequired: body.is_multi_factor_required }),
                ...(body.second_factor_methods === undefined ? {} : { secondFactorMethods: body.second_factor_methods }),
                ...(body.session_max_age_seconds === undefined ? {} : { sessionMaxAge: body.session_max_age_seconds }),
                ...(body.session_idle_max_age_seconds === undefined ? {} : { sessionIdleMaxAge: body.session_idle_max_age_seconds }),
                ...(body.step_up_window_seconds === undefined ? {} : { stepUpWindow: body.step_up_window_seconds }),
              }),
            ),
          );
          policies.clearCache();
          return policyRowJson(row);
        } catch (error) {
          if (error instanceof PolicyNotFoundError) throw problem("not_found");
          if (error instanceof PolicyValidationError) {
            const errors: Record<string, string[]> = {};
            for (const [field, messages] of Object.entries(error.errors)) errors[FIELD_OF[field] ?? field] = messages;
            throw problem("validation_failed", { errors });
          }
          throw error;
        }
      },
    }),
  ];
}
