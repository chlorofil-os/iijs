/**
 * WEB-05: the public page behind the QR code of a quote PDF, `/quotes/verify?t=<token>` (OQ-33).
 * It needs no sign-in and shows what the server confirms, to compare with the paper.
 */
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { api, isProblem } from "../api-client";
import { formatAmount, formatDate } from "../locale";
import { t } from "../strings";
import { Loading, Notice, ProblemBanner, useLoad } from "../views/common";

const PATH = "/quotes/verify";

export function isQuoteVerifyRoute(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === PATH;
}

function Fact({ label, value }: { label: string; value: string | undefined }) {
  return value === undefined ? null : (
    <div className="flex justify-between gap-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

function Result({ token }: { token: string }): ReactElement {
  const [state] = useLoad(async (signal) => (await api.get("/quotes/verify", { query: { t: token }, signal })).data, token);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") {
    return isProblem(state.error, "not_found") ? <Notice tone="warning">{t("verify.off")}</Notice> : <ProblemBanner error={state.error} />;
  }
  const quote = state.data;
  if (!quote.valid) return <Notice tone="warning">{t("verify.invalid")}</Notice>;
  const vehicleClass = quote.vehicle_class;
  return (
    <>
      <Notice tone={quote.expired === true ? "warning" : "success"}>{t(quote.expired === true ? "verify.expired" : "verify.valid")}</Notice>
      <dl className="divide-y divide-border text-sm">
        <Fact label={t("verify.total")} value={quote.final_premium === undefined ? undefined : formatAmount(quote.final_premium)} />
        <Fact label={t("quote.vehicleClass")} value={vehicleClass === undefined ? undefined : t(`class.${vehicleClass}`)} />
        <Fact label={t("verify.date")} value={quote.quote_date === undefined ? undefined : formatDate(quote.quote_date)} />
        <Fact label={t("verify.until")} value={quote.valid_until === undefined ? undefined : formatDate(quote.valid_until)} />
      </dl>
      <p className="text-sm text-muted-foreground">{t("verify.compare")}</p>
    </>
  );
}

/** Renders the page into `el`; the shell is not mounted on this route. */
export function mountQuoteVerify(el: HTMLElement): void {
  const token = new URLSearchParams(window.location.search).get("t") ?? "";
  createRoot(el).render(
    <main className="flex min-h-screen items-start justify-center bg-background p-4 text-foreground sm:items-center">
      <div className="w-full max-w-sm space-y-5 rounded-lg border border-border p-6 shadow-sm">
        <p className="text-sm font-medium text-muted-foreground">{document.title}</p>
        <h1 className="text-xl font-semibold">{t("verify.title")}</h1>
        {token === "" ? <Notice tone="warning">{t("verify.invalid")}</Notice> : <Result token={token} />}
      </div>
    </main>,
  );
}
