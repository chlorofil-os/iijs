/**
 * IAM-08 totp-recovery, the routes (doc 06 §2 "Factors and recovery"). The secret appears once, in
 * the enrolment answer, and the recovery codes once, in theirs.
 */
import { z } from "zod";
import { accessFor, principalOf, stepUpFor } from "../../platform/authz/index.js";
import { route } from "../../platform/http/index.js";
import type { RequestContext, Route, RouteDef } from "../../platform/http/index.js";
import { sessionResponse } from "../sessions/index.js";
import { inRequest } from "../users/index.js";
import type { SecondFactors } from "./service.js";

const totpBody = z.object({ code: z.string().trim().regex(/^[0-9]{6}$/, "Expected 6 digits") });
const recoveryBody = z.object({ code: z.string().trim().min(10).max(32) });
const emptyBody = z.object({});

function stepUpOf(method: "POST" | "DELETE", path: string): Pick<RouteDef<undefined, undefined, unknown>, "stepUp"> {
  const action = stepUpFor(method, path);
  return action === undefined ? {} : { stepUp: action };
}

export function secondFactorRoutes(factors: SecondFactors): Route[] {
  const asCaller = <T>(ctx: Pick<RequestContext<unknown, unknown>, "request" | "requestId" | "reply">, work: (principal: ReturnType<typeof principalOf>) => Promise<T>): Promise<T> => {
    const principal = principalOf(ctx.request);
    void ctx.reply.header("cache-control", "no-store");
    return inRequest(ctx, principal, () => work(principal));
  };

  return [
    route({
      method: "POST",
      path: "/auth/totp/enrol",
      access: accessFor("POST", "/auth/totp/enrol"),
      body: emptyBody,
      handler: async (ctx) => ({ otpauth_uri: (await asCaller(ctx, (principal) => factors.enrolTotp(principal))).otpauthUri }),
    }),

    route({
      method: "POST",
      path: "/auth/totp/verify",
      access: accessFor("POST", "/auth/totp/verify"),
      body: totpBody,
      handler: async (ctx) => {
        const result = await asCaller(ctx, (principal) => factors.verifyTotp(principal, ctx.body.code));
        const extra = { confirmed_enrolment: result.confirmedEnrolment, second_factor_required: false };
        return result.issued === undefined ? { ...extra, auth_level: 2 } : sessionResponse(ctx.reply, result.issued, extra);
      },
    }),

    route({
      method: "DELETE",
      path: "/auth/totp",
      access: accessFor("DELETE", "/auth/totp"),
      ...stepUpOf("DELETE", "/auth/totp"),
      handler: async (ctx) => {
        await asCaller(ctx, (principal) => factors.removeTotp(principal));
        return undefined;
      },
    }),

    route({
      method: "POST",
      path: "/auth/recovery-codes",
      access: accessFor("POST", "/auth/recovery-codes"),
      ...stepUpOf("POST", "/auth/recovery-codes"),
      body: emptyBody,
      handler: async (ctx) => ({ codes: await asCaller(ctx, (principal) => factors.regenerateRecoveryCodes(principal)) }),
    }),

    route({
      method: "POST",
      path: "/auth/recovery-codes/verify",
      access: accessFor("POST", "/auth/recovery-codes/verify"),
      body: recoveryBody,
      handler: async (ctx) => {
        const issued = await asCaller(ctx, (principal) => factors.verifyRecoveryCode(principal, ctx.body.code));
        const extra = { second_factor_required: false };
        return issued === undefined ? { ...extra, auth_level: 2 } : sessionResponse(ctx.reply, issued, extra);
      },
    }),
  ];
}
