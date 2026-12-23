/** IAM-06 the routes of doc 06 §2. The browser that asked for a challenge holds a cookie that its answer has to come with. */
import { z } from "zod";
import { accessFor, principalOf } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { RequestContext, Route } from "../../platform/http/index.js";
import { deviceInfoOf, hostCookie, parseCookies, sessionResponse } from "../sessions/index.js";
import { inRequest, userJson } from "../users/index.js";
import { CHALLENGE_SECONDS, type Passkeys } from "./service.js";

export const PASSKEY_COOKIE = "__Host-calc_passkey";

const b64u = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);
export const assertionBody = z.object({ id: b64u(1400), response: z.object({ clientDataJSON: b64u(4000), authenticatorData: b64u(4000), signature: b64u(1400), userHandle: z.string().max(200).regex(/^[A-Za-z0-9_-]*$/).nullable().optional() }) });
const attestationBody = z.object({ response: z.object({ clientDataJSON: b64u(4000), attestationObject: b64u(20_000), transports: z.array(z.string().max(20)).max(10).optional() }) });
const deviceName = z.string().trim().min(1).max(100);

type Ctx = Pick<RequestContext<unknown, unknown>, "request" | "reply" | "requestId">;

/** The cookie of the browser that is answering a challenge. */
export function passkeyBindingOf(ctx: Pick<Ctx, "request">): string | undefined {
  const value = parseCookies(ctx.request.headers.cookie).get(PASSKEY_COOKIE);
  return value !== undefined && /^[A-Za-z0-9_-]{22,64}$/.test(value) ? value : undefined;
}

export function passkeyRoutes(passkeys: Passkeys, crypto: Pick<Crypto, "randomToken">): Route[] {
  const bind = (ctx: Ctx): string => {
    const value = passkeyBindingOf(ctx) ?? crypto.randomToken(24);
    void ctx.reply.header("cache-control", "no-store").header("set-cookie", hostCookie(PASSKEY_COOKIE, value, CHALLENGE_SECONDS, true));
    return value;
  };
  const idOf = (params: Readonly<Record<string, string>>): string => {
    const id = z.uuid().safeParse(params["id"]);
    if (!id.success) throw problem("not_found");
    return id.data;
  };
  const ip = (ctx: Ctx) => deviceInfoOf(ctx.request).ipAddress;

  return [
    route({ method: "POST", path: "/auth/passkeys/authenticate/options", access: accessFor("POST", "/auth/passkeys/authenticate/options"), body: z.object({ identifier: z.string().max(254).optional() }),
      handler: (ctx) => passkeys.useOptions(bind(ctx), ip(ctx)) }),
    route({ method: "POST", path: "/auth/passkeys/authenticate/verify", access: accessFor("POST", "/auth/passkeys/authenticate/verify"), body: z.object({ assertion: assertionBody, kind: z.enum(["cookie", "bearer"]).default("cookie") }),
      handler: async (ctx) => {
        void ctx.reply.header("cache-control", "no-store");
        const { issued, user } = await inRequest(ctx, null, () => passkeys.signIn(ctx.body.assertion, ctx.body.kind, deviceInfoOf(ctx.request), passkeyBindingOf(ctx)));
        return sessionResponse(ctx.reply, issued, { user: userJson(user), is_new: false, second_factor_required: false });
      } }),
    route({ method: "POST", path: "/auth/passkeys/register/options", access: accessFor("POST", "/auth/passkeys/register/options"), body: z.object({}),
      handler: (ctx) => {
        const principal = principalOf(ctx.request);
        return inRequest(ctx, principal, () => passkeys.addOptions(principal, bind(ctx), ip(ctx)));
      } }),
    route({ method: "POST", path: "/auth/passkeys/register/verify", access: accessFor("POST", "/auth/passkeys/register/verify"), body: z.object({ attestation: attestationBody, device_name: deviceName }),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        void ctx.reply.header("cache-control", "no-store").code(201);
        const { passkey, issued } = await inRequest(ctx, principal, () => passkeys.add(principal, ctx.body.attestation, ctx.body.device_name, passkeyBindingOf(ctx)));
        return issued === undefined ? passkey : sessionResponse(ctx.reply, issued, { ...passkey });
      } }),
    route({ method: "GET", path: "/auth/passkeys", access: accessFor("GET", "/auth/passkeys"), handler: async (ctx) => ({ data: await passkeys.list(principalOf(ctx.request)) }) }),
    route({ method: "PATCH", path: "/auth/passkeys/:id", access: accessFor("PATCH", "/auth/passkeys/:id"), body: z.strictObject({ device_name: deviceName }),
      handler: (ctx) => passkeys.rename(principalOf(ctx.request), idOf(ctx.params), ctx.body.device_name) }),
    route({ method: "DELETE", path: "/auth/passkeys/:id", access: accessFor("DELETE", "/auth/passkeys/:id"),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        await inRequest(ctx, principal, () => passkeys.revoke(principal, idOf(ctx.params)));
        return undefined;
      } }),
  ];
}
