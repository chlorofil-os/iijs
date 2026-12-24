// AP-13 notify, provider interfaces (specs/16 "## AP-13" LLD). Each channel has one interface;
// the default adapters are MSG91 (SMS and WhatsApp), AWS SES or SMTP (email), and the console
// adapters for development. Others swap in behind the same interfaces.

/** What a provider answers for an accepted message. Never the target or the content. */
export interface ProviderRef {
  provider: string;
  /** The provider's message or request id, when it returns one. */
  messageId?: string;
}

/** A rendered email. */
export interface EmailTemplate {
  /** The template kind, for logs (`otp`, `invite`, …). */
  kind: string;
  subject: string;
  text: string;
  html: string;
}

export interface OtpProvider {
  /** A DLT-registered content template; `vars` are its tagged variables. */
  sendSms(toE164: string, templateId: string, vars: Record<string, string>): Promise<ProviderRef>;
}

export interface WhatsAppProvider {
  /** An authentication template: the body is fixed by the platform, only the code is supplied. */
  sendAuthCode(toE164: string, code: string): Promise<ProviderRef>;
}

export interface EmailProvider {
  send(to: string, template: EmailTemplate, vars: Record<string, string>): Promise<ProviderRef>;
}

export type NotifyErrorKind =
  | "invalid_target"
  | "provider_not_configured"
  | "template_missing"
  | "email_otp_disabled"
  | "channel_unsupported"
  | "link_not_allowed"
  | "provider_failed";

/**
 * A send that did not happen. The caller of an OTP send still answers uniformly (LLD "Errors");
 * `message` never holds the target, the code or a provider's response body.
 */
export class NotifyError extends Error {
  readonly kind: NotifyErrorKind;

  constructor(kind: NotifyErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "NotifyError";
    this.kind = kind;
  }
}

const E164 = /^\+[1-9][0-9]{6,14}$/;
const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

export function checkE164(value: string): void {
  if (!E164.test(value)) throw new NotifyError("invalid_target", "target is not an E.164 number");
}

export function checkEmail(value: string): void {
  if (value.length > 254 || !EMAIL.test(value)) throw new NotifyError("invalid_target", "target is not an email address");
}

/** A target for a log line: the last two characters only (behaviour 6). */
export function maskTarget(value: string): string {
  return value.length <= 2 ? "**" : `${"*".repeat(Math.min(8, value.length - 2))}${value.slice(-2)}`;
}
