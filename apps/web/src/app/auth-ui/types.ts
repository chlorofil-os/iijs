// WEB-06 auth-ui (specs/19 "## WEB-06"): the wire shapes of the auth and profile endpoints of
// doc 06 §2. The contract (contract-domain/openapi.yaml) has no auth operation yet, so they are
// read from doc 06 here *(confirm: replace with DT-01 aliases once the contract has them)*.

/** A sign-in method (specs/19 WEB-06 LLD). */
export type Method = "otp_sms" | "otp_whatsapp" | "otp_email" | "magic_link" | "passkey" | "oauth";

/** The OTP channels of `POST /auth/otp/request`. */
export type OtpChannel = "sms" | "whatsapp" | "email";

/** `202` of a challenge request (OTP, invite, step-up OTP). */
export interface Challenge {
  readonly challenge_id: string;
  /** Seconds until a resend is allowed, or an ISO time *(confirm: doc 06 names the member only)*. */
  readonly resend_after?: number | string;
  /** The recorded mobile, masked, of an invite *(confirm: not in doc 06)*. */
  readonly mobile_hint?: string;
}

/** What a successful sign-in answers to a cookie client (doc 06 §2; the session itself is the cookie). */
export interface SessionResult {
  readonly auth_level?: number;
  readonly second_factor_required?: boolean;
  readonly is_new?: boolean;
}

/** The effective auth policy in `/me` *(confirm: doc 06 names "effective auth policy" without fields)*. */
export interface EffectivePolicy {
  readonly methods?: readonly Method[];
  readonly recommended_methods?: readonly Method[];
  readonly is_multi_factor_required?: boolean;
  /** Methods a step-up may use: `passkey`, `totp`, `otp_sms`, `otp_whatsapp`. */
  readonly step_up_methods?: readonly string[];
}

/** A linked sign-in account. */
export interface LinkedAccount {
  readonly provider: string;
  readonly email?: string;
  readonly linked_at?: string;
}

/** The enrolled factors in `/me` *(confirm: fields)*. */
export interface Factors {
  readonly passkeys?: number;
  readonly totp?: boolean;
  readonly recovery_codes_left?: number;
  readonly linked_accounts?: readonly LinkedAccount[];
}

/** `GET /me`. */
export interface Me {
  readonly id: string;
  readonly full_name?: string;
  readonly organisation_name?: string;
  readonly user_id: string;
  readonly partner_id?: string | null;
  readonly auth_level?: 1 | 2;
  readonly roles: readonly string[];
  readonly auth_policy?: EffectivePolicy;
  readonly factors?: Factors;
}

/** A row of `GET /auth/passkeys` (never keys). */
export interface Passkey {
  readonly id: string;
  readonly device_name: string;
  readonly created_at: string;
  readonly last_used_at?: string | null;
}

/** A row of `GET /auth/sessions`. */
export interface SessionRow {
  readonly id: string;
  readonly device_label?: string;
  readonly user_agent?: string;
  readonly ip?: string;
  readonly created_at: string;
  readonly last_seen_at?: string;
  readonly idle_expires_at?: string;
  readonly absolute_expires_at?: string;
  readonly current?: boolean;
}

/** The step-up methods (doc 06 §2 `/auth/step-up/verify`); never the e-mail code. */
export type StepUpMethod = "passkey" | "totp" | "otp_sms" | "otp_whatsapp";
