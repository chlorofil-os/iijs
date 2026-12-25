// AP-13 notify, email templates (specs/16 "## AP-13", files `notify/templates/`). Content is code,
// versioned with the app; the provider choice and provider-side template ids are settings.
// Variables are `{{name}}`; every variable is HTML-escaped in the HTML part. A template whose
// variable is not supplied is not sent (NotifyError `template_missing`).
//
// Rules (behaviour 6): a message carries no credential or secret except the OTP message itself;
// links are app links (magic link, invite, share), never a signed storage URL.
// (confirm: wording of every template; English only until locales are activated)
import { NotifyError } from "../types.js";
import type { EmailTemplate } from "../types.js";

interface TemplateSource {
  subject: string;
  /** Plain text; blank lines separate paragraphs in the HTML part. */
  text: string;
}

const SOURCES = {
  otp: {
    subject: "Your {{site_name}} sign-in code",
    text: "Your sign-in code is {{code}}.\n\nIt expires in {{minutes}} minutes. Do not share this code with anyone.",
  },
  magic_link: {
    subject: "Sign in to {{site_name}}",
    text: "Open this link to sign in:\n{{url}}\n\nThe link expires in {{minutes}} minutes and works once. If you did not ask for it, ignore this email.",
  },
  invite: {
    subject: "You are invited to {{site_name}}",
    text: "You have been invited to {{site_name}}. Accept the invitation here:\n{{url}}\n\nThe invitation expires in {{days}} days.",
  },
  quote_share: {
    subject: "A motor insurance quote from {{site_name}}",
    text: "A quote has been shared with you. Open it here:\n{{url}}\n\nThe link works until {{until}}.",
  },
  policy_booked: {
    subject: "Policy booked on {{site_name}}",
    text: "Policy {{policy_reference}} has been booked.",
  },
  payout_paid: {
    subject: "Payout paid",
    text: "Your payout {{batch_reference}} of Rs. {{amount}} has been paid. Your statement is available on {{site_name}}.",
  },
  payout_reversed: {
    subject: "Payout reversed",
    text: "Your payout {{batch_reference}} has been reversed. Please contact {{site_name}} support.",
  },
  partner_status_changed: {
    subject: "Your account status changed",
    text: "Your partner account on {{site_name}} is now {{status}}.",
  },
  partner_kyc_verified: {
    subject: "KYC verified",
    text: "Your KYC documents on {{site_name}} have been verified.",
  },
  partner_kyc_withdrawn: {
    subject: "KYC needs a new check",
    text: "Your {{proofs}} on {{site_name}} is no longer verified: a detail changed or the document expired. Send a current document to {{site_name}} to have it checked again.",
  },
  commission_no_rule: {
    subject: "Commission without a rule",
    text: "A policy was booked for which no commission rule matched ({{policy_reference}}). Review it in {{site_name}}.",
  },
  renewal_reminder: {
    subject: "Policy renewal due",
    text: "Policy {{policy_reference}} is due for renewal on {{due_on}}.",
  },
  licence_expiring: {
    subject: "Your licence expires soon",
    text: "Your licence on {{site_name}} expires in {{days}} days. Send the renewed licence to {{site_name}} to keep your authority to solicit.",
  },
  factor_added: {
    subject: "Your {{site_name}} sign-in settings changed",
    text: "Added to your account: {{factor}}.\n\nIf this was not you, contact {{site_name}} support now.",
  },
  factor_removed: {
    subject: "Your {{site_name}} sign-in settings changed",
    text: "Removed from your account: {{factor}}.\n\nIf this was not you, contact {{site_name}} support now.",
  },
} as const satisfies Record<string, TemplateSource>;

export type EmailTemplateKind = keyof typeof SOURCES;

export const EMAIL_TEMPLATE_KINDS = Object.freeze(Object.keys(SOURCES) as EmailTemplateKind[]);

export function isEmailTemplateKind(value: string): value is EmailTemplateKind {
  return Object.hasOwn(SOURCES, value);
}

const VARIABLE = /\{\{([a-z_]+)\}\}/g;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
}

function fill(source: string, vars: Readonly<Record<string, string>>, encode: (value: string) => string, kind: string): string {
  return source.replace(VARIABLE, (_match, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new NotifyError("template_missing", `template ${kind}: variable ${name} not supplied`);
    return encode(value);
  });
}

/** The variables a template needs. */
export function variablesOf(kind: EmailTemplateKind): string[] {
  const { subject, text } = SOURCES[kind];
  return [...new Set([...`${subject}\n${text}`.matchAll(VARIABLE)].map((match) => match[1] ?? ""))];
}

/** Renders a template; header injection is impossible: line breaks are removed from the subject. */
export function renderEmail(kind: EmailTemplateKind, vars: Readonly<Record<string, string>>): EmailTemplate {
  const source: TemplateSource = SOURCES[kind];
  const subject = fill(source.subject, vars, (value) => value, kind).replace(/[\r\n]+/g, " ").trim();
  const text = fill(source.text, vars, (value) => value, kind);
  const paragraphs = fill(source.text, vars, escapeHtml, kind)
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head><body style="font-family:sans-serif;line-height:1.5">${paragraphs}</body></html>`;
  return { kind, subject, text, html };
}
