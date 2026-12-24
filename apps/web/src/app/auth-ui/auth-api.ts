// WEB-06 auth-ui (specs/19 "## WEB-06"; doc 06 §2): the auth and profile calls, all through WEB-02.
// No call sends or receives a password; codes and tokens are only passed through.
import { apiUrl } from "../api-client";
import { call, getJson, type Page, rowsOf } from "../views/common";
import type { Challenge, Me, OtpChannel, Passkey, SessionResult, SessionRow, StepUpMethod } from "./types";

type Json = Record<string, unknown>;

/** The identifier a person typed: an e-mail address when it has an `@`, else a mobile number. */
export function identifierBody(identifier: string): { email: string } | { mobile: string } {
  const value = identifier.trim();
  return value.includes("@") ? { email: value } : { mobile: value.replace(/[\s-]/g, "") };
}

// Sign-in

export function requestOtp(identifier: string, channel: OtpChannel, purpose: "login" | "register" = "login"): Promise<Challenge> {
  return call<Challenge>("POST", "/auth/otp/request", { body: { ...identifierBody(identifier), channel, purpose } });
}

export function verifyOtp(challengeId: string, code: string): Promise<SessionResult> {
  return call<SessionResult>("POST", "/auth/otp/verify", { body: { challenge_id: challengeId, code: code.trim() } });
}

export function requestMagicLink(email: string): Promise<void> {
  return call<void>("POST", "/auth/magic-link/request", { body: { email: email.trim(), purpose: "login" } });
}

export function confirmMagicLink(token: string): Promise<SessionResult> {
  return call<SessionResult>("POST", "/auth/magic-link/confirm", { body: { token } });
}

export function passkeySignInOptions(identifier?: string): Promise<unknown> {
  const id = identifier?.trim();
  return call<unknown>("POST", "/auth/passkeys/authenticate/options", { body: id === undefined || id === "" ? {} : { identifier: id } });
}

export function passkeySignIn(assertion: Json): Promise<SessionResult> {
  return call<SessionResult>("POST", "/auth/passkeys/authenticate/verify", { body: { assertion } });
}

export const OAUTH_PROVIDERS = ["google", "microsoft"] as const;
export type OauthProvider = (typeof OAUTH_PROVIDERS)[number];

/** Whether e-mailed sign-in codes are on (`GET /app-config` `email_otp_enabled`); off when the answer lacks it. */
export async function emailCodesOn(signal?: AbortSignal): Promise<boolean> {
  return (await getJson<{ email_otp_enabled?: boolean }>("/app-config", undefined, signal)).email_otp_enabled === true;
}

/** The providers whose accounts may sign in here. */
export async function oauthProviders(signal?: AbortSignal): Promise<readonly OauthProvider[]> {
  const offered = rowsOf(await getJson<Page<string>>("/auth/oauth/providers", undefined, signal));
  return OAUTH_PROVIDERS.filter((name) => offered.includes(name));
}

/** The URL that starts an OAuth sign-in (a `302` to the provider), opened by navigation. */
export function oauthStartUrl(provider: string): string {
  return apiUrl(`/auth/oauth/${encodeURIComponent(provider)}/start`, { intent: "login" });
}

export function acceptInvite(token: string): Promise<Challenge> {
  return call<Challenge>("POST", "/auth/invite/accept", { body: { token } });
}

export function logout(all = false): Promise<void> {
  return call<void>("POST", "/auth/logout", all ? { query: { all: true } } : {});
}

// Profile

export function getMe(signal?: AbortSignal): Promise<Me> {
  return getJson<Me>("/me", undefined, signal);
}

export function exportMe(): Promise<Json> {
  return getJson<Json>("/me/export");
}

/** Deletes the caller's account; answers what is kept. */
export function deleteMe(): Promise<{ retained: readonly string[] }> {
  return call<{ retained: readonly string[] }>("DELETE", "/me");
}

// Factors and recovery

export function passkeyRegisterOptions(): Promise<unknown> {
  return call<unknown>("POST", "/auth/passkeys/register/options", { body: {} });
}

