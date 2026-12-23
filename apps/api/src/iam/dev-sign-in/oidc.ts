/**
 * A stand-in for Google on a development machine: a page that asks which account to use, and the token and key answers behind it,
 * given in memory. Loaded with the development sign-in only, so never in production.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { z } from "zod";
import { accessFor } from "../../platform/authz/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { createProviderClient, type FetchLike, google, type ProviderAdapter } from "../oauth/index.js";
import type { ConfiguredProvider } from "../oauth/index.js";

const CLIENT = { clientId: "development", clientSecret: "development" };
const query = z.object({ redirect_uri: z.string().max(500), state: z.string().max(200), nonce: z.string().max(200), code_challenge: z.string().max(200) });
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);

export function createDevProvider(publicOrigin: string): { provider: ConfiguredProvider; routes: () => Route[] } {
  const base = `${publicOrigin}/api/v1/auth/dev/oidc`;
  const redirectUri = `${publicOrigin}/api/v1/auth/oauth/google/callback`;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const codes = new Map<string, { nonce: string; challenge: string; email: string; until: number }>();
  const answer = (value: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(value) });
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

  const fetcher: FetchLike = (url, init) => {
    if (url === `${base}/keys`) return answer({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "development" }] });
    if (url !== `${base}/token`) return answer({ authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/keys` });
    const form = new URLSearchParams(init?.body);
    const held = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    if (held === undefined || held.until < Date.now() || createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== held.challenge) return answer({ error: "invalid_grant" }, 400);
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: base, aud: CLIENT.clientId, sub: createHash("sha256").update(held.email).digest("hex").slice(0, 21), email: held.email, email_verified: true, hd: held.email.split("@")[1], nonce: held.nonce, iat: now, exp: now + 300 };
    const text = `${encode({ alg: "RS256", kid: "development" })}.${encode(claims)}`;
    return answer({ id_token: `${text}.${sign("sha256", Buffer.from(text), privateKey).toString("base64url")}` });
  };
  const adapter: ProviderAdapter = { ...google, discoveryUrl: `${base}/configuration`, issuerFor: () => base, allowsStaff: () => true };

  return {
    provider: { adapter, client: createProviderClient(adapter, CLIENT, redirectUri, fetcher) },
    routes: () => [
      route({ method: "GET", path: "/auth/dev/oidc/authorize", access: accessFor("GET", "/auth/dev/oidc/authorize"), query: query.extend({ email: z.email().max(254).optional() }).transform((value) => value),
        handler: async (ctx) => {
          const { email, nonce, state, redirect_uri, code_challenge } = ctx.query;
          if (redirect_uri !== redirectUri) throw problem("bad_request");
          void ctx.reply.header("cache-control", "no-store");
          if (email === undefined) {
            const hidden = Object.entries({ nonce, state, redirect_uri, code_challenge }).map(([name, value]) => `<input type="hidden" name="${name}" value="${escape(value)}">`).join("");
            void ctx.reply.type("text/html; charset=utf-8");
            return `<!doctype html><title>Development account</title><h1>Development account</h1><p>Stands in for Google on this machine.</p><form>${hidden}<label>E-mail <input name="email" type="email" required autofocus></label> <button>Continue</button></form>`;
          }
          const code = randomBytes(24).toString("base64url");
          codes.set(code, { nonce, challenge: code_challenge, email: email.toLowerCase(), until: Date.now() + 60_000 });
          const back = new URL(redirectUri);
          back.searchParams.set("code", code);
          for (const [name, value] of Object.entries({ state, scope: "openid email", authuser: "0", prompt: "consent" })) back.searchParams.set(name, value);
          void ctx.reply.code(302).header("location", back.href);
          return undefined;
        } }),
    ],
  };
}
