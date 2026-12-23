/**
 * IAM-09 step-up, the service (specs/16 "## IAM-09"; doc 06 §2; S14): the registry of the actions
 * that need a recent second factor, the check of a session against the window of an action, and
 * the proofs that open the window. It never extends the life of a session.
 */
import { audit } from "../../platform/audit/index.js";
import type { Principal, StepUpActionName } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { problem } from "../../platform/http/index.js";
import type { ProblemError } from "../../platform/http/index.js";
import type { ChallengeRef, Challenges, RequestInfo } from "../challenges/index.js";
import type { ActionPolicy, MethodPolicies } from "../method-policies/index.js";
import type { IssuedSession, Sessions } from "../sessions/index.js";
import type { Assertion, Passkeys } from "../passkeys/index.js";
import type { SecondFactors } from "../totp-recovery/index.js";
import type { Users } from "../users/index.js";

export type StepUpMethod = "passkey" | "totp" | "otp_sms" | "otp_whatsapp";

/**
 * The policy of a change to one's own factors. The stored action policies cover the four business
 * actions only (confirm: a constant, with the window and factors of `user_admin` as seeded).
 */
const FACTOR_CHANGE_POLICY: ActionPolicy = { stepUpWindow: 300, secondFactorMethods: ["passkey", "totp"] };

export interface StepUpProof {
  action: string;
  method: StepUpMethod;
  code: string;
  challengeId?: string;
  passkey?: { assertion: Assertion; binding: string | undefined; ip: string | undefined };
}

export interface StepUpDeps {
  db: Database;
  policies: Pick<MethodPolicies, "actionPolicy">;
  sessions: Pick<Sessions, "markStepUp" | "raiseAuthLevel">;
  users: Pick<Users, "getUser">;
  challenges: Pick<Challenges, "requestOtp" | "consumeOtp">;
  factors: Pick<SecondFactors, "proveTotp">;
  passkeys: Pick<Passkeys, "prove">;
}

export interface StepUp {
  /** Declares an action; a route that names an undeclared one fails the start-up. */
  registerAction(name: StepUpActionName, owner: string): void;
  isRegistered(action: string): action is StepUpActionName;
  /** Refuses with `step_up_required` when the window of the action is closed. */
  requireFresh(principal: Principal, action: StepUpActionName): Promise<void>;
  /** The methods accepted for every registered action, for `/me`. */
  methods(): Promise<string[]>;
  request(principal: Principal, input: { action: string; method: StepUpMethod }, info: RequestInfo): Promise<ChallengeRef>;
  verify(principal: Principal, proof: StepUpProof): Promise<{ stepUpUntil: string; issued?: IssuedSession }>;
}

export function createStepUp(deps: StepUpDeps): StepUp {
  const { db, policies, sessions, users, challenges, factors, passkeys } = deps;
  const owners = new Map<string, string>();

  const isRegistered = (action: string): action is StepUpActionName => owners.has(action);
  const policyOf = (action: StepUpActionName): Promise<ActionPolicy> =>
    action === "factor_change" ? Promise.resolve(FACTOR_CHANGE_POLICY) : policies.actionPolicy(action);

  /** The policy of a requested action, once the method is one it accepts. */
  async function accepted(action: string, method: StepUpMethod): Promise<ActionPolicy> {
    if (!isRegistered(action)) throw problem("validation_failed", { errors: { action: ["Unknown action"] } });
    const policy = await policyOf(action);
    if (!(policy.secondFactorMethods as readonly string[]).includes(method)) {
      throw problem("validation_failed", { errors: { method: ["Not accepted for this action"] } });
    }
    return policy;
  }

  async function prove(trx: Db, principal: Principal, proof: StepUpProof): Promise<ProblemError | undefined> {
    if (proof.method === "passkey") {
      if (proof.passkey === undefined) return problem("validation_failed", { errors: { assertion: ["Required for this method"] } });
      const result = await passkeys.prove(trx, proof.passkey.assertion, proof.passkey.binding, proof.passkey.ip);
      if (!result.ok) return result.error;
      return result.user.userId === principal.userId ? undefined : problem("invalid_credentials", { status: 401 });
    }
    if (proof.method === "totp") {
      const result = await factors.proveTotp(trx, principal.userId, proof.code);
      return result.ok ? undefined : result.error;
    }
    const outcome = await challenges.consumeOtp(trx, proof.challengeId ?? "", proof.code, ["step_up"], principal.sessionId);
    if (outcome.ok) return outcome.value.userId === principal.userId ? undefined : problem("invalid_credentials", { status: 401 });
    const { code, retryAfterSeconds } = outcome.error;
    return code === "too_many_attempts" ? problem(code, { retryAfterSeconds: Math.max(1, retryAfterSeconds) }) : problem(code, { status: 401 });
  }

  return {
    isRegistered,

    registerAction(name, owner) {
      const registered = owners.get(name);
      if (registered !== undefined) throw new Error(`step-up action ${name} is registered twice (${registered}, ${owner})`);
      owners.set(name, owner);
    },

    async requireFresh(principal, action) {
      const { stepUpWindow, secondFactorMethods } = await policyOf(action);
      const accepts: readonly string[] = action === "factor_change" ? [...secondFactorMethods, "recovery"] : secondFactorMethods;
      const at = principal.stepUpAt === undefined ? Number.NaN : Date.parse(principal.stepUpAt);
      if (!accepts.includes(principal.stepUpMethod ?? "") || !Number.isFinite(at) || at <= Date.now() - stepUpWindow * 1000) {
        throw problem("step_up_required", { status: 403, extensions: { action } });
      }
    },

    async methods() {
      const all = await Promise.all([...owners.keys()].filter(isRegistered).map(policyOf));
      const [first, ...rest] = all.map((policy) => policy.secondFactorMethods as string[]);
      return (first ?? []).filter((method) => rest.every((other) => other.includes(method)));
    },

    async request(principal, { action, method }, info) {
      await accepted(action, method);
      if (method === "totp" || method === "passkey") throw problem("validation_failed", { errors: { method: ["Needs no request"] } });
      const user = await db.withTransaction({ kind: "authentication", userId: principal.userId }, (trx) => users.getUser(trx, principal.userId));
      if (user?.mobileNumber === undefined) throw problem("conflict", { detail: "No mobile is recorded" });
      return challenges.requestOtp(
        { mobile: user.mobileNumber, channel: method === "otp_sms" ? "sms" : "whatsapp", purpose: "step_up" },
        { ...info, session: { sessionId: principal.sessionId, userId: principal.userId } },
      );
    },

    async verify(principal, proof) {
      const policy = await accepted(proof.action, proof.method);
      const result = await db.withTransaction(
        { kind: "authentication", userId: principal.userId },
        async (trx): Promise<{ refused: ProblemError } | { issued?: IssuedSession }> => {
          const refused = await prove(trx, principal, proof);
          if (refused !== undefined) return { refused };
          await audit(trx, {
            action: "step_up",
            entityType: "session",
            entityId: principal.sessionId,
            metadata: { step_up_action: proof.action, method: proof.method },
          });
          if ((proof.method === "totp" || proof.method === "passkey") && principal.authLevel === 1) return { issued: await sessions.raiseAuthLevel(trx, principal.sessionId, proof.method) };
          await sessions.markStepUp(trx, principal.sessionId, proof.method);
          return {};
        },
      );
      if ("refused" in result) throw result.refused;
      return { ...result, stepUpUntil: new Date(Date.now() + policy.stepUpWindow * 1000).toISOString() };
    },
  };
}