export function passkeyRegister(attestation: Json, deviceName: string): Promise<Passkey> {
  return call<Passkey>("POST", "/auth/passkeys/register/verify", { body: { attestation, device_name: deviceName.trim() } });
}

export async function listPasskeys(signal?: AbortSignal): Promise<readonly Passkey[]> {
  return rowsOf(await getJson<Page<Passkey> | readonly Passkey[]>("/auth/passkeys", undefined, signal));
}

/** Renames a passkey. (confirm: doc 07 §5.1 asks for rename; doc 06 lists no rename endpoint) */
export function renamePasskey(id: string, deviceName: string): Promise<Passkey> {
  return call<Passkey>("PATCH", `/auth/passkeys/${encodeURIComponent(id)}`, { body: { device_name: deviceName.trim() } });
}

export function revokePasskey(id: string): Promise<void> {
  return call<void>("DELETE", `/auth/passkeys/${encodeURIComponent(id)}`);
}

export function startOauthLink(provider: string): Promise<{ authorization_url: string }> {
  return call<{ authorization_url: string }>("POST", `/auth/oauth/${encodeURIComponent(provider)}/link`, { body: {} });
}

export function unlinkOauth(provider: string): Promise<void> {
  return call<void>("DELETE", `/auth/oauth/${encodeURIComponent(provider)}`);
}

export function enrolTotp(): Promise<{ otpauth_uri: string }> {
  return call<{ otpauth_uri: string }>("POST", "/auth/totp/enrol", { body: {} });
}

/** Confirms a TOTP enrolment, or gives TOTP as the second factor. */
export function verifyTotp(code: string): Promise<SessionResult> {
  return call<SessionResult>("POST", "/auth/totp/verify", { body: { code: code.trim() } });
}

export function removeTotp(): Promise<void> {
  return call<void>("DELETE", "/auth/totp");
}

export async function regenerateRecoveryCodes(): Promise<readonly string[]> {
  const answer = await call<{ codes?: readonly string[] } | readonly string[]>("POST", "/auth/recovery-codes", { body: {} });
  return Array.isArray(answer) ? answer : ((answer as { codes?: readonly string[] }).codes ?? []);
}

export function verifyRecoveryCode(code: string): Promise<SessionResult> {
  return call<SessionResult>("POST", "/auth/recovery-codes/verify", { body: { code: code.trim() } });
}

// Sessions and step-up

export async function listSessions(signal?: AbortSignal): Promise<readonly SessionRow[]> {
  type Answer = Omit<SessionRow, "id"> & { readonly session_id: string };
  return rowsOf(await getJson<Page<Answer>>("/auth/sessions", undefined, signal)).map(({ session_id: id, ...session }) => ({ id, ...session }));
}

export function revokeSession(id: string): Promise<void> {
  return call<void>("DELETE", `/auth/sessions/${encodeURIComponent(id)}`);
}

export function requestStepUp(action: string, method: "otp_sms" | "otp_whatsapp"): Promise<Challenge> {
  return call<Challenge>("POST", "/auth/step-up/request", { body: { action, method } });
}

export function verifyStepUp(
  action: string,
  method: StepUpMethod,
  proof: { code: string; challengeId?: string } | { assertion: Json },
): Promise<{ step_up_until?: string }> {
  const body =
    "assertion" in proof
      ? { action, method, assertion: proof.assertion }
      : { action, method, code: proof.code.trim(), ...(proof.challengeId === undefined ? {} : { challenge_id: proof.challengeId }) };
  return call<{ step_up_until?: string }>("POST", "/auth/step-up/verify", { body });
}

/** When a resend is allowed (ms since epoch) from a challenge's `resend_after`. */
export function resendAt(challenge: Challenge, now = Date.now()): number | undefined {
  const value = challenge.resend_after;
  if (typeof value === "number") return now + value * 1000;
  if (typeof value === "string") {
    const at = Date.parse(value);
    return Number.isNaN(at) ? undefined : at;
  }
  return undefined;
}
