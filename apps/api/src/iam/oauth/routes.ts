/** IAM-07 the routes of doc 06 §2. The callback is a page visit, so it answers with a redirect in every case and says nothing of the reason. */
import { z } from "zod";
import { accessFor, optionalPrincipalOf, principalOf } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import { ProblemError, route } from "../../platform/http/index.js";
import type { RequestContext, Route } from "../../platform/http/index.js";
import { deviceInfoOf, hostCookie, parseCookies, sessionResponse } from "../sessions/index.js";
import { inRequest } from "../users/index.js";
import { type OAuth, STATE_SECONDS } from "./service.js";

export const OAUTH_COOKIE = "__Host-calc_oauth";
/** Providers add fields of their own (`scope`, `authuser`, `session_state`): the transform lifts the refusal of unknown ones. */
const callbackQuery = z.object({ state: z.string().min(1).max(200), code: z.string().min(1).max(4000).optional() }).transform((value) => value);
type Ctx = Pick<RequestContext<unknown, unknown>, "request" | "reply" | "requestId">;

export function oauthRoutes(oauth: OAuth, crypto: Pick<Crypto, "randomToken">): Route[] {
  const bindingOf = (ctx: Ctx): string | undefined => {
    const value = parseCookies(ctx.request.headers.cookie).get(OAUTH_COOKIE);
    return value !== undefined && /^[A-Za-z0-9_-]{22,64}$/.test(value) ? value : undefined;
  };
  const bind = (ctx: Ctx): string => {
    const value = bindingOf(ctx) ?? crypto.randomToken(24);
    void ctx.reply.header("cache-control", "no-store").header("set-cookie", hostCookie(OAUTH_COOKIE, value, STATE_SECONDS, true));
    return value;
  };
  const go = (ctx: Ctx, to: string): undefined => {
    void ctx.reply.code(302).header("location", to).header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    return undefined;
  };
  const ip = (ctx: Ctx) => deviceInfoOf(ctx.request).ipAddress;

  return [
    route({ method: "GET", path: "/auth/oauth/providers", access: accessFor("GET", "/auth/oauth/providers"), handler: async () => ({ data: await oauth.available() }) }),
    route({ method: "GET", path: "/auth/oauth/:provider/start", access: accessFor("GET", "/auth/oauth/:provider/start"), query: z.object({ intent: z.literal("login").default("login") }),
      handler: async (ctx) => {
        try {
          return go(ctx, await oauth.start(ctx.params["provider"] ?? "", bind(ctx), ip(ctx)));
        } catch (error) {
          if (error instanceof ProblemError && error.code !== "not_found") return go(ctx, "/sign-in?oauth=failed");
          throw error;
        }
      } }),
    route({ method: "GET", path: "/auth/oauth/:provider/callback", access: accessFor("GET", "/auth/oauth/:provider/callback"),
      query: callbackQuery,
      handler: async (ctx) => {
        const session = optionalPrincipalOf(ctx.request);
        const { state, code } = ctx.query;
        const outcome = await inRequest(ctx, null, () => oauth.callback(ctx.params["provider"] ?? "", { state, code }, bindingOf(ctx), session, deviceInfoOf(ctx.request))).catch((error: unknown) => {
          if (error instanceof ProblemError && error.code === "too_many_attempts") return { intent: "login" as const, refused: true as const };
          throw error;
        });
        if ("issued" in outcome) sessionResponse(ctx.reply, outcome.issued);
        const result = "refused" in outcome ? "failed" : "done";
        return go(ctx, outcome.intent === "link" ? `/?oauth=${result}` : `/sign-in?oauth=${result}`);
      } }),
    route({ method: "POST", path: "/auth/oauth/:provider/link", access: accessFor("POST", "/auth/oauth/:provider/link"), body: z.object({}),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        return { authorization_url: await inRequest(ctx, principal, () => oauth.startLink(principal, ctx.params["provider"] ?? "", bind(ctx), ip(ctx))) };
      } }),
    route({ method: "DELETE", path: "/auth/oauth/:provider", access: accessFor("DELETE", "/auth/oauth/:provider"),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        await inRequest(ctx, principal, () => oauth.unlink(principal, ctx.params["provider"] ?? ""));
        return undefined;
      } }),
  ];
}
