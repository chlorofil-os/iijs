// AP-13 notify, console adapters (AP-01 drivers `OTP_DRIVER=console`, `EMAIL_DRIVER=console`): the
// development stand-ins for MSG91 and SES/SMTP. They log a masked target and the template, never
// the content. In development only, the content is also written to standard output, past the logger
// whose masking would redact it, so a developer can sign in without a provider (confirm).
import { randomUUID } from "node:crypto";
import type { Logger } from "../../observability/index.js";
import { maskTarget } from "../types.js";
import type { EmailProvider, OtpProvider, ProviderRef, WhatsAppProvider } from "../types.js";

export interface ConsoleOptions {
  log: Logger;
  /** True only with NODE_ENV=development. */
  revealCodes: boolean;
}

/** Development only: shows the message a provider would have delivered. */
function reveal(options: ConsoleOptions, to: string, content: string): void {
  if (options.revealCodes) process.stdout.write(`[development message to ${maskTarget(to)}] ${content}\n`);
}

function ref(): ProviderRef {
  return { provider: "console", messageId: randomUUID() };
}

export function consoleOtpProvider(options: ConsoleOptions): OtpProvider & WhatsAppProvider {
  return {
    async sendSms(toE164, templateId, vars) {
      const sent = ref();
      options.log.info("console sms", {
        to: maskTarget(toE164),
        template_id: templateId,
        variables: Object.keys(vars),
        message_id: sent.messageId,
      });
      reveal(options, toE164, JSON.stringify(vars));
      return sent;
    },
    async sendAuthCode(toE164, code) {
      const sent = ref();
      options.log.info("console whatsapp authentication code", {
        to: maskTarget(toE164),
        message_id: sent.messageId,
      });
      reveal(options, toE164, JSON.stringify({ otp: code }));
      return sent;
    },
  };
}

export function consoleEmailProvider(options: ConsoleOptions): EmailProvider {
  return {
    async send(to, template, vars) {
      const sent = ref();
      options.log.info("console email", {
        to: maskTarget(to),
        template: template.kind,
        variables: Object.keys(vars),
        message_id: sent.messageId,
      });
      reveal(options, to, template.text);
      return sent;
    },
  };
}
