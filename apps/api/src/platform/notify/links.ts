// AP-13 notify, links in an SMS (specs/16 "## AP-13" behaviour 2; doc 07 §7, TRAI): any URL in an
// SMS is a tagged variable on a whitelisted domain. The variables are tagged by the DLT template;
// this module checks the domain. The whitelist is the app's own public origin (AP-01
// `PUBLIC_ORIGIN`): every link the app sends (share, statement, sign-in) is an app link.
// (confirm, doc 11 OQ-73: the whitelist is the public origin only; a second registered domain, such as a link
// shortener, would need a setting)
import { NotifyError } from "./types.js";

/**
 * Anything that reads as a link: a scheme, or a dotted host name ending in a letter label
 * (`calc.example.in/x`, `www.example.com`). Amounts and references (`1234.50`, `POL-2026-1`) do not.
 */
const LINK = /(?:[a-z][a-z0-9+.-]*:\/\/[^\s]*)|(?:\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\b[^\s]*)/gi;

/** Throws `link_not_allowed` when a variable holds a link that is not on the origin of `allowedOrigin`. */
export function checkSmsLinks(vars: Readonly<Record<string, string>>, allowedOrigin: string): void {
  const allowed = new URL(allowedOrigin);
  for (const [name, value] of Object.entries(vars)) {
    for (const match of value.matchAll(LINK)) {
      const text = match[0];
      let url: URL | undefined;
      try {
        url = new URL(text);
      } catch {
        url = undefined;
      }
      // A link without a scheme, or with another scheme, host or port, is refused.
      const ok = url !== undefined && /^[a-z][a-z0-9+.-]*:\/\//i.test(text) && url.protocol === allowed.protocol && url.host === allowed.host && url.username === "" && url.password === "";
      if (!ok) throw new NotifyError("link_not_allowed", `sms variable ${name} holds a link outside the whitelisted domain`);
    }
  }
}
