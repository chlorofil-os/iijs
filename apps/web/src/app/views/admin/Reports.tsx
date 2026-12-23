// WEB-10 admin (specs/19 "## WEB-10" behaviour 6; FR-R3; doc 06 §7 `/reports/{name}`): the
// reports for the selected period, server-paginated, with server-generated exports (XLSX, CSV, PDF)
// opened as downloads. Amount and percent columns (doc 05 naming) are formatted from their strings.
import { useState } from "react";
import { t } from "../../strings";
import { Button, DataTable, Loading, ProblemBanner, Tabs, useLoad } from "../common";
import { getReport, type Period, type ReportName, REPORTS, reportExportUrl } from "./api";
import { formatValue, unitOfColumn } from "./format";
import { useHideOnForbidden } from "./hidden";

type Row = Readonly<Record<string, unknown>>;

/** `names` are the reports the caller may open; without it every report is offered. */
export function Reports({ period, onForbidden, names = REPORTS }: { period: Period; onForbidden: (error: unknown) => boolean; names?: readonly ReportName[] }) {
  const [name, setName] = useState<ReportName>(names[0] ?? "business-summary");
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const after = pages[pages.length - 1];
  const [report] = useLoad((signal) => getReport(name, period, after, signal), `report:${name}:${period.from}:${period.to}:${after ?? ""}`);
  const choose = (next: ReportName) => {
    setPages([undefined]);
    setName(next);
  };
  if (useHideOnForbidden(report, onForbidden)) return null;

  return (
    <div className="space-y-3">
      <Tabs label={t("admin.reports.label")} tabs={names.map((r) => ({ key: r, label: t(`admin.reports.${r}`) }))} active={name} onChange={choose} />
      <div className="flex flex-wrap gap-2">
        {(["xlsx", "csv"] as const).map((format) => (
          <a key={format} className="inline-flex min-h-10 items-center rounded-md border border-input px-3 text-sm hover:bg-muted" href={reportExportUrl(name, period, format)} download>
            {t(`admin.reports.export.${format}`)}
          </a>
        ))}
      </div>
      {report.status === "loading" ? <Loading /> : null}
      {report.status === "error" ? <ProblemBanner error={report.error} /> : null}
      {report.status === "ok" ? (
        <>
          <DataTable<Row>
            rows={report.data.rows}
            rowKey={(_r, i) => String(i)}
            empty={t("admin.reports.none")}
            columns={report.data.columns.map((c) => {
              const unit = unitOfColumn(c.key);
              return {
                key: c.key,
                label: c.label,
                render: (r: Row) => formatValue(r[c.key], unit),
                ...(unit === undefined ? {} : { align: "right" as const }),
              };
            })}
          />
          <div className="flex gap-2">
            {pages.length > 1 ? <Button onClick={() => setPages(pages.slice(0, -1))}>{t("common.previous")}</Button> : null}
            {report.data.next === undefined ? null : <Button onClick={() => setPages([...pages, report.data.next])}>{t("common.next")}</Button>}
          </div>
        </>
      ) : null}
    </div>
  );
}
