/** IAM-09 step-up, the routes (doc 06 §2 "Sessions and step-up"): `/auth/step-up/request` and `/auth/step-up/verify`. */
import { z } from "zod";
import { accessFor, principalOf } from "../../platform/authz/index.js";
import { route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { challengeJson, serveChallenge } from "../challenges/index.js";
import { deviceInfoOf, sessionResponse } from "../sessions/index.js";
import { assertionBody, passkeyBindingOf } from "../passkeys/index.js";
import type { StepUp } from "./service.js";

const requestBody = z.object({ action: z.string().max(60), method: z.enum(["otp_sms", "otp_whatsapp"]) });
const verifyBody = z
  .object({
    action: z.string().max(60),
    method: z.enum(["passkey", "totp", "otp_sms", "otp_whatsapp"]),
    code: z.string().trim().regex(/^[0-9]{6}$/, "Expected 6 digits").optional(),
    assertion: assertionBody.optional(),
    challenge_id: z.uuid().optional(),
  })
  .refine((body) => (body.method === "passkey") === (body.assertion !== undefined), { path: ["assertion"], message: "Goes with the method passkey" })
  .refine((body) => body.method === "passkey" || body.code !== undefined, { path: ["code"], message: "Required for this method" })
  .refine((body) => body.method === "passkey" || body.method === "totp" || body.challenge_id !== undefined, { path: ["challenge_id"], message: "Required for this method" });

export function stepUpRoutes(stepUp: StepUp): Route[] {
  return [
    route({
      method: "POST",
      path: "/auth/step-up/request",
      access: accessFor("POST", "/auth/step-up/request"),
      body: requestBody,
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        const challenge = await serveChallenge(ctx, () => stepUp.request(principal, ctx.body, { device: deviceInfoOf(ctx.request) }), principal);
        void ctx.reply.code(202);
        return challengeJson(challenge);
      },
    }),

    route({
      method: "POST",
      path: "/auth/step-up/verify",
      access: accessFor("POST", "/auth/step-up/verify"),
      body: verifyBody,
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        const { action, method, code = "", challenge_id, assertion } = ctx.body;
        const result = await serveChallenge(
          ctx,
          () => stepUp.verify(principal, { action, method, code, ...(assertion === undefined ? {} : { passkey: { assertion, binding: passkeyBindingOf(ctx), ip: deviceInfoOf(ctx.request).ipAddress } }), ...(challenge_id === undefined ? {} : { challengeId: challenge_id.toLowerCase() }) }),
          principal,
        );
        const extra = { step_up_until: result.stepUpUntil };
        return result.issued === undefined ? extra : sessionResponse(ctx.reply, result.issued, extra);
      },
    }),
  ];
}
