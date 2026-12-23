/**
 * QUO-03: the page a shared quote link opens, `/quotes/shared#t=<token>`. It needs no sign-in. The document is fetched on a
 * press, so a mail scanner or a link preview opens nothing.
 */
import { createRoot } from "react-dom/client";
import { api, isProblem } from "../api-client";
import { t } from "../strings";
import { Button, Notice, ProblemBanner, useAction } from "../views/common";

const PATH = "/quotes/shared";
export const isQuoteSharedRoute = (pathname: string): boolean => pathname.replace(/\/+$/, "") === PATH;

function Open({ token }: { token: string }) {
  const action = useAction();
  const open = async () => {
    const file = await action.run(async () => (await api.post("/quotes/shared/open", { token })).data);
    if (file !== undefined) window.location.assign(file.url);
  };
  if (isProblem(action.error, "link_expired")) return <Notice tone="warning">{t("shared.over")}</Notice>;
  return (
    <>
      <p className="text-sm text-muted-foreground">{t("shared.body")}</p>
      <ProblemBanner error={action.error} />
      <Button variant="primary" className="w-full" disabled={action.pending} onClick={() => void open()}>{t("shared.open")}</Button>
    </>
  );
}

/** Renders the page into `el`; the shell is not mounted on this route. */
export function mountQuoteShared(el: HTMLElement): void {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("t") ?? "";
  createRoot(el).render(
    <main className="flex min-h-screen items-start justify-center bg-background p-4 text-foreground sm:items-center">
      <div className="w-full max-w-sm space-y-5 rounded-lg border border-border p-6 shadow-sm">
        <p className="text-sm font-medium text-muted-foreground">{document.title}</p>
        <h1 className="text-xl font-semibold">{t("shared.title")}</h1>
        {token === "" ? <Notice tone="warning">{t("shared.over")}</Notice> : <Open token={token} />}
      </div>
    </main>,
  );
}
