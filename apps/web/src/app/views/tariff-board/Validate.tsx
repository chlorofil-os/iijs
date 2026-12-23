// WEB-09 tariff-board (specs/19 "## WEB-09" behaviour 2; doc 03 §10): the validate step. It runs
// the server's validation (completeness, monotonicity, zone order, EV ≤ non-EV, diff, types; for an
// override the guideline bounds) and shows errors and warnings. With no error the server sets the
// checksum and the status `validated`; errors keep the draft and block publishing.
import { t, tf } from "../../strings";
import { Button, Notice, ProblemBanner, useAction } from "../common";
import { type Finding, type TariffHeader, type TariffKind, validateDoc, type ValidationReport } from "./api";

const whereOf = (f: Finding): string =>
  [f.table, f.row === undefined ? undefined : tf("tariff.validate.row", { n: f.row }), f.field].filter((p): p is string => p !== undefined && p !== "").join(" · ");

/** The findings of one severity; exported for the views that list guideline violations. */
export function FindingList({ items, tone }: { items: readonly Finding[]; tone: "danger" | "warning" }) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-1">
      <h3 className={`text-sm font-semibold ${tone === "danger" ? "text-destructive" : ""}`}>
        {tf(tone === "danger" ? "tariff.validate.errors" : "tariff.validate.warnings", { n: items.length })}
      </h3>
      <ul className="max-h-72 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
        {items.map((f, index) => {
          const where = whereOf(f);
          return (
            <li key={`${String(index)}:${f.message}`}>
              {where === "" ? null : <span className="font-mono text-xs">{where} </span>}
              {f.message}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ValidateStep({
  kind,
  header,
  readOnly,
  report,
  onReport,
}: {
  kind: TariffKind;
  header: TariffHeader;
  readOnly: boolean;
  report: ValidationReport | undefined;
  onReport: (report: ValidationReport) => void;
}) {
  const action = useAction();
  const run = async () => {
    const result = await action.run(() => validateDoc(kind, header.id));
    if (result !== undefined) onReport(result);
  };
  return (
    <div className="space-y-3">
      {header.status === "draft" ? (
        <p className="text-sm text-muted-foreground">{t("tariff.validate.body")}</p>
      ) : (
        <Notice tone="success">{tf("tariff.validate.validated", { checksum: header.checksum ?? "—" })}</Notice>
      )}
      <ProblemBanner error={action.error} />
      {report === undefined ? null : (
        <div className="space-y-3">
          {report.errors.length === 0 ? <Notice tone="success">{t("tariff.validate.noErrors")}</Notice> : null}
          <FindingList items={report.errors} tone="danger" />
          <FindingList items={report.warnings} tone="warning" />
        </div>
      )}
      {header.status === "draft" ? (
        <Button variant="primary" disabled={readOnly || action.pending} onClick={() => void run()}>
          {t("tariff.validate.run")}
        </Button>
      ) : null}
    </div>
  );
}
