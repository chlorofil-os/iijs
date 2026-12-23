/**
 * IAM-07 the providers and the check of what they say about a person (OpenID Connect Core §3.1.3.7) on node:crypto. The token
 * comes straight from the provider over TLS and is checked in full all the same: signature, issuer, audience, time and nonce.
 */
import { createPublicKey, verify, type webcrypto } from "node:crypto";

export class OAuthError extends Error {
  constructor(reason: string) {
    super(`oauth: ${reason}`);
    this.name = "OAuthError";
  }
}

export interface IdClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  azp?: string;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  hd?: string;
  tid?: string;
  xms_edov?: boolean | string | number;
}

/** What the site settings say: the allowed Entra tenant and the domains staff may sign in from. */
export interface OAuthRules {
  tenant?: string | undefined;
  staffDomains: readonly string[];
}

/** `vouchesForEmail`: the provider answers for the address. `allowsStaff`: the account belongs to the company. */
export interface ProviderAdapter {
  discoveryUrl: string;
  issuerFor(claims: IdClaims): string;
  vouchesForEmail(claims: IdClaims, rules: OAuthRules): boolean;
  allowsStaff(claims: IdClaims, rules: OAuthRules): boolean;
}

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Google names the company of an account in `hd`; the address alone proves none. For an address it does not run itself it only knows who had it once. */
export const google: ProviderAdapter = {
  discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration",
  issuerFor: () => "https://accounts.google.com",
  vouchesForEmail: (claims) => claims.email_verified === true && (claims.hd !== undefined || /@gmail\.com$/i.test(claims.email ?? "")),
  allowsStaff: (claims, { staffDomains }) => claims.hd !== undefined && staffDomains.includes(claims.hd.toLowerCase()),
};

/** Entra lets an administrator write any address into an account: it counts only from the named tenant and with a verified domain. */
export const microsoft: ProviderAdapter = {
  discoveryUrl: "https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration",
  issuerFor: ({ tid }) => (tid !== undefined && GUID.test(tid) ? `https://login.microsoftonline.com/${tid}/v2.0` : ""),
  vouchesForEmail: (claims, { tenant }) => tenant !== undefined && claims.tid === tenant.toLowerCase() && ["true", "1"].includes(String(claims.xms_edov)),
  allowsStaff: (claims, { tenant }) => tenant !== undefined && claims.tid === tenant.toLowerCase(),
};

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
export interface Client {
  clientId: string;
  clientSecret: string;
}
interface Endpoints {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const KEEP_MS = 3_600_000;
const SKEW_SECONDS = 60;
const decode = (part: string | undefined): unknown => JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8"));

/** Talks to one provider; its addresses and keys are kept for an hour, and the keys are fetched again once for an unknown one. */
export function createProviderClient(adapter: ProviderAdapter, client: Client, redirectUri: string, fetcher: FetchLike) {
  let endpoints: { value: Endpoints; at: number } | undefined;
  let keys: { value: (webcrypto.JsonWebKey & { kid?: string })[]; at: number } | undefined;

  async function load<T>(url: string): Promise<T> {
    const response = await fetcher(url);
    if (!response.ok) throw new OAuthError(`${new URL(url).host} answered ${String(response.status)}`);
    return (await response.json()) as T;
  }
  async function endpointsNow(): Promise<Endpoints> {
    if (endpoints === undefined || Date.now() - endpoints.at > KEEP_MS) {
      const value = await load<Endpoints>(adapter.discoveryUrl);
      for (const url of [value.authorization_endpoint, value.token_endpoint, value.jwks_uri]) if (!URL.canParse(url) || new URL(url).protocol !== "https:") throw new OAuthError("an endpoint is not https");
      endpoints = { value, at: Date.now() };
    }
    return endpoints.value;
  }
  async function keyFor(kid: string): Promise<webcrypto.JsonWebKey> {
    const held = keys?.value.find((key) => key.kid === kid);
    if (held !== undefined && Date.now() - (keys?.at ?? 0) < KEEP_MS) return held;
    keys = { value: (await load<{ keys: (webcrypto.JsonWebKey & { kid?: string })[] }>((await endpointsNow()).jwks_uri)).keys, at: Date.now() };
    const found = keys.value.find((key) => key.kid === kid);
    if (found === undefined) throw new OAuthError("unknown key");
    return found;
  }

  return {
    async authorizationUrl(input: { state: string; nonce: string; challenge: string }): Promise<string> {
      const url = new URL((await endpointsNow()).authorization_endpoint);
      const values = { client_id: client.clientId, response_type: "code", redirect_uri: redirectUri, scope: "openid email", state: input.state, nonce: input.nonce, code_challenge: input.challenge, code_challenge_method: "S256", prompt: "select_account" };
      for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
      return url.href;
    },

    async exchange(code: string, verifier: string): Promise<string> {
      const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: client.clientId, client_secret: client.clientSecret, code_verifier: verifier }).toString();
      const response = await fetcher((await endpointsNow()).token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body });
      if (!response.ok) throw new OAuthError(`the code was refused with ${String(response.status)}`);
      const { id_token: token } = (await response.json()) as { id_token?: unknown };
      if (typeof token !== "string") throw new OAuthError("no id token");
      return token;
    },

    async claimsOf(token: string, isNonce: (nonce: string) => boolean): Promise<IdClaims> {
      const parts = token.split(".");
      let head: { alg?: unknown; kid?: unknown };
      let claims: IdClaims;
      try {
        head = decode(parts[0]) as typeof head;
        claims = decode(parts[1]) as IdClaims;
      } catch {
        throw new OAuthError("unreadable token");
      }
      if (parts.length !== 3 || head.alg !== "RS256" || typeof head.kid !== "string") throw new OAuthError("unexpected token");
      const key = createPublicKey({ format: "jwk", key: await keyFor(head.kid) });
      if (key.asymmetricKeyType !== "rsa" || !verify("sha256", Buffer.from(`${parts[0] ?? ""}.${parts[1] ?? ""}`), key, Buffer.from(parts[2] ?? "", "base64url"))) throw new OAuthError("wrong signature");
      const now = Date.now() / 1000;
      const audiences = [claims.aud].flat();
      if (claims.iss !== adapter.issuerFor(claims) || claims.iss === "") throw new OAuthError("another issuer");
      if (!audiences.includes(client.clientId) || (audiences.length > 1 && claims.azp !== client.clientId) || (claims.azp !== undefined && claims.azp !== client.clientId)) throw new OAuthError("another audience");
      if (typeof claims.exp !== "number" || claims.exp + SKEW_SECONDS < now || typeof claims.iat !== "number" || claims.iat - SKEW_SECONDS > now) throw new OAuthError("not valid now");
      if (typeof claims.nonce !== "string" || !isNonce(claims.nonce)) throw new OAuthError("another sign-in");
      if (typeof claims.sub !== "string" || claims.sub === "" || claims.sub.length > 255) throw new OAuthError("no subject");
      return claims;
    },
  };
}
export type ProviderClient = ReturnType<typeof createProviderClient>;
