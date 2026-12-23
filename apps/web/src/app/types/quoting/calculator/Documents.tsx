// WEB-05 quoting (specs/19 "## WEB-05" behaviour 11; quote-flow-rules §6.5, §6.6): the saved
// quote's document. The PDF opens by its short-lived signed link (`202` while it is rendered);
// sharing uses the system share sheet, WhatsApp (a recipient number, then the deep link the server
// returns) or e-mail (sent by the server). A shared link lasts the chosen days and can be ended. Print prints the on-screen breakdown.
import { useState } from "react";
import { isProblem } from "../../../api-client";
import { INPUT_CLASS } from "../../../schema-form";
import { t, tf } from "../../../strings";
import { useLoad } from "../../../views/common";
import { ShareLinks } from "./ShareLinks";
import { pdfLink, shareLink, shareLinks, shareQuote } from "./save";

const BUTTON = "min-h-12 rounded-md border border-input bg-background px-3 text-sm text-foreground disabled:opacity-60";
const MOBILE = /^[6-9]\d{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function Documents({ quoteId, title }: { quoteId: string; title: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const [channel, setChannel] = useState<"whatsapp" | "email" | undefined>();
  const [to, setTo] = useState("");
  const [shares, reload] = useLoad((signal) => shareLinks(quoteId, signal), quoteId);
  const [chosen, setChosen] = useState<number | undefined>();
  const limits = shares.status === "ok" ? shares.data.limits : { default_days: 1, max_days: 1 };
  const days = chosen ?? limits.default_days;
  const choices = [...new Set([1, 3, 7, 15, 30, 60, 90, 180, 365, limits.default_days, limits.max_days])].filter((n) => n <= limits.max_days).sort((a, b) => a - b);

  const run = async (work: () => Promise<string | undefined>) => {
    setBusy(true);
    setMessage(undefined);
    try {
      setMessage(await work());
    } catch (error) {
      setMessage(isProblem(error) ? error.message : t("quote.docFailed"));
    } finally {
      setBusy(false);
    }
  };

  const link = async (): Promise<string | undefined> => {
    const result = await pdfLink(quoteId);
    return result === "rendering" ? undefined : result.url;
  };

  const download = () =>
    run(async () => {
      const url = await link();
      if (url === undefined) return t("quote.pdfRendering");
      window.open(url, "_blank", "noopener");
      return undefined;
    });

  const share = () =>
    run(async () => {
      if ((await link()) === undefined) return t("quote.pdfRendering");
      const { url } = await shareQuote(quoteId, "link", days);
      reload();
      if (url === undefined || (await shareLink(title, url))) return undefined;
      await navigator.clipboard.writeText(url);
      return t("quote.linkCopied");
    });

  const send = () =>
    run(async () => {
      if (channel === undefined) return undefined;
      const recipient = to.trim();
      if (channel === "whatsapp" ? !MOBILE.test(recipient) : !EMAIL.test(recipient)) {
        return channel === "whatsapp" ? t("quote.mobileInvalid") : t("quote.emailInvalid");
      }
      const result = await shareQuote(quoteId, channel, days, recipient);
      if (channel === "whatsapp" && result.deep_link !== undefined) window.open(result.deep_link, "_blank", "noopener");
      reload();
      setChannel(undefined);
      setTo("");
      return channel === "email" && result.sent === true ? t("quote.emailSent") : undefined;
    });

  return (
    <div className="flex flex-col gap-2 print:hidden">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={BUTTON} disabled={busy} onClick={() => void download()}>
          {t("quote.downloadPdf")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => void share()}>
          {t("quote.share")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => setChannel("whatsapp")}>
          {t("quote.whatsapp")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => setChannel("email")}>
          {t("quote.email")}
        </button>
        <button type="button" className={BUTTON} onClick={() => window.print()}>
          {t("quote.print")}
        </button>
      </div>
      <label className="flex items-center gap-2 text-sm">
        {t("share.for")}
        <select className={INPUT_CLASS} value={days} onChange={(event) => setChosen(Number(event.target.value))}>
          {choices.map((n) => <option key={n} value={n}>{n === 1 ? t("share.day") : tf("share.days", { n })}</option>)}
        </select>
      </label>
      {channel === undefined ? null : (
        <div className="flex gap-2">
          <input
            className={INPUT_CLASS}
            aria-label={channel === "whatsapp" ? t("quote.mobile") : t("quote.emailAddress")}
            placeholder={channel === "whatsapp" ? t("quote.mobile") : t("quote.emailAddress")}
            inputMode={channel === "whatsapp" ? "numeric" : "email"}
            value={to}
            onChange={(e) => setTo(channel === "whatsapp" ? e.target.value.replace(/\D/g, "").slice(0, 10) : e.target.value)}
          />
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void send()}>
            {t("quote.send")}
          </button>
        </div>
      )}
      {shares.status === "ok" ? <ShareLinks quoteId={quoteId} links={shares.data.data} onChanged={reload} /> : null}
      {message === undefined ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
    </div>
  );
}
