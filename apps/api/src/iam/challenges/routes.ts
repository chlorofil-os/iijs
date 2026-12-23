/**
 * IAM-05 challenges, the routes (doc 06 §2 "Sign-in"): `POST /auth/otp/request`,
 * `/auth/otp/verify`, `/auth/magic-link/request`, `/auth/magic-link/confirm` and
 * `/auth/invite/accept`. Codes and tokens never appear in a response.
 */
import { z } from "zod";
import { accessFor, optionalPrincipalOf } from "../../platform/authz/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { RequestContext, Route } from "../../platform/http/index.js";
import { deviceInfoOf, hostCookie, parseCookies, sessionResponse } from "../sessions/index.js";
import { inRequest, userJson } from "../users/index.js";
import { ChallengeError, ChallengeInputError } from "./common.js";
import type { RequestInfo, SignedIn } from "./common.js";
import type { Challenges } from "./service.js";
import { MAGIC_LINK_MINUTES } from "./magic-link.js";
import type { ChallengeRef } from "./otp.js";

/** Binds a magic link to the browser that asked for it (S18). */
export const MAGIC_COOKIE = "__Host-calc_magic";
const NONCE = /^[A-Za-z0-9_-]{43}$/;

const contact = z.string().trim().min(3).max(254);
const kind = z.enum(["cookie", "bearer"]).default("cookie");
const token = z.string().min(1).max(200);

const otpRequestBody = z.object({
  mobile: contact.optional(),
  email: contact.optional(),
  channel: z.enum(["sms", "whatsapp", "email"]),
  purpose: z.enum(["login", "register"]),
});
const otpVerifyBody = z.object({
  challenge_id: z.uuid(),
  code: z.string().regex(/^[0-9]{6}$/, "Expected 6 digits"),
  mobile: contact.optional(),
  full_name: z.string().trim().min(1).max(200).optional(),
  kind,
});
const magicRequestBody = z.object({ email: contact, purpose: z.enum(["login", "link_email"]) });
const magicConfirmBody = z.object({ token, kind });
const inviteBody = z.object({ token });

type AnyContext = Pick<RequestContext<unknown, unknown>, "request" | "requestId" | "reply">;

function requestInfo(ctx: AnyContext): RequestInfo {
  const principal = optionalPrincipalOf(ctx.request);
  const info: RequestInfo = { device: deviceInfoOf(ctx.request) };
  if (principal !== null) info.session = { sessionId: principal.sessionId, userId: principal.userId };
  return info;
}

function nonceOf(ctx: AnyContext): string | undefined {
  const value = parseCookies(ctx.request.headers.cookie).get(MAGIC_COOKIE);
  return value !== undefined && NONCE.test(value) ? value : undefined;
}

/** Runs a service call with the audit context of the request and answers its refusals as problems. */
export async function serveChallenge<T>(ctx: AnyContext, work: () => Promise<T>, principal: Principal | null = null): Promise<T> {
  void ctx.reply.header("cache-control", "no-store");
  try {
    return await inRequest(ctx, principal, work);
  } catch (error) {
    if (error instanceof ChallengeInputError) throw problem("validation_failed", { errors: { [error.field]: [error.message] } });
    if (error instanceof ChallengeError) {
      if (error.code === "too_many_attempts") throw problem("too_many_attempts", { retryAfterSeconds: Math.max(1, error.retryAfterSeconds) });
      if (error.code === "same_browser_required") {
        throw problem("same_browser_required", { status: 409, detail: "Open the link in the browser that asked for it, or sign in with a code" });
      }
      throw problem(error.code, { status: 401 });
    }
    throw error;
  }
}

export function challengeJson(challenge: ChallengeRef & { mobileHint?: string }): Record<string, unknown> {
  return {
    challenge_id: challenge.challengeId,
    resend_after: challenge.resendAfter,
    ...(challenge.mobileHint === undefined ? {} : { mobile_hint: challenge.mobileHint }),
  };
}

function signedInJson(ctx: AnyContext, result: SignedIn): Record<string, unknown> {
  return sessionResponse(ctx.reply, result.issued, { user: userJson(result.user), is_new: result.isNew, second_factor_required: result.secondFactorRequired });
}

export function challengeRoutes(challenges: Challenges): Route[] {
  const accept = async (ctx: AnyContext, inviteToken: string): Promise<Record<string, unknown>> => {
    const challenge = await serveChallenge(ctx, () => challenges.acceptInvite(inviteToken, requestInfo(ctx)));
    void ctx.reply.code(202);
    return challengeJson(challenge);
  };

  return [
    route({
      method: "POST",
      path: "/auth/otp/request",
      access: accessFor("POST", "/auth/otp/request"),
      body: otpRequestBody,
      handler: async (ctx) => {
        const { mobile, email, channel, purpose } = ctx.body;
        const challenge = await serveChallenge(ctx, () =>
          challenges.requestOtp(
            { channel, purpose, ...(mobile === undefined ? {} : { mobile }), ...(email === undefined ? {} : { email }) },
            requestInfo(ctx),
          ),
        );
        void ctx.reply.code(202);
        return challengeJson(challenge);
      },
    }),

    route({
      method: "POST",
      path: "/auth/otp/verify",
      access: accessFor("POST", "/auth/otp/verify"),
      body: otpVerifyBody,
      handler: async (ctx) => {
        const { challenge_id, code, mobile, full_name, kind: sessionKind } = ctx.body;
        const result = await serveChallenge(ctx, () =>
          challenges.verifyOtp(
            {
              challengeId: challenge_id.toLowerCase(),
              code,
              kind: sessionKind,
              ...(mobile === undefined ? {} : { mobile }),
              ...(full_name === undefined ? {} : { fullName: full_name }),
            },
            requestInfo(ctx),
          ),
        );
        return signedInJson(ctx, result);
      },
    }),

    route({
      method: "POST",
      path: "/auth/magic-link/request",
      access: accessFor("POST", "/auth/magic-link/request"),
      body: magicRequestBody,
      handler: async (ctx) => {
        const nonce = await serveChallenge(ctx, () => challenges.requestMagicLink(ctx.body, nonceOf(ctx), requestInfo(ctx)));
        void ctx.reply.header("set-cookie", hostCookie(MAGIC_COOKIE, nonce, MAGIC_LINK_MINUTES * 60, true));
        void ctx.reply.code(202);
        return {};
      },
    }),

    route({
      method: "POST",
      path: "/auth/magic-link/confirm",
      access: accessFor("POST", "/auth/magic-link/confirm"),
      body: magicConfirmBody,
      handler: async (ctx) => {
        const result = await serveChallenge(ctx, () => challenges.confirmMagicLink(ctx.body.token, nonceOf(ctx), ctx.body.kind, requestInfo(ctx)));
        if (result.purpose === "invite") return accept(ctx, ctx.body.token);
        if (result.purpose === "link_email") return undefined;
        return signedInJson(ctx, result);
      },
    }),

    route({
      method: "POST",
      path: "/auth/invite/accept",
      access: accessFor("POST", "/auth/invite/accept"),
      body: inviteBody,
      handler: async (ctx) => accept(ctx, ctx.body.token),
    }),
  ];
}
