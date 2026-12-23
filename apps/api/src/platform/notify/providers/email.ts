// AP-13 notify, the email adapters (specs/16 "## AP-13", behaviour 1): SMTP (nodemailer) and AWS
// SES v2 (`ap-south-1` by default deployment, region from AP-01). The sender address is a
// setting (`notifications.email_provider.sender`). Both answer only a message id; the target and
// the content are never logged by this module.
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import nodemailer from "nodemailer";
import type { Secret } from "../../config/index.js";
import { NotifyError, checkEmail } from "../types.js";
import type { EmailProvider } from "../types.js";

/** SMTP over the AP-01 `SMTP_URL` (smtp:// or smtps://, credentials inside). */
export function smtpEmailProvider(url: Secret, sender: string): EmailProvider {
  // Timeouts are the library defaults unless the URL sets them (`?connectionTimeout=`). (confirm)
  const transport = nodemailer.createTransport(url.reveal());
  return {
    async send(to, template) {
      checkEmail(to);
      try {
        const info = (await transport.sendMail({ from: sender, to, subject: template.subject, text: template.text, html: template.html })) as {
          messageId?: string;
        };
        return { provider: "smtp", ...(info.messageId === undefined ? {} : { messageId: info.messageId }) };
      } catch (error) {
        throw new NotifyError("provider_failed", "smtp send failed", { cause: error });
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
