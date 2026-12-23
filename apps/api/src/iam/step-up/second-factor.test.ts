/**
 * IAM-08 and IAM-09 against the migrated dev database (specs/16 tests of both units). It runs in
 * the dev box as calc_app. Every test has its own user; messages are captured instead of sent.
 */
import { randomBytes, randomInt } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stepUpActions } from "../../platform/authz/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import { createChallenges } from "../challenges/index.js";
import type { Challenges } from "../challenges/index.js";
import { createMethodPolicies } from "../method-policies/index.js";
import { createSessions } from "../sessions/index.js";
import type { IssuedSession, Sessions } from "../sessions/index.js";
import { createThrottles } from "../throttles/index.js";
import { createSecondFactors, TOTP_STEP_SECONDS, totpCode, totpCounter, totpEnrolmentsPurger } from "../totp-recovery/index.js";
import type { SecondFactors } from "../totp-recovery/index.js";
import { createUsers } from "../users/index.js";
import { createStepUp, createStepUpGuard } from "./index.js";
import type { StepUp } from "./index.js";

const keys = mkdtempSync(join(tmpdir(), "calc-iam-"));
const codes: string[] = [];
const notified: { userId: string; kind: string }[] = [];
let smsStepUp = false;
let db: Database;
let sessions: Sessions;
let factors: SecondFactors;
let stepUp: StepUp;
let challenges: Challenges;
const users = createUsers();

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

/** The caller as IAM-04 would build it from the session `issued`. */
async function principalOf(issued: IssuedSession, roles: RoleName[]): Promise<Principal> {
  const row = await db.withTransaction({ kind: "system" }, (trx) =>
    trx.selectFrom("iam.sessions").select(["step_up_at", "step_up_method", "revoked_at"]).where("session_id", "=", issued.sessionId).executeTakeFirstOrThrow(),
  );
  expect(row.revoked_at).toBeNull();
  return {
    userId: issued.userId, sessionId: issued.sessionId, roles, authLevel: issued.authLevel, multiFactorRequired: roles[0] === "operations",
    ...(row.step_up_at === null ? {} : { stepUpAt: new Date(String(row.step_up_at)).toISOString() }),
    ...(row.step_up_method === null ? {} : { stepUpMethod: row.step_up_method }),
  };
}

async function signIn(userId: string, role: RoleName): Promise<Principal> {
  const issued = await db.withTransaction({ kind: "authentication" }, (trx) => sessions.issueSession(trx, userId, "cookie", ["otp"], {}));
  return principalOf(issued, [role]);
}

async function newUser(role: RoleName = "operations"): Promise<Principal> {
  const user = await db.withTransaction({ kind: "system" }, (trx) =>
    users.createUser(trx, { fullName: "Factor test", mobile: `9${String(randomInt(1e8, 1e9))}`, status: "active", roles: [role] }),
  );
  return signIn(user.userId, role);
}

const secretOf = (uri: string): string => new URL(uri).searchParams.get("secret") ?? "";
const codeAt = (secret: string, step = 0): string => totpCode(secret, totpCounter() + step);

/**
 * Waits out the last seconds of a time step: a code of the previous step stops being accepted
 * when the next step begins, so a boundary between making a code and verifying it fails the test.
 */
async function awayFromStepEdge(margin = 5): Promise<void> {
  const into = (Date.now() / 1000) % TOTP_STEP_SECONDS;
  if (into > TOTP_STEP_SECONDS - margin) await new Promise((resolve) => setTimeout(resolve, (TOTP_STEP_SECONDS - into) * 1000 + 50));
}

/** A user with an authenticator whose confirmation spent the previous time step. */
async function enrolled(role: RoleName = "operations"): Promise<{ me: Principal; secret: string }> {
  const start = await newUser(role);
  await awayFromStepEdge();
  const secret = secretOf((await factors.enrolTotp(start)).otpauthUri);
  const { issued } = await factors.verifyTotp(start, codeAt(secret, -1));
  if (issued === undefined) throw new Error("the enrolment did not raise the session");
  return { me: await principalOf(issued, [role]), secret };
}

