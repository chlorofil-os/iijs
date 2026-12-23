/** Everybody's saved quotes for staff, with filters, the figures of one quote and the way into a booking. */
import { useState } from "react";
import { formatAmount, formatDate } from "../../locale";
import { t } from "../../strings";
import { Breakdown, Documents, snapshotOfServerQuote } from "../../types/quoting";
import { Button, Chip, DataTable, Loading, ProblemBanner, rowsOf, SelectField, TextField, useLoad } from "../common";
import { getQuote, type InsurerRow, listInsurers, listQuotes, type QuoteFilter, type QuoteRow } from "./api";
import { options, Pages, word } from "./parts";

const COVERS = ["comprehensive", "liability_only", "own_damage_only"] as const;
const CLASSES = ["private-car", "two-wheeler", "two-wheeler-pcv", "pcv-taxi", "pcv-three-wheeler", "pcv-bus", "gcv-three-wheeler", "gcv-four-wheeler", "misc-d"] as const;
const SORTS = ["-created_at", "created_at", "-final_premium", "final_premium"] as const;
const NONE: QuoteFilter = { q: "", owner: "", vehicle_class: "", cover_type: "", insurer: "", validity: "", from: "", to: "", premium_min: "", premium_max: "", sort: "-created_at" };

/** An amount as the server takes it: two decimals as text; what is no amount goes as typed, and the server says so. */
function amount(text: string): string {
  const value = text.replace(/[,\s₹]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return value;
  const [whole = "0", part = ""] = value.split(".");
  return `${whole}.${part.padEnd(2, "0")}`;
}

export function QuotePage({ quoteId, canBook, onBook }: { quoteId: string; canBook: boolean; onBook: () => void }) {
  const [state] = useLoad((signal) => getQuote(quoteId, signal), quoteId);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <ProblemBanner error={state.error} />;
  return (
    <div className="space-y-4">
      {canBook ? <Button variant="primary" onClick={onBook}>{t("history.book")}</Button> : null}
      <Breakdown snapshot={snapshotOfServerQuote(state.data).snapshot} />
      <Documents quoteId={quoteId} title={t("record.shareTitle")} />
    </div>
  );
}

export function Quotes({ onOpen }: { onOpen: (row: QuoteRow) => void }) {
  const [form, setForm] = useState<QuoteFilter>(NONE);
  const [applied, setApplied] = useState<QuoteFilter>(NONE);
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const [insurers] = useLoad((signal) => listInsurers(signal), "insurers");
  const after = pages[pages.length - 1];
  const [list] = useLoad((signal) => listQuotes(applied, after, signal), `${JSON.stringify(applied)}:${after ?? ""}`);
  const names = insurers.status === "ok" ? rowsOf<InsurerRow>(insurers.data) : [];
  const text = (key: keyof QuoteFilter, label: string) => <TextField label={label} value={form[key]} onChange={(value) => setForm({ ...form, [key]: value })} />;
  const pick = (key: keyof QuoteFilter, label: string, choices: readonly { value: string; label: string }[]) => (
    <SelectField label={label} value={form[key]} options={[{ value: "", label: t("quotes.any") }, ...choices]} onChange={(value) => setForm({ ...form, [key]: value })} />
  );
  const apply = (next: QuoteFilter) => {
    setForm(next);
    setPages([undefined]);
    setApplied({ ...next, premium_min: amount(next.premium_min), premium_max: amount(next.premium_max) });
  };
  return (
    <div className="space-y-3">
      <form className="space-y-3 rounded-lg border border-border p-4" onSubmit={(event) => {
        event.preventDefault();
        apply(form);
      }}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {text("q", t("quotes.search"))}
          {text("owner", t("quotes.owner"))}
          {pick("vehicle_class", t("policies.class"), options("class", CLASSES))}
          {pick("cover_type", t("policies.cover"), options("policies.cover", COVERS))}
          {pick("insurer", t("policies.insurer"), names.map((row) => ({ value: row.id, label: row.name })))}
          {pick("validity", t("quotes.validityFilter"), options("quotes.validity", ["valid", "expired"]))}
          {text("from", t("quotes.from"))}
          {text("to", t("quotes.to"))}
          {text("premium_min", t("quotes.min"))}
          {text("premium_max", t("quotes.max"))}
          <SelectField label={t("quotes.sort")} value={form.sort} options={options("quotes.sort", SORTS)} onChange={(sort) => setForm({ ...form, sort })} />
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="primary">{t("common.apply")}</Button>
          <Button variant="ghost" onClick={() => apply(NONE)}>{t("quotes.clear")}</Button>
        </div>
      </form>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<QuoteRow> rows={list.data.data} rowKey={(row) => row.id} empty={t("quotes.none")} columns={[
            { key: "made", label: t("quotes.made"), render: (row) => formatDate(row.created_at) },
            { key: "insured", label: t("quotes.insured"), render: (row) => <div>{row.insured_name ?? "–"}<p className="text-xs text-muted-foreground">{row.vehicle_no}</p></div> },
            { key: "class", label: t("policies.class"), render: (row) => <div>{word("class", row.vehicle_class)}<p className="text-xs text-muted-foreground">{word("policies.cover", row.cover_type)}</p></div> },
            { key: "insurer", label: t("policies.insurer"), render: (row) => names.find((name) => name.id === row.insurer_id)?.name ?? "–" },
            { key: "owner", label: t("quotes.ownerShort"), render: (row) => row.owner?.full_name ?? "–" },
            { key: "premium", label: t("quotes.total"), align: "right", render: (row) => formatAmount(row.final_premium) },
            { key: "until", label: t("quotes.validity"), render: (row) => <Chip label={formatDate(row.valid_until)} tone={row.valid_until >= new Date(Date.now() + 19_800_000).toISOString().slice(0, 10) ? "success" : "neutral"} /> },
            { key: "open", label: t("common.actions"), render: (row) => <Button variant="ghost" onClick={() => onOpen(row)}>{t("partners.open")}</Button> },
          ]} />
          <Pages pages={pages} next={list.data.meta?.next} onChange={setPages} />
        </>
      ) : null}
    </div>
  );
}
