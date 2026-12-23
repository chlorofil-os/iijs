/**
 * IAM-02 method-policies (specs/16 "## IAM-02" Tests: strictest-wins over role combinations;
 * constraints; change audited). The pure merge runs without a database; the rest runs in the dev
 * box against the migrated dev database (the 11 rows seeded by migration 0002, doc 05 §2
 * defaults). Every write happens in a transaction that is rolled back, so the shared rows stay
 * as seeded.
 */
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { DbConstraintError, createDb } from "../../platform/db/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import {
  PRIMARY_METHODS,
  PolicyNotFoundError,
  PolicyValidationError,
  createMethodPolicies,
  methodPolicyRoutes,
  strictest,
} from "./index.js";
import type { MethodPolicies, PolicyRow } from "./index.js";

const HOUR = 3600;
const DAY = 24 * HOUR;
const ALL_FIVE = [...PRIMARY_METHODS];

function roleRow(subjectName: string, overrides: Partial<PolicyRow> = {}): PolicyRow {
  return {
    policyScope: "role",
    subjectName,
    primaryMethods: [...ALL_FIVE],
    recommendedMethods: ["otp_sms"],
    mfaRequired: false,
    secondFactorMethods: [],
    sessionMaxAge: 90 * DAY,
    sessionIdleMaxAge: 30 * DAY,
    stepUpWindow: null,
    updatedAt: "2026-01-01T00:00:00.000000Z",
    ...overrides,
  };
}

describe("strictest wins (pure merge, behaviour 2)", () => {
  it("takes the minimum of the absolute and the idle ages", () => {
    const merged = strictest([
      roleRow("customer", { sessionMaxAge: 90 * DAY, sessionIdleMaxAge: 30 * DAY }),
      roleRow("partner", { sessionMaxAge: 7 * DAY, sessionIdleMaxAge: 8 * HOUR }),
    ]);
    expect(merged.sessionMaxAge).toBe(7 * DAY);
    expect(merged.sessionIdleMaxAge).toBe(8 * HOUR);
  });

  it("takes each minimum on its own, even from different roles", () => {
    const merged = strictest([
      roleRow("customer", { sessionMaxAge: 10 * DAY, sessionIdleMaxAge: 1 * HOUR }),
      roleRow("partner", { sessionMaxAge: 2 * DAY, sessionIdleMaxAge: 8 * HOUR }),
    ]);
    expect(merged.sessionMaxAge).toBe(2 * DAY);
    expect(merged.sessionIdleMaxAge).toBe(1 * HOUR);
  });

  it("requires MFA if any role requires it", () => {
    expect(strictest([roleRow("customer"), roleRow("agent")]).mfaRequired).toBe(false);
    expect(strictest([roleRow("customer"), roleRow("operations", { mfaRequired: true, secondFactorMethods: ["totp"] })]).mfaRequired).toBe(true);
  });

  it("keeps only the primary methods every role allows (intersection)", () => {
    const merged = strictest([
      roleRow("customer", { primaryMethods: ["otp_sms", "magic_link", "passkey"], recommendedMethods: ["otp_sms"] }),
      roleRow("finance", { primaryMethods: ["passkey", "oauth", "magic_link"], recommendedMethods: ["passkey"] }),
    ]);
    expect([...merged.primaryMethods].sort()).toEqual(["magic_link", "passkey"]);
  });

  it("joins the second factors of the roles that require one (union)", () => {
    const merged = strictest([
      roleRow("operations", { mfaRequired: true, secondFactorMethods: ["passkey"] }),
      roleRow("finance", { mfaRequired: true, secondFactorMethods: ["totp"] }),
    ]);
    expect([...merged.secondFactorMethods].sort()).toEqual(["passkey", "totp"]);
  });

  it("never lets a recommendation restrict the primary methods (behaviour 5)", () => {
    const merged = strictest([
      roleRow("customer", { recommendedMethods: ["otp_sms"] }),
      roleRow("operations", { recommendedMethods: ["passkey"], mfaRequired: true, secondFactorMethods: ["passkey", "totp"] }),
    ]);
    expect([...merged.primaryMethods].sort()).toEqual([...ALL_FIVE].sort());
    for (const method of merged.recommendedMethods) expect(merged.primaryMethods).toContain(method);
  });

  it("returns a single role unchanged", () => {
    const only = roleRow("partner", { sessionMaxAge: 7 * DAY, sessionIdleMaxAge: 8 * HOUR, recommendedMethods: ["passkey", "otp_sms"] });
    expect(strictest([only])).toEqual({
      primaryMethods: ALL_FIVE,
      recommendedMethods: ["passkey", "otp_sms"],
      mfaRequired: false,
      secondFactorMethods: [],
      sessionMaxAge: 7 * DAY,
      sessionIdleMaxAge: 8 * HOUR,
    });
  });

  it("refuses an empty set of rows", () => {
    expect(() => strictest([])).toThrow(PolicyNotFoundError);
  });
});