const withoutStepUp = ({ stepUpAt: _dropped, ...principal }: Principal): Principal => principal;

beforeAll(() => {
  writeFileSync(join(keys, "kek.json"), JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: join(keys, "kek.json"), KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const crypto = createCrypto(config);
  const policies = createMethodPolicies(db);
  const throttles = createThrottles(crypto);
  sessions = createSessions({ crypto, policies });
  challenges = createChallenges({
    db, crypto, users, policies, sessions, throttles,
    notify: { sendOtp: async (_channel, _to, code) => void codes.push(code), sendEmail: async () => ({ provider: "test" }) },
    emailOtpEnabled: async () => false, publicOrigin: "http://localhost:3000", log: { error: () => undefined },
  });
  factors = createSecondFactors({
    db, crypto, users, sessions, throttles,
    notify: { notify: async (_trx, message) => void notified.push(message) },
    issuer: async () => "Calc",
    requireFreshStepUp: (principal) => stepUp.requireFresh(principal, "factor_change"),
  });
  const actionPolicy: typeof policies.actionPolicy = async (action, trx) => {
    const policy = await policies.actionPolicy(action, trx);
    return smsStepUp ? { ...policy, secondFactorMethods: [...policy.secondFactorMethods, "otp_sms" as "totp"] } : policy;
  };
  stepUp = createStepUp({ db, policies: { actionPolicy }, sessions, users, challenges, factors, passkeys: { prove: async () => ({ ok: false, error: new Error("unused") as never }) } });
  stepUp.registerAction("user_admin", "test");
  stepUp.registerAction("factor_change", "test");
});
afterAll(async () => {
  await db.close();
  rmSync(keys, { recursive: true });
});

describe("authenticator", () => {
  it("raises a level 1 session on the first code and tells the user", async () => {
    const { me } = await enrolled();
    expect(me.authLevel).toBe(2);
    expect(await factors.factorsOf(me.userId)).toEqual({ passkeys: 0, totp: true, recoveryCodesLeft: 0 });
    expect(notified).toContainEqual(expect.objectContaining({ userId: me.userId, kind: "factor_added" }));
  });

  it("never returns the secret after the enrolment answer", async () => {
    const start = await newUser();
    const secret = secretOf((await factors.enrolTotp(start)).otpauthUri);
    const confirmed = await factors.verifyTotp(start, codeAt(secret, -1));
    if (confirmed.issued === undefined) throw new Error("the enrolment did not raise the session");
    const me = await principalOf(confirmed.issued, ["operations"]);
    const answers = [
      confirmed,
      await factors.factorsOf(me.userId),
      await factors.regenerateRecoveryCodes(me),
      await factors.verifyTotp(await signIn(me.userId, "operations"), codeAt(secret, 0)),
      await stepUp.verify(me, { action: "user_admin", method: "totp", code: codeAt(secret, 1) }),
      await factors.enrolTotp(me),
    ];
    for (const answer of answers) expect(JSON.stringify(answer)).not.toContain(secret);
  });

  it("accepts a code once, also when it is sent twice together", async () => {
    const { me, secret } = await enrolled();
    const [a, b] = [await signIn(me.userId, "operations"), await signIn(me.userId, "operations")];
    const code = codeAt(secret, 1);
    const results = await Promise.allSettled([factors.verifyTotp(a, code), factors.verifyTotp(b, code)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(factors.verifyTotp(await signIn(me.userId, "operations"), code)).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("does not let a level 1 session enrol, replace or confirm over an existing factor", async () => {
    const { me } = await enrolled();
    const other = await signIn(me.userId, "operations");
    await expect(factors.enrolTotp(other)).rejects.toMatchObject({ code: "second_factor_required" });
    const waiting = secretOf((await factors.enrolTotp(me)).otpauthUri);
    await expect(factors.verifyTotp(other, codeAt(waiting))).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("replaces the authenticator only after a fresh step-up, and keeps the old one until the new one is proved", async () => {
    const { me, secret } = await enrolled();
    await expect(factors.enrolTotp(withoutStepUp(me))).rejects.toMatchObject({ code: "step_up_required", extensions: { action: "factor_change" } });
    const next = secretOf((await factors.enrolTotp(me)).otpauthUri);
    expect((await factors.verifyTotp(await signIn(me.userId, "operations"), codeAt(secret, 0))).confirmedEnrolment).toBe(false);
    expect((await factors.verifyTotp(me, codeAt(next, -1))).confirmedEnrolment).toBe(true);
    await expect(factors.verifyTotp(await signIn(me.userId, "operations"), codeAt(secret, 1))).rejects.toMatchObject({ code: "invalid_credentials" });
    expect((await factors.verifyTotp(await signIn(me.userId, "operations"), codeAt(next, 0))).issued?.authLevel).toBe(2);
  });

  it("stops after five wrong attempts, also when they are sent together", async () => {
    const { me, secret } = await enrolled();
    const session = await signIn(me.userId, "operations");
    const wrong = ["000000", "000001", "000002", "000003", "000004", "000005", "000006"].map((code) => factors.verifyTotp(session, code));
    const results = await Promise.allSettled(wrong);
    const reasons = results.map((result) => (result.status === "rejected" ? (result.reason as { code: string }).code : "accepted")).sort();
    expect(reasons).toEqual([...Array<string>(5).fill("invalid_credentials"), "too_many_attempts", "too_many_attempts"]);
    await expect(factors.verifyTotp(session, codeAt(secret, 1))).rejects.toMatchObject({ code: "too_many_attempts" });
  });

  it("keeps the last factor of a role that needs one, and lets an agent remove theirs", async () => {
    const staff = await enrolled();
    await expect(factors.removeTotp(staff.me)).rejects.toMatchObject({ code: "last_factor" });
    const agent = await enrolled("agent");
    await factors.regenerateRecoveryCodes(agent.me);
    await factors.removeTotp(agent.me);
    expect(await factors.factorsOf(agent.me.userId)).toEqual({ passkeys: 0, totp: false, recoveryCodesLeft: 0 });
  });

  it("stores the secret encrypted and purges an enrolment nobody confirmed", async () => {
    const me = await newUser();
    const secret = secretOf((await factors.enrolTotp(me)).otpauthUri);
    const rows = () => db.withTransaction({ kind: "system" }, (trx) => trx.selectFrom("iam.totp_enrolments").select("secret_encrypted").where("user_id", "=", me.userId).execute());
    expect((await rows())[0]?.secret_encrypted.toString("latin1")).not.toContain(secret);
    await totpEnrolmentsPurger(db).run(new Date());
    expect(await rows()).toHaveLength(1);
    await db.withTransaction({ kind: "system" }, async (trx) => {
      await trx.deleteFrom("iam.totp_enrolments").where("user_id", "=", me.userId).execute();
      await sql`insert into iam.totp_enrolments (user_id, secret_encrypted, created_at) values (${me.userId}, 'x', now() - interval '61 minutes')`.execute(trx);
    });
    await totpEnrolmentsPurger(db).run(new Date());
    expect(await rows()).toHaveLength(0);
  });
});

describe("recovery codes", () => {
  it("each work once, also when sent twice together, and regenerating ends the old ones", async () => {
    const { me } = await enrolled();
    const first = await factors.regenerateRecoveryCodes(me);
    expect(new Set(first).size).toBe(10);
    const [a, b] = [await signIn(me.userId, "operations"), await signIn(me.userId, "operations")];
    const results = await Promise.allSettled([factors.verifyRecoveryCode(a, first[0] ?? ""), factors.verifyRecoveryCode(b, first[0] ?? "")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((await factors.factorsOf(me.userId)).recoveryCodesLeft).toBe(9);
    await factors.regenerateRecoveryCodes(me);
    await expect(factors.verifyRecoveryCode(await signIn(me.userId, "operations"), first[1] ?? "")).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("open the way to a new authenticator when the old one is lost", async () => {
    const { me } = await enrolled();
    const [code] = await factors.regenerateRecoveryCodes(me);
    const issued = await factors.verifyRecoveryCode(await signIn(me.userId, "operations"), (code ?? "").toLowerCase());
    if (issued === undefined) throw new Error("the session was not raised");
    const recovered = await principalOf(issued, ["operations"]);
    const next = secretOf((await factors.enrolTotp(recovered)).otpauthUri);
    expect((await factors.verifyTotp(recovered, codeAt(next))).confirmedEnrolment).toBe(true);
  });

  it("need an enrolled factor first", async () => {
    await expect(factors.regenerateRecoveryCodes(await newUser("agent"))).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("step-up", () => {
  it("opens the window of an action and closes it when it has passed", async () => {
    const { me, secret } = await enrolled();
    const stale = withoutStepUp(me);
    await expect(stepUp.requireFresh(stale, "user_admin")).rejects.toMatchObject({ code: "step_up_required", status: 403, extensions: { action: "user_admin" } });
    const { stepUpUntil } = await stepUp.verify(stale, { action: "user_admin", method: "totp", code: codeAt(secret, 1) });
    expect(Date.parse(stepUpUntil) - Date.now()).toBeGreaterThan(290_000);
    const at = (seconds: number): Principal => ({ ...me, stepUpMethod: "totp", stepUpAt: new Date(Date.now() - seconds * 1000).toISOString() });
    await expect(stepUp.requireFresh(at(299), "user_admin")).resolves.toBeUndefined();
    await expect(stepUp.requireFresh(at(301), "user_admin")).rejects.toMatchObject({ code: "step_up_required" });
  });

  it("opens an action only for a method that action accepts; a recovery code opens the change of factors alone", async () => {
    const { me } = await enrolled();
    const by = (stepUpMethod: string): Principal => ({ ...me, stepUpAt: new Date().toISOString(), stepUpMethod });
    await expect(stepUp.requireFresh(by("recovery"), "factor_change")).resolves.toBeUndefined();
    for (const method of ["recovery", "otp_sms", ""]) await expect(stepUp.requireFresh(by(method), "user_admin")).rejects.toMatchObject({ code: "step_up_required" });
  });

  it("refuses an SMS code unless the policy of the action lists it", async () => {
    const { me } = await enrolled();
    const request = () => stepUp.request(me, { action: "user_admin", method: "otp_sms" }, { device: {} });
    await expect(request()).rejects.toMatchObject({ code: "validation_failed" });
    smsStepUp = true;
    try {
      const { challengeId } = await request();
      const proof = { action: "user_admin", method: "otp_sms", code: codes.at(-1) ?? "", challengeId } as const;
      await expect(stepUp.verify(await signIn(me.userId, "operations"), proof)).rejects.toMatchObject({ code: "invalid_credentials" });
      await expect(stepUp.verify((await enrolled()).me, proof)).rejects.toMatchObject({ code: "invalid_credentials" });
      await expect(challenges.verifyOtp({ challengeId, code: proof.code, kind: "cookie" }, { device: {} })).rejects.toMatchObject({ code: "invalid_credentials" });
      await expect(stepUp.verify(me, proof)).resolves.toMatchObject({ stepUpUntil: expect.any(String) as string });
    } finally {
      smsStepUp = false;
    }
  });

  it("guards only registered actions", () => {
    const guard = createStepUpGuard(stepUp);
    expect(() => guard("rule_approve")).toThrow(/not registered/);
    expect(guard("user_admin")).toBeTypeOf("function");
    expect(() => stepUp.registerAction("user_admin", "again")).toThrow(/twice/);
    expect(stepUpActions["DELETE /auth/totp"]).toBe("factor_change");
  });
});
