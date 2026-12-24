// AP-13 notify, the email adapters (specs/16 "## AP-13", behaviour 1): SMTP (nodemailer) and AWS
// SES v2 (`ap-south-1` by default deployment, region from AP-01). The sender address is a
// setting (`notifications.email_provider.sender`). Both answer only a message id; the target and
// the content are never logged by this module.
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import nodemailer from "nodemailer";
import type { Secret } from "../../config/index.js";
import { NotifyError, checkEmail } from "../types.js";
import type { EmailProvider } from "../types.js";

/**
 * The transport options of an AP-01 `SMTP_URL`. Built here, not by nodemailer from the URL, so that
 * no query parameter of the URL can lower them:
 *  - behaviour 7: `smtps://` is TLS from the first byte; `smtp://` must upgrade with STARTTLS
 *    (`requireTLS`), so a server that does not offer it, or a stripped capability, fails the send
 *    before AUTH; certificates are verified, TLS 1.2 at least;
 *  - behaviour 5: connection, greeting and socket timeouts are the short send timeout, and the
 *    whole send has the same deadline (see `send`).
 * Query parameters of the URL are ignored. (confirm)
 */
export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  ignoreTLS: false;
  tls: { rejectUnauthorized: true; minVersion: "TLSv1.2" };
  auth?: { user: string; pass: string };
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  dnsTimeout: number;
}

export function smtpTransportOptions(url: Secret, timeoutMs: number): SmtpTransportOptions {
  const parsed = new URL(url.reveal());
  const implicitTls = parsed.protocol === "smtps:";
  if (!implicitTls && parsed.protocol !== "smtp:") throw new NotifyError("provider_not_configured", "SMTP_URL is not smtp:// or smtps://");
  const user = decodeURIComponent(parsed.username);
  return {
    host: parsed.hostname,
    port: parsed.port === "" ? (implicitTls ? 465 : 587) : Number(parsed.port),
    secure: implicitTls,
    requireTLS: !implicitTls,
    ignoreTLS: false,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    ...(user === "" ? {} : { auth: { user, pass: decodeURIComponent(parsed.password) } }),
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    dnsTimeout: timeoutMs,
  };
}

/** SMTP over the AP-01 `SMTP_URL` (smtp:// or smtps://, credentials inside). */
export function smtpEmailProvider(url: Secret, sender: string, timeoutMs: number): EmailProvider {
  const transport = nodemailer.createTransport(smtpTransportOptions(url, timeoutMs));
  return {
    async send(to, template) {
      checkEmail(to);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`smtp send exceeded ${String(timeoutMs)} ms`)), timeoutMs);
      });
      try {
        const info = (await Promise.race([
          transport.sendMail({ from: sender, to, subject: template.subject, text: template.text, html: template.html }),
          deadline,
        ])) as { messageId?: string };
        return { provider: "smtp", ...(info.messageId === undefined ? {} : { messageId: info.messageId }) };
      } catch (error) {
        throw new NotifyError("provider_failed", "smtp send failed", { cause: error });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** AWS SES v2. Credentials come from the runtime's AWS credential chain (instance role). (confirm) */
export function sesEmailProvider(region: string, sender: string, timeoutMs: number): EmailProvider {
  const client = new SESv2Client({ region, requestHandler: { requestTimeout: timeoutMs, connectionTimeout: timeoutMs } });
  return {
    async send(to, template) {
      checkEmail(to);
      try {
        const result = await client.send(
          new SendEmailCommand({
            FromEmailAddress: sender,
            Destination: { ToAddresses: [to] },
            Content: {
              Simple: {
                Subject: { Data: template.subject, Charset: "UTF-8" },
                Body: { Text: { Data: template.text, Charset: "UTF-8" }, Html: { Data: template.html, Charset: "UTF-8" } },
              },
            },
          }),
        );
        return { provider: "ses", ...(result.MessageId === undefined ? {} : { messageId: result.MessageId }) };
      } catch (error) {
        throw new NotifyError("provider_failed", "ses send failed", { cause: error });
      }
    },
  };
}
