// WEB-10 admin (specs/19 "## WEB-10" behaviour 6; FR-R1, FR-R2; doc 07 §6 "Dashboards"): KPI
// tiles and trend charts from `/dashboard/*`, all for the one period selected above them. Tiles are
// stat tiles (a headline number needs no chart); each trend is a single-series column chart in the
// theme's primary hue (one series: no legend, the title names it) with a tooltip per column and a
// table view. Bar heights are display geometry only: the shown values are the server's strings.
import { t } from "../../strings";
import { DataTable, Loading, ProblemBanner, useLoad } from "../common";
import { DASHBOARDS, type DashboardName, getDashboard, type Period, type Series, type Tile } from "./api";
import { formatValue } from "./format";

function TileCard({ tile }: { tile: Tile }) {
  return (
    <div className="rounded-lg border border-border p-4">
      <p className="text-sm text-muted-foreground">{tile.label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{formatValue(tile.value, tile.unit)}</p>
    </div>
  );
}

/** A number for the bar height only; NaN and negatives draw no bar. */
const height = (value: string | number): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function Trend({ series }: { series: Series }) {
  const max = Math.max(0, ...series.points.map((p) => height(p.value)));
  return (
    <figure className="space-y-2 rounded-lg border border-border p-4">
      <figcaption className="text-sm font-medium">{series.label}</figcaption>
      {series.points.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("admin.dash.noData")}</p>
      ) : (
        <>
          <div className="flex h-40 items-end gap-[2px] border-b border-border" role="img" aria-label={series.label}>
            {series.points.map((p) => {
              const shown = formatValue(p.value, series.unit);
              return (
                <div key={p.period} className="group relative flex h-full min-w-2 flex-1 items-end" tabIndex={0} aria-label={`${p.period}: ${shown}`} title={`${p.period}: ${shown}`}>
                  <div className="w-full rounded-t bg-primary" style={{ height: max === 0 ? 0 : `${String((height(p.value) / max) * 100)}%` }} />
                  <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded bg-foreground px-2 py-1 text-xs text-background group-hover:block group-focus:block">
                    {p.period}: {shown}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>{series.points[0]?.period}</span>
            <span>{series.points[series.points.length - 1]?.period}</span>
          </div>
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">{t("admin.dash.table")}</summary>
            <DataTable
              rows={series.points}
              rowKey={(p) => p.period}
              empty={t("admin.dash.noData")}
              columns={[
                { key: "period", label: t("admin.dash.period"), render: (p) => p.period },
                { key: "value", label: series.label, render: (p) => formatValue(p.value, series.unit), align: "right" },
              ]}
            />
          </details>
        </>
      )}
    </figure>
  );
}

function Board({ name, period, onForbidden }: { name: DashboardName; period: Period; onForbidden: (error: unknown) => boolean }) {
  const [board] = useLoad((signal) => getDashboard(name, period, signal), `dash:${name}:${period.from}:${period.to}`);
  // A dashboard the role may not read is left out; the others still show.
  if (board.status === "error" && onForbidden(board.error)) return null;
  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold">{t(`admin.dash.${name}`)}</h3>
      {board.status === "loading" ? <Loading /> : null}
      {board.status === "error" ? <ProblemBanner error={board.error} /> : null}
      {board.status === "ok" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {board.data.tiles.map((tile) => (
              <TileCard key={tile.key} tile={tile} />
            ))}
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {board.data.series.map((s) => (
              <Trend key={s.key} series={s} />
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}

export function Dashboards({ period }: { period: Period }) {
  const quiet = (error: unknown) => (error as { status?: number }).status === 403;
  return (
    <div className="space-y-6">
      {DASHBOARDS.map((name) => (
        <Board key={name} name={name} period={period} onForbidden={quiet} />
      ))}
    </div>
  );
}