describe("routes (super_admin, step-up user_admin)", () => {
  const routes = methodPolicyRoutes({ db: {} as Database, policies: {} as MethodPolicies });
  const get = routes.find((r) => r.method === "GET" && r.path === "/auth-policies");
  const patch = routes.find((r) => r.method === "PATCH" && r.path === "/auth-policies/:id");

  it("declares GET and PATCH /auth-policies for super_admin only", () => {
    expect(get?.access).toEqual({ roles: ["super_admin"] });
    expect(patch?.access).toEqual({ roles: ["super_admin"] });
  });

  it("asks for the user_admin step-up on a change", () => {
    expect(patch?.stepUp).toBe("user_admin");
  });

  it("validates the patch body", () => {
    const body = patch?.body;
    expect(body).toBeDefined();
    expect(body?.safeParse({ session_idle_max_age_seconds: 1800 }).success).toBe(true);
    expect(body?.safeParse({ primary_authentication_methods: ["password"] }).success).toBe(false);
    expect(body?.safeParse({ second_factor_methods: ["sms"] }).success).toBe(false);
    expect(body?.safeParse({ session_max_age_seconds: 1.5 }).success).toBe(false);
    expect(body?.safeParse({ session_max_age_seconds: 0 }).success).toBe(false);
  });
});

