// AP-13 notify: public interface (specs/16 "## AP-13"). Delivers OTPs and notifications through
// replaceable providers.
//
//  - Provider choice and template ids come from platform.settings (AP-11); credentials, DLT ids
//    and WABA ids from AP-01 config (behaviour 1). The provider named in the setting must be the
//    driver AP-01 holds credentials for; otherwise the send is refused (`provider_not_configured`).
//  - OTP sends are synchronous to the request with a short timeout, so the code leaves before the
//    `202` (behaviour 5; confirm: or enqueue with high priority). A failure is metered and thrown
//    as NotifyError; the challenge route still answers uniformly.
//  - Other notifications are AP-08 jobs (`notify.deliver`) with retry and dead letter. The job
//    carries a user id, a template kind and non-PII variables only; the contact is resolved in
//    the worker through the `ContactResolver` port (IAM-01, wired by AP-00).
//  - Domain events of doc 14 §5 are turned into notifications by the owning units through
//    `onEvent` (they know who the recipient is); this unit only delivers.
//  - The in-app channel is the port `InAppChannel` (doc 14 §6), WS-05's inbox, registered by
//    AP-00: the job hands it every notification for an active user, beside its email or SMS and
//    before them, with the first paragraph of the rendered email as its text. Every run of one
//    job hands the same message (`jobId`, `queuedAt`), which the channel writes once. Kinds that
//    carry a code or a link of their own (`NOT_IN_APP`) never go in-app.
//  - The target and the code are never logged; targets are masked (behaviour 6).
//
// Built by AP-00 (`createNotify`), like AP-08. (confirm: factory shape)
import { z } from "zod";
import type { Config } from "../config/index.js";
import type { Db } from "../db/index.js";
import type { DomainEventName, EventOf, Events } from "../events/index.js";
import { DEFAULT_RETRY, deadLetterOf } from "../jobs/index.js";
import type { JobContext, Jobs, QueueDef } from "../jobs/index.js";
import { logger as rootLogger, metrics } from "../observability/index.js";
import type { Logger } from "../observability/index.js";
import { appConfig, emailOtpEnabled, emailProvider, otpProvider } from "../settings/index.js";
import type { Settings } from "../settings/index.js";
import { consoleEmailProvider, consoleOtpProvider } from "./providers/console.js";
import { sesEmailProvider, smtpEmailProvider } from "./providers/email.js";
import { msg91SmsProvider, msg91WhatsAppProvider } from "./providers/msg91.js";
import { checkSmsLinks } from "./links.js";
import { isEmailTemplateKind, renderEmail } from "./templates/index.js";
import type { EmailTemplateKind } from "./templates/index.js";
import { NotifyError, checkE164, checkEmail, maskTarget } from "./types.js";
import type { EmailProvider, OtpProvider, ProviderRef, WhatsAppProvider } from "./types.js";

export { EMAIL_TEMPLATE_KINDS, isEmailTemplateKind, renderEmail, variablesOf } from "./templates/index.js";
export type { EmailTemplateKind } from "./templates/index.js";
export { NotifyError, maskTarget } from "./types.js";
export type { EmailProvider, EmailTemplate, NotifyErrorKind, OtpProvider, ProviderRef, WhatsAppProvider } from "./types.js";

export type OtpChannel = "sms" | "whatsapp" | "email";

/** Lifetime of an OTP shown in messages (doc 08: 5 minutes; IAM-05 owns the real expiry). */
export const OTP_MINUTES = 5;

/** Timeout of a synchronous provider call. (confirm) */
const SEND_TIMEOUT_MS = 5_000;

/** Settings template ids (`notifications.otp_provider.templates`). (confirm: names) */
const SMS_OTP_TEMPLATE = "sms_otp";
const WHATSAPP_OTP_TEMPLATE = "whatsapp_otp";
/** SMS template of a notification kind: `sms_<kind>`. */
const smsTemplateOf = (kind: string): string => `sms_${kind}`;

/** The contact of a user, read by IAM-01 in the worker. Never put into a job payload. */
export interface Contact {
  email?: string;
  mobileE164?: string;
}

/** Port: IAM-01 resolves a user id to its verified contact. */
export type ContactResolver = (userId: string) => Promise<Contact | null>;

export type InAppLevel = "info" | "success" | "warning";

