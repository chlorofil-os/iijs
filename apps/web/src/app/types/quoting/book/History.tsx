import { useEffect, useState } from "react";
import type { FullContext } from "@chlorofil-os/core";
import type { QuoteSummary } from "@calc-v2/domain-types";
import { api } from "../../../api-client";
import { t } from "../../../strings";
import { canConvertQuote } from "../access";
import { Breakdown } from "../calculator/Breakdown";
import { Documents } from "../calculator/Documents";
import { BUTTON_CLASS } from "../parts";
import { snapshotOfServerQuote } from "../quote/calc";
import type { Snapshot } from "../quote/data";
import { amountText, classLabel, variantLabel } from "../quote/summarize";

const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

/** The saved quotes of the domain store; hiding one asks first through the shell's `confirm`. */
export function History({ confirm, onBook }: { confirm: FullContext["confirm"]; onBook: (quoteId: string) => void }) {
  const [items, setItems] = useState<QuoteSummary[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<{ id: string; snapshot: Snapshot }>();
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);

  async function load(filter: string, after?: string, signal?: AbortSignal) {
    setBusy(true);
    setFailed(false);
    try {
      const page = await api.get("/quotes", {
        ...(signal ? { signal } : {}),
        query: { "page[size]": 10, "filter[mine]": "true", ...(after ? { "page[after]": after } : {}), ...(filter.trim() ? { "filter[q]": filter.trim() } : {}) },
      });
      if (signal?.aborted) return;
      setItems(old => after ? [...old, ...page.data.data] : page.data.data);
      setNext(page.data.meta.next ?? null);
    } catch {
      if (!signal?.aborted) setFailed(true);
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setItems([]);
    setNext(null);
    void load(search, undefined, controller.signal);
    return () => controller.abort();
  }, [search, refresh]);

  async function act(id: string, hide: boolean) {
    if (hide && !(await confirm({ title: t("history.confirmHide"), confirmLabel: t("history.hide") }))) return;
    setBusy(true);
    setFailed(false);
    try {
      if (hide) {
        await api.del("/quotes/{id}", { params: { id } });
        setItems(old => old.filter(row => row.id !== id));
        setSelected(undefined);
      } else if (selected?.id === id) setSelected(undefined);
      else {
        const response = await api.get("/quotes/{id}", { params: { id } });
        setSelected(snapshotOfServerQuote(response.data));
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-3 rounded-lg border border-border p-4" aria-busy={busy}>
    <form className="flex flex-wrap gap-2" onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      setSelected(undefined);
      setSearch(query.trim());
      setRefresh(n => n + 1);
    }}>
      <input type="search" aria-label={t("history.search")} placeholder={t("history.search")}
        className="min-w-0 flex-1 rounded-md border border-input bg-background px-3" value={query}
        onChange={event => setQuery(event.target.value)} />
      <button className={BUTTON_CLASS} disabled={busy}>{t("history.find")}</button>
    </form>
    {failed && <p role="alert">{t("history.failed")}</p>}
    {busy && <p role="status">{t("history.loading")}</p>}
    {!busy && !failed && !items.length && <p>{t("history.empty")}</p>}
    <ul className="divide-y divide-border">{items.map(row => {
      const title = classLabel(row.vehicle_class) + " · " + variantLabel(row.cover_type);
      return <li key={row.id} className="py-2">
        <button type="button" disabled={busy} aria-expanded={selected?.id === row.id} onClick={() => void act(row.id, false)}
          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md p-2 text-left hover:bg-muted">
          <span>{title}<small className="block text-muted-foreground">{date.format(new Date(row.created_at))} · {row.id.slice(-8)}</small></span>
          <strong className="tabular-nums">{amountText(row.final_premium)}</strong>
        </button>
        {selected?.id === row.id && <div className="space-y-3 p-2">
          <Breakdown snapshot={selected.snapshot} />
          <Documents quoteId={row.id} title={title} />
          <div className="flex flex-wrap gap-2">
            {canConvertQuote() && <button type="button" className={BUTTON_CLASS} onClick={() => onBook(row.id)}>{t("history.book")}</button>}
            <button type="button" disabled={busy} className={BUTTON_CLASS} onClick={() => void act(row.id, true)}>{t("history.hide")}</button>
          </div>
        </div>}
      </li>;
    })}</ul>
    {next && <button type="button" className={BUTTON_CLASS} disabled={busy} onClick={() => void load(search, next)}>{t("history.more")}</button>}
  </section>;
}
