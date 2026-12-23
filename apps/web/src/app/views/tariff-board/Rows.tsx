// WEB-09 tariff-board (specs/19 "## WEB-09" behaviours 4, 5): a document's content tables as the
// server sent them, read-only. Cells flagged `is_review_required` and rows a finding names (a
// guideline violation of an override row) are highlighted. The view never edits a value.
import { useMemo, useState } from "react";
import { t, tf } from "../../strings";
import { DataTable, TextField } from "../common";
import type { Content, Finding } from "./api";

/** Rows shown per table before the filter narrows them. */
const SHOWN = 200;

type Row = Readonly<Record<string, unknown>> & { readonly __n: number };

const cell = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
};

function Table({ name, rows, findings }: { name: string; rows: readonly Readonly<Record<string, unknown>>[]; findings: readonly Finding[] }) {
  const [filter, setFilter] = useState("");
  const columns = useMemo(() => {
    const keys = new Set<string>();
    for (const row of rows.slice(0, 20)) for (const key of Object.keys(row)) keys.add(key);
    return [...keys];
  }, [rows]);
  const flaggedRows = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const f of findings) {
      if (f.row === undefined || (f.table !== undefined && f.table !== name)) continue;
      map.set(f.row, [...(map.get(f.row) ?? []), f.message]);
    }
    return map;
  }, [findings, name]);
  const numbered: readonly Row[] = useMemo(() => rows.map((row, index) => ({ ...row, __n: index + 1 })), [rows]);
  const needle = filter.trim().toLowerCase();
  const matching = needle === "" ? numbered : numbered.filter((row) => columns.some((c) => cell(row[c]).toLowerCase().includes(needle)));
  const shown = matching.slice(0, SHOWN);
  const review = rows.filter((r) => r["is_review_required"] === true).length;

  return (
    <details className="rounded-md border border-border p-3" open={flaggedRows.size > 0 || review > 0}>
      <summary className="cursor-pointer text-sm font-medium">
        {tf("tariff.rows.table", { name, n: rows.length })}
        {review > 0 ? ` · ${tf("tariff.rows.review", { n: review })}` : ""}
      </summary>
      <div className="mt-3 space-y-2">
        <TextField label={t("tariff.rows.filter")} value={filter} onChange={setFilter} />
        <DataTable<Row>
          rows={shown}
          rowKey={(row) => String(row.__n)}
          empty={t("tariff.rows.none")}
          rowClass={(row) =>
            flaggedRows.has(row.__n) ? "bg-destructive/10" : row["is_review_required"] === true ? "bg-amber-500/15" : ""
          }
          columns={[
            { key: "__n", label: "#", render: (row) => row.__n, align: "right" },
            ...columns.map((c) => ({ key: c, label: c, render: (row: Row) => cell(row[c]) })),
            {
              key: "__findings",
              label: t("tariff.rows.findings"),
              render: (row: Row) => (flaggedRows.get(row.__n) ?? []).join("; "),
            },
          ]}
        />
        {matching.length > SHOWN ? <p className="text-xs text-muted-foreground">{tf("tariff.rows.more", { n: matching.length - SHOWN })}</p> : null}
      </div>
    </details>
  );
}

export function ContentTables({ content, findings = [] }: { content: Content; findings?: readonly Finding[] }) {
  const names = Object.keys(content);
  if (names.length === 0) return <p className="text-sm text-muted-foreground">{t("tariff.rows.empty")}</p>;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{t("tariff.rows.legend")}</p>
      {names.map((name) => (
        <Table key={name} name={name} rows={content[name] ?? []} findings={findings} />
      ))}
    </div>
  );
}