/** What a queued notification reads as in the app. No contact and no variable beyond those of its text. */
export interface InAppMessage {
  userId: string;
  kind: EmailTemplateKind;
  level: InAppLevel;
  /** The first paragraph of the rendered email text. */
  text: string;
  /** The `notify.deliver` job: every run of one job hands the same message. */
  jobId: string;
  /** When that job was queued (ISO 8601 UTC), the same on every run of it. */
  queuedAt: string;
}

/**
 * Port (doc 14 §6): the in-app channel, WS-05's inbox, registered by AP-00. Called in the worker as `system`, in a
 * transaction of the job; it writes one notification per job however often the job runs, and nothing for a user it
 * cannot place.
 */
export type InAppChannel = (trx: Db, message: InAppMessage) => Promise<void>;

/** The level a kind is shown at in the app; `info` when not listed. (confirm) */
const IN_APP_LEVELS: Partial<Record<EmailTemplateKind, InAppLevel>> = {
  payout_paid: "success",
  partner_kyc_verified: "success",
  payout_reversed: "warning",
  partner_kyc_withdrawn: "warning",
  commission_no_rule: "warning",
  licence_expiring: "warning",
  factor_added: "warning",
  factor_removed: "warning",
};

/**
 * Kinds that never go in-app: a code or a sign-in link (doc 07 §7, WS-05 behaviour 5), an invitation to someone not
 * yet signed in, and a quote shared with someone outside the app.
 */
export const NOT_IN_APP: ReadonlySet<EmailTemplateKind> = new Set<EmailTemplateKind>(["otp", "magic_link", "invite", "quote_share"]);

/** The first paragraph of a rendered text (blank lines separate paragraphs). */
function firstParagraph(text: string): string {
  return (text.split("\n\n")[0] ?? "").trim();
}

/** A notification to one user (job payload: ids and non-PII facts only, AP-08 behaviour 2). */
export interface NotifyMessage {
  userId: string;
  kind: EmailTemplateKind;
  /** `email` by default; `sms` needs a DLT template `sms_<kind>` in the settings. */
  channel?: "email" | "sms";
  /** Template variables: references, amounts, dates, links; never a name, number or address. */
  vars?: Record<string, string>;
}

export interface Notify {
  /** Sends an OTP now (behaviour 5). Throws NotifyError; never logs the target or the code. */
  sendOtp(channel: OtpChannel, target: string, code: string): Promise<void>;
  /** Sends a templated email now (magic link, invite, quote share). */
  sendEmail(to: string, kind: EmailTemplateKind, vars: Record<string, string>): Promise<ProviderRef>;
  /** Queues a notification; with `trx` it exists only if the caller commits. */
  notify(trx: Db | null, message: NotifyMessage): Promise<void>;
  /**
   * Turns a domain event into notifications (doc 14 §5 rows with AP-13). Called by AP-00 while
   * the units are built, before jobs.start(). `toMessages` runs in the worker as `system`.
   */
  onEvent<N extends DomainEventName>(name: N, toMessages: (event: EventOf<N>, ctx: JobContext) => Promise<NotifyMessage[]>): void;
  /** Registers IAM-01's contact lookup. Once. */
  registerContactResolver(resolver: ContactResolver): void;
  /** Registers the in-app channel (WS-05), which gets every queued notification beside its email or SMS. Once. */
  registerInApp(channel: InAppChannel): void;
}

export interface NotifyDeps {
  config: Config;
  settings: Settings;
  jobs: Jobs;
  events: Events;
  log?: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const messageSchema = z
  .object({
    userId: z.string().regex(UUID),
    kind: z.string().refine(isEmailTemplateKind),
    channel: z.enum(["email", "sms"]).optional(),
    vars: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), z.string().max(500)).optional(),
  })
  .strict()
  .refine((message) => Object.keys(message.vars ?? {}).length <= 20) as unknown as z.ZodType<NotifyMessage>;

