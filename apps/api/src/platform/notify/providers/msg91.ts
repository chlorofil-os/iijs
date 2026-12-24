// AP-13 notify, the MSG91 adapter (specs/16 "## AP-13", behaviours 1 to 3, 7): SMS through a
// DLT-registered flow template, WhatsApp OTP through an authentication template. HTTPS with the
// account's auth key; the key, the DLT entity id and the WABA id come from AP-01 config, the
// template ids and the WhatsApp sender number from AP-11 settings.
//
// (confirm: endpoints and payload shapes against the MSG91 account's API version before go-live;
// they follow MSG91's public v5 "flow" and WhatsApp outbound APIs as documented in 2026)
import type { Secret } from "../../config/index.js";
import { NotifyError, checkE164 } from "../types.js";
import type { OtpProvider, ProviderRef, WhatsAppProvider } from "../types.js";

const SMS_FLOW_URL = "https://control.msg91.com/api/v5/flow";
const WHATSAPP_URL = "https://control.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/";

export interface Msg91Credentials {
  authKey: Secret;
  dltEntityId: string;
  wabaId: string;
}

export interface Msg91WhatsAppOptions {
  /** The WhatsApp business number messages are sent from (setting `notifications.otp_provider.sender`). */
  integratedNumber: string;
  /** The approved authentication template (setting template `whatsapp_otp`). */
  templateName: string;
  languageCode: string;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Digits only, as MSG91 expects mobile numbers (country code, no `+`). */
function digits(e164: string): string {
  checkE164(e164);
  return e164.slice(1);
}

async function post(fetchImpl: FetchLike, url: string, authKey: Secret, body: unknown, timeoutMs: number): Promise<ProviderRef> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { authkey: authKey.reveal(), "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new NotifyError("provider_failed", "msg91 request failed", { cause: error });
  }
  // The response body may echo the number: only the status and an id are kept.
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  const record = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
  if (!response.ok || record["type"] === "error" || record["hasError"] === true) {
    throw new NotifyError("provider_failed", `msg91 answered ${String(response.status)}`);
  }
  const id = record["request_id"] ?? record["message"] ?? record["data"];
  return { provider: "msg91", ...(typeof id === "string" ? { messageId: id.slice(0, 100) } : {}) };
}

export function msg91SmsProvider(credentials: Msg91Credentials, timeoutMs: number, fetchImpl: FetchLike = fetch): OtpProvider {
  return {
    async sendSms(toE164, templateId, vars) {
      // The flow template carries the DLT template id and the registered header; any URL in it is
      // a tagged variable on a whitelisted domain (behaviour 2): `notify` and `deliver` refuse a
      // link off the whitelist (`links.ts`) before this call, and the variables go as they are.
      // The DLT entity id is registered with the flow template on the MSG91 side, so it is not
      // part of the request. (confirm)
      return post(
        fetchImpl,
        SMS_FLOW_URL,
        credentials.authKey,
        { template_id: templateId, short_url: "0", recipients: [{ mobiles: digits(toE164), ...vars }] },
        timeoutMs,
      );
    },
  };
}

export function msg91WhatsAppProvider(
  credentials: Msg91Credentials,
  options: Msg91WhatsAppOptions,
  timeoutMs: number,
  fetchImpl: FetchLike = fetch,
): WhatsAppProvider {
  return {
    async sendAuthCode(toE164, code) {
      if (!/^[0-9]{4,8}$/.test(code)) throw new NotifyError("provider_failed", "authentication code must be digits");
      // Authentication template (behaviour 3): body fixed by the platform; only the code goes in,
      // as the body parameter and the copy-code button parameter. The expiry footer is part of
      // the approved template.
      return post(
        fetchImpl,
        WHATSAPP_URL,
        credentials.authKey,
        {
          integrated_number: options.integratedNumber,
          content_type: "template",
          payload: {
            messaging_product: "whatsapp",
            type: "template",
            template: {
              name: options.templateName,
              language: { code: options.languageCode, policy: "deterministic" },
              namespace: credentials.wabaId,
              to_and_components: [
                {
                  to: [digits(toE164)],
                  components: {
                    body_1: { type: "text", value: code },
                    button_1: { subtype: "url", type: "text", value: code },
                  },
                },
              ],
            },
          },
        },
        timeoutMs,
      );
    },
  };
}