describe("against the dev database", () => {
  let db: Database;
  let policies: MethodPolicies;

  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };

  class Rollback extends Error {}

  /** Runs `fn` as the system actor and rolls the transaction back, returning what `fn` returned. */
  async function rolledBack<T>(fn: (trx: Db) => Promise<T>): Promise<T> {
    let out: T | undefined;
    await expect(
      db.withTransaction({ kind: "system" }, async (trx) => {
        out = await fn(trx);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    policies.clearCache();
    return out as T;
  }

  async function validationErrors(trx: Db, subject: string, patch: Parameters<MethodPolicies["updatePolicy"]>[2]): Promise<Record<string, string[]>> {
    try {
      await policies.updatePolicy(trx, subject, patch);
    } catch (error) {
      if (error instanceof PolicyValidationError) return error.errors;
      throw error;
    }
    throw new Error(`the patch of ${subject} was accepted`);
  }

  beforeAll(() => {
    db = createDb(loadConfig({
      NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000", DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "2",
      CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1", STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
    }));
    policies = createMethodPolicies(db);
  });
  beforeEach(() => policies.clearCache());
  afterAll(() => db.close());

  it("holds the 11 seeded rows: one per role, one per action", async () => {
    const rows = await policies.listPolicies();
    expect(rows.filter((r) => r.policyScope === "role").map((r) => r.subjectName).sort()).toEqual(
      ["agent", "customer", "finance", "operations", "partner", "super_admin", "tariff_admin"],
    );
    expect(rows.filter((r) => r.policyScope === "action").map((r) => r.subjectName).sort()).toEqual(
      ["payout_approve", "rate_card_publish", "rule_approve", "user_admin"],
    );
  });

  it("gives the seeded defaults per role (behaviour 3)", async () => {
    for (const staff of ["operations", "finance", "tariff_admin", "super_admin"] as RoleName[]) {
      const policy = await policies.effectivePolicy([staff]);
      expect(policy).toMatchObject({ mfaRequired: true, sessionMaxAge: 12 * HOUR, sessionIdleMaxAge: 30 * 60 });
      expect([...policy.secondFactorMethods].sort()).toEqual(["passkey", "totp"]);
      expect([...policy.primaryMethods].sort()).toEqual([...ALL_FIVE].sort());
    }
    for (const user of ["customer", "agent"] as RoleName[]) {
      expect(await policies.effectivePolicy([user])).toMatchObject({ mfaRequired: false, secondFactorMethods: [], sessionMaxAge: 90 * DAY, sessionIdleMaxAge: 30 * DAY });
    }
    expect(await policies.effectivePolicy(["partner"])).toMatchObject({ mfaRequired: false, sessionMaxAge: 7 * DAY, sessionIdleMaxAge: 8 * HOUR });
  });

  it("merges role combinations strictest-wins", async () => {
    expect(await policies.effectivePolicy(["customer", "partner"])).toMatchObject({ mfaRequired: false, secondFactorMethods: [], sessionMaxAge: 7 * DAY, sessionIdleMaxAge: 8 * HOUR });
    const mixed = await policies.effectivePolicy(["agent", "partner", "finance"]);
    expect(mixed).toMatchObject({ mfaRequired: true, sessionMaxAge: 12 * HOUR, sessionIdleMaxAge: 30 * 60 });
    expect([...mixed.secondFactorMethods].sort()).toEqual(["passkey", "totp"]);
    expect([...mixed.primaryMethods].sort()).toEqual([...ALL_FIVE].sort());
  });

  it("reads a stricter row in the caller's transaction", async () => {
    const merged = await rolledBack(async (trx) => {
      await policies.updatePolicy(trx, "agent", { sessionIdleMaxAge: 2 * HOUR, primaryMethods: ["otp_sms", "passkey"], recommendedMethods: ["passkey"] });
      return policies.effectivePolicy(["customer", "agent"], trx);
    });
    expect(merged.sessionIdleMaxAge).toBe(2 * HOUR);
    expect(merged.sessionMaxAge).toBe(90 * DAY);
    expect([...merged.primaryMethods].sort()).toEqual(["otp_sms", "passkey"]);
  });

  it("gives the step-up window and factors of an action (behaviour 3)", async () => {
    for (const action of ["payout_approve", "rule_approve", "rate_card_publish", "user_admin"] as const) {
      const policy = await policies.actionPolicy(action);
      expect(policy.stepUpWindow).toBe(5 * 60);
      expect([...policy.secondFactorMethods].sort()).toEqual(["passkey", "totp"]);
    }
  });

  describe("constraints (behaviour 4)", () => {
    it("refuses MFA without a second factor", async () => {
      const errors = await rolledBack((trx) => validationErrors(trx, "customer", { mfaRequired: true }));
      expect(Object.keys(errors)).toContain("second_factor_methods");
      const cleared = await rolledBack((trx) => validationErrors(trx, "operations", { secondFactorMethods: [] }));
      expect(Object.keys(cleared)).toContain("second_factor_methods");
    });

    it("refuses an idle age above the absolute age", async () => {
      const errors = await rolledBack((trx) => validationErrors(trx, "operations", { sessionMaxAge: 10 * 60 }));
      expect(Object.keys(errors)).toContain("session_idle_max_age");
      const idle = await rolledBack((trx) => validationErrors(trx, "partner", { sessionIdleMaxAge: 8 * DAY }));
      expect(Object.keys(idle)).toContain("session_idle_max_age");
    });

    it("needs at least one primary and one recommended method on a role row", async () => {
      expect(Object.keys(await rolledBack((trx) => validationErrors(trx, "agent", { primaryMethods: [] })))).toContain("primary_authentication_methods");
      expect(Object.keys(await rolledBack((trx) => validationErrors(trx, "agent", { recommendedMethods: [] })))).toContain("recommended_authentication_methods");
    });

    it("keeps an action row to its shape", async () => {
      expect(Object.keys(await rolledBack((trx) => validationErrors(trx, "user_admin", { mfaRequired: false })))).toContain("is_multi_factor_required");
      expect(Object.keys(await rolledBack((trx) => validationErrors(trx, "user_admin", { sessionMaxAge: HOUR })))).not.toHaveLength(0);
      expect(Object.keys(await rolledBack((trx) => validationErrors(trx, "customer", { stepUpWindow: 60 })))).toContain("step_up_window");
    });

    it("accepts a valid change and returns the row as stored", async () => {
      const row = await rolledBack((trx) => policies.updatePolicy(trx, "partner", { sessionIdleMaxAge: 4 * HOUR, mfaRequired: true, secondFactorMethods: ["totp"] }));
      expect(row).toMatchObject({ policyScope: "role", subjectName: "partner", sessionIdleMaxAge: 4 * HOUR, sessionMaxAge: 7 * DAY, mfaRequired: true, secondFactorMethods: ["totp"] });
      const action = await rolledBack((trx) => policies.updatePolicy(trx, "payout_approve", { stepUpWindow: 2 * 60, secondFactorMethods: ["passkey"] }));
      expect(action).toMatchObject({ policyScope: "action", stepUpWindow: 2 * 60, secondFactorMethods: ["passkey"] });
    });

    it("refuses an unknown subject", async () => {
      await rolledBack(async (trx) => {
        await expect(policies.updatePolicy(trx, "nobody", { mfaRequired: true })).rejects.toBeInstanceOf(PolicyNotFoundError);
      });
    });

    it("is also held by the database", async () => {
      const cases: [string, ReturnType<typeof sql>][] = [
        ["ck_method_policies_multi_factor", sql`update iam.method_policies set second_factor_methods = '{}' where policy_scope = 'role' and subject_name = 'operations'`],
        ["ck_method_policies_idle_not_above_max", sql`update iam.method_policies set session_idle_max_age = interval '91 days' where policy_scope = 'role' and subject_name = 'customer'`],
        ["ck_method_policies_role_shape", sql`update iam.method_policies set recommended_authentication_methods = '{}' where policy_scope = 'role' and subject_name = 'agent'`],
        ["ck_method_policies_role_shape", sql`update iam.method_policies set primary_authentication_methods = '{}' where policy_scope = 'role' and subject_name = 'agent'`],
      ];
      for (const [constraint, statement] of cases) {
        const error = await rolledBack(async (trx) => statement.execute(trx).then(() => undefined, (caught: unknown) => caught));
        expect(error).toBeInstanceOf(DbConstraintError);
        expect((error as DbConstraintError).constraintName).toBe(constraint);
      }
    });
  });

  describe("change audited (behaviour 6)", () => {
    const auditRows = (trx: Db, entityId: string) =>
      trx.selectFrom("platform.audit_log")
        .select(["action_name", "entity_type", sql<string>`field_changes::text`.as("changes")])
        .where("entity_id", "=", entityId)
        .where("action_name", "=", "method_policy_changed")
        .where("occurred_at", ">=", sql<string>`now()`)
        .execute();

    it("audits a change as method_policy_changed with the changed fields", async () => {
      const rows = await rolledBack(async (trx) => {
        await policies.updatePolicy(trx, "partner", { sessionIdleMaxAge: 4 * HOUR });
        return auditRows(trx, "role:partner");
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.entity_type).toBe("method_policy");
      const changes = JSON.parse(rows[0]?.changes ?? "{}") as Record<string, { old?: unknown; new?: unknown }>;
      expect(changes).toEqual({ session_idle_max_age: { old: 8 * HOUR, new: 4 * HOUR } });
    });

    it("audits nothing when nothing changed", async () => {
      const rows = await rolledBack(async (trx) => {
        await policies.updatePolicy(trx, "partner", { sessionIdleMaxAge: 8 * HOUR });
        return auditRows(trx, "role:partner");
      });
      expect(rows).toHaveLength(0);
    });

    it("audits nothing for a refused change", async () => {
      const rows = await rolledBack(async (trx) => {
        await validationErrors(trx, "customer", { mfaRequired: true });
        return auditRows(trx, "role:customer");
      });
      expect(rows).toHaveLength(0);
    });
  });
});