export function createNotify(deps: NotifyDeps): Notify {
  const { config, settings, jobs, events } = deps;
  const log = (deps.log ?? rootLogger).child({ unit: "notify" });
  const revealCodes = config.env === "development";
  let contacts: ContactResolver | undefined;
  let inApp: InAppChannel | undefined;
  const eventHandlers = new Set<DomainEventName>();

  // ---- provider selection (behaviour 1)

  function smsProvider(selected: string): OtpProvider {
    const otp = config.notify.otp;
    if (selected !== otp.driver) throw new NotifyError("provider_not_configured", `otp provider ${selected} has no credentials (driver ${otp.driver})`);
    if (otp.driver === "console") return consoleOtpProvider({ log, revealCodes });
    return msg91SmsProvider(otp, SEND_TIMEOUT_MS);
  }

  function whatsappProvider(selected: string, sender: string | undefined, templateName: string, languageCode: string): WhatsAppProvider {
    const otp = config.notify.otp;
    if (selected !== otp.driver) throw new NotifyError("provider_not_configured", `otp provider ${selected} has no credentials (driver ${otp.driver})`);
    if (otp.driver === "console") return consoleOtpProvider({ log, revealCodes });
    if (sender === undefined) throw new NotifyError("provider_not_configured", "whatsapp sender number is not set");
    return msg91WhatsAppProvider(otp, { integratedNumber: sender, templateName, languageCode }, SEND_TIMEOUT_MS);
  }

  let cachedEmail: { key: string; provider: EmailProvider } | undefined;
  async function mailer(): Promise<EmailProvider> {
    const selection = await settings.getSetting(emailProvider);
    const email = config.notify.email;
    if (selection.provider !== email.driver) {
      throw new NotifyError("provider_not_configured", `email provider ${selection.provider} has no credentials (driver ${email.driver})`);
    }
    if (email.driver === "console") return consoleEmailProvider({ log, revealCodes });
    const sender = selection.sender;
    if (sender === undefined) throw new NotifyError("provider_not_configured", "email sender address is not set");
    // One transport per (driver, sender), rebuilt when the sender setting changes.
    const key = `${email.driver}\u0000${sender}`;
    if (cachedEmail?.key !== key) {
      const provider = email.driver === "smtp" ? smtpEmailProvider(email.url, sender, SEND_TIMEOUT_MS) : sesEmailProvider(email.region, sender, SEND_TIMEOUT_MS);
      cachedEmail = { key, provider };
    }
    return cachedEmail.provider;
  }

  async function withSiteName(vars: Record<string, string>): Promise<Record<string, string>> {
    if (vars["site_name"] !== undefined) return vars;
    const branding = await settings.getSetting(appConfig);
    return { ...vars, site_name: branding.site_name };
  }

  async function sendEmail(to: string, kind: EmailTemplateKind, vars: Record<string, string>): Promise<ProviderRef> {
    checkEmail(to);
    const allVars = await withSiteName(vars);
    const template = renderEmail(kind, allVars);
    const provider = await mailer();
    return provider.send(to, template, allVars);
  }

  // ---- OTP (behaviours 2 to 5)

  async function sendOtp(channel: OtpChannel, target: string, code: string): Promise<void> {
    if (!/^[0-9]{4,8}$/.test(code)) throw new NotifyError("provider_failed", "otp code must be digits");
    try {
      if (channel === "email") {
        // OQ-38: off unless enabled; primary sign-in only (IAM-05 decides the purpose).
        if (!(await settings.getSetting(emailOtpEnabled))) throw new NotifyError("email_otp_disabled", "email OTP is disabled");
        await sendEmail(target, "otp", { code, minutes: String(OTP_MINUTES) });
      } else {
        checkE164(target);
        const selection = await settings.getSetting(otpProvider);
        if (channel === "sms") {
          const templateId = selection.templates[SMS_OTP_TEMPLATE];
          if (templateId === undefined && selection.provider !== "console") {
            throw new NotifyError("template_missing", `setting template ${SMS_OTP_TEMPLATE} is not set`);
          }
          await smsProvider(selection.provider).sendSms(target, templateId ?? SMS_OTP_TEMPLATE, { otp: code });
        } else {
          const templateName = selection.templates[WHATSAPP_OTP_TEMPLATE];
          if (templateName === undefined && selection.provider !== "console") {
            throw new NotifyError("template_missing", `setting template ${WHATSAPP_OTP_TEMPLATE} is not set`);
          }
          // (confirm: template language; authentication templates are approved per language)
          await whatsappProvider(selection.provider, selection.sender, templateName ?? WHATSAPP_OTP_TEMPLATE, "en").sendAuthCode(target, code);
        }
      }
      metrics.countOtp("sent");
      log.info("otp sent", { channel, to: maskTarget(target) });
    } catch (error) {
      metrics.countOtp("failed");
      // Alerting reads this line (LLD "Errors": metered and alerted).
      log.error("otp send failed", { channel, to: maskTarget(target), error_kind: error instanceof NotifyError ? error.kind : "unexpected" });
      throw error instanceof NotifyError ? error : new NotifyError("provider_failed", "otp send failed", { cause: error });
    }
  }

  // ---- queued notifications

  /**
   * Hands the in-app copy to the channel, in a transaction of its own that commits before the email or SMS is sent:
   * a failed send retries the job, which hands the same message again and the channel adds nothing. A template the
   * variables do not fill gives no in-app copy; the send then decides the job's fate.
   */
  async function handInApp(channel: InAppChannel, message: NotifyMessage, vars: Record<string, string>, ctx: JobContext): Promise<void> {
    if (NOT_IN_APP.has(message.kind)) return;
    let text: string;
    try {
      text = firstParagraph(renderEmail(message.kind, await withSiteName(vars)).text);
    } catch (error) {
      if (!(error instanceof NotifyError)) throw error;
      ctx.logger.warn("in-app copy skipped: the template was not rendered", { kind: message.kind, error_kind: error.kind });
      return;
    }
    if (text === "") return;
    const queuedAt = (ctx.createdAt ?? new Date()).toISOString();
    const inAppMessage: InAppMessage = { userId: message.userId, kind: message.kind, level: IN_APP_LEVELS[message.kind] ?? "info", text, jobId: ctx.jobId, queuedAt };
    await ctx.withTransaction((trx) => channel(trx, inAppMessage));
  }

  async function deliver(message: NotifyMessage, ctx: JobContext): Promise<void> {
    if (contacts === undefined) {
      // No IAM-01 yet: nothing can be addressed. Completed, not retried. (confirm: interim)
      ctx.logger.warn("notification dropped: no contact resolver is registered", { kind: message.kind });
      return;
    }
    const contact = await contacts(message.userId);
    const channel = message.channel ?? "email";
    const vars = message.vars ?? {};
    // A user the resolver does not know as active gets no in-app copy either.
    if (inApp !== undefined && contact !== null) await handInApp(inApp, message, vars, ctx);
    if (channel === "email") {
      if (contact?.email === undefined) {
        ctx.logger.info("notification skipped: user has no verified email", { kind: message.kind });
        return;
      }
      await sendEmail(contact.email, message.kind, vars);
    } else {
      if (contact?.mobileE164 === undefined) {
        ctx.logger.info("notification skipped: user has no verified mobile", { kind: message.kind });
        return;
      }
      const selection = await settings.getSetting(otpProvider);
      const templateId = selection.templates[smsTemplateOf(message.kind)];
      if (templateId === undefined && selection.provider !== "console") {
        throw new NotifyError("template_missing", `setting template ${smsTemplateOf(message.kind)} is not set`);
      }
      // Behaviour 2: checked again here, as the job may predate a change of the public origin.
      checkSmsLinks(vars, config.http.publicOrigin);
      await smsProvider(selection.provider).sendSms(contact.mobileE164, templateId ?? smsTemplateOf(message.kind), await withSiteName(vars));
    }
    ctx.logger.info("notification sent", { kind: message.kind, channel });
  }

  const deliverQueue: QueueDef<NotifyMessage> = jobs.defineQueue<NotifyMessage>({
    name: "notify.deliver",
    schema: messageSchema,
    retryLimit: DEFAULT_RETRY.retryLimit,
    retryBackoff: true,
    deadLetter: deadLetterOf("notify.deliver"),
    handler: deliver,
  });

  async function notify(trx: Db | null, message: NotifyMessage): Promise<void> {
    // Behaviour 2: an SMS link off the whitelisted domain is refused before it is queued.
    if (message.channel === "sms") checkSmsLinks(message.vars ?? {}, config.http.publicOrigin);
    await jobs.enqueue(trx, deliverQueue, message);
  }

  return {
    sendOtp,
    sendEmail,
    notify,

    onEvent(name, toMessages) {
      if (eventHandlers.has(name)) throw new NotifyError("channel_unsupported", `notifications for ${name} are registered twice`);
      eventHandlers.add(name);
      events.subscribe(name, "AP-13.notify", async (event, _eventId, ctx) => {
        const messages = await toMessages(event, ctx);
        if (messages.length === 0) return;
        // One job per message, in one transaction: a retry of this handler re-enqueues all of
        // them, which deliver tolerates (at-least-once, AP-16 behaviour 4).
        await ctx.withTransaction(async (trx) => {
          for (const message of messages) await notify(trx, message);
        });
      });
    },

    registerContactResolver(resolver) {
      if (contacts !== undefined) throw new NotifyError("provider_not_configured", "a contact resolver is already registered");
      contacts = resolver;
    },

    registerInApp(channel) {
      if (inApp !== undefined) throw new NotifyError("provider_not_configured", "an in-app channel is already registered");
      inApp = channel;
    },
  };
}
