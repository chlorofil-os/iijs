// WEB-09 tariff-board (specs/19 "## WEB-09" behaviour 2): the import step, draft only. A rate card
// takes a CSV or XLSX file (multipart, TAR-01 rule 3; the import replaces the whole draft content);
// a guideline or an override takes its rule or row tables as a JSON file (TAR-02 rule 2, TAR-03)
// *(confirm: doc 06 gives no file import for guidelines and overrides)*. Row errors are listed.
import { useState } from "react";
import { isProblem } from "../../api-client";
import { t, tf } from "../../strings";
import { Button, Notice, ProblemBanner, useAction } from "../common";
import { importRateCard, putRows, type TariffHeader, type TariffKind } from "./api";

function RowErrors({ error }: { error: unknown }) {
  if (!isProblem(error) || error.errors === undefined) return <ProblemBanner error={error} />;
  const entries = Object.entries(error.errors);
  return (
    <div className="space-y-2">
      <ProblemBanner error={error} />
      <ul className="max-h-64 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
        {entries.flatMap(([where, messages]) =>
          messages.map((message) => (
            <li key={`${where}:${message}`}>
              <span className="font-mono text-xs">{where}</span> {message}
            </li>
          )),
        )}
      </ul>
    </div>
  );
}

export function ImportStep({
  kind,
  header,
  readOnly,
  onImported,
}: {
  kind: TariffKind;
  header: TariffHeader;
  readOnly: boolean;
  onImported: () => void;
}) {
  const [file, setFile] = useState<File | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  const action = useAction();

  if (header.status !== "draft") return <Notice>{t("tariff.import.notDraft")}</Notice>;

  const run = async () => {
    if (file === undefined) return;
    setDone(undefined);
    const result = await action.run(async () => {
      if (kind === "rate-card") {
        const answer = await importRateCard(header.id, file);
        return answer.rows === undefined ? t("tariff.import.done") : tf("tariff.import.doneRows", { n: answer.rows });
      }
      let body: unknown;
      try {
        body = JSON.parse(await file.text());
      } catch {
        throw new SyntaxError(t("tariff.import.notJson"));
      }
      await putRows(kind, header.id, body);
      return t("tariff.import.done");
    });
    if (result !== undefined) {
      setDone(result);
      onImported();
    }
  };

  const accept = kind === "rate-card" ? ".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : ".json,application/json";
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{kind === "rate-card" ? t("tariff.import.rateCardBody") : t("tariff.import.rowsBody")}</p>
      <input
        type="file"
        accept={accept}
        disabled={readOnly || action.pending}
        className="block text-sm"
        aria-label={t("tariff.import.file")}
        onChange={(e) => setFile(e.target.files?.[0] ?? undefined)}
      />
      {action.error instanceof SyntaxError ? <Notice tone="warning">{action.error.message}</Notice> : action.error === undefined ? null : <RowErrors error={action.error} />}
      {done === undefined ? null : <Notice tone="success">{done}</Notice>}
      <Button variant="primary" disabled={readOnly || action.pending || file === undefined} onClick={() => void run()}>
        {t("tariff.import.run")}
      </Button>
    </div>
  );
}
