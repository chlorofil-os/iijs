/** Importing an insurer's file: a check that books nothing, its faults row by row, then the booking of what is sound. */
import { useEffect, useState } from "react";
import { t, tf } from "../../strings";
import { Button, DataTable, fieldErrors, Notice, ProblemBanner, Section, useAction } from "../common";
import { importPolicies, type ImportState, importState, importTemplateUrl } from "./api";

const POLL_MS = 1000;
type Result = NonNullable<ImportState["result"]>;

async function finished(id: string): Promise<Result | undefined> {
  for (;;) {
    const { state, result } = await importState(id);
    if (state === "completed") return result;
    if (state === "failed") return undefined;
    await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
  }
}

/** `importId` is the last run of this card, whose result is shown again when it is opened. */
export function ImportPolicies({ importId, onRead }: { importId: string; onRead: (id: string, fileName: string, result: Result) => void }) {
  const [file, setFile] = useState<File | undefined>();
  const [result, setResult] = useState<Result | undefined>();
  const [failed, setFailed] = useState(false);
  const action = useAction();
  const run = async (chosen: File, dryRun: boolean) => {
    setResult(undefined);
    setFailed(false);
    await action.run(async () => {
      const { job_id: id } = await importPolicies(chosen, dryRun);
      const answer = await finished(id);
      setResult(answer);
      setFailed(answer === undefined);
      if (answer !== undefined && !dryRun) onRead(id, chosen.name, answer);
    });
  };
  useEffect(() => {
    if (importId !== "") void finished(importId).then((earlier) => setResult((shown) => shown ?? earlier), () => undefined);
  }, [importId]);
  const counts = result === undefined ? {} : { ok: result.booked_count, total: result.total_count, present: result.already_present_count, bad: result.failed_count };
  return (
    <div className="space-y-4">
      <Section title={t("imports.title")}>
        <p className="text-sm text-muted-foreground">{t("imports.intro")}</p>
        <a className="text-sm underline" href={importTemplateUrl()} download>{t("imports.template")}</a>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t("imports.file")}</span>
          <input type="file" accept=".csv,.xlsx" disabled={action.pending} onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = "";
            setFile(chosen);
            if (chosen !== undefined) void run(chosen, true);
          }} />
        </label>
        {file === undefined ? null : <p className="text-sm font-medium">{file.name}</p>}
        {action.pending ? <Notice>{t("imports.working")}</Notice> : null}
        {failed ? <Notice tone="warning">{t("imports.failed")}</Notice> : null}
        <ProblemBanner error={action.error} />
        {fieldErrors(action.error, "file").map((message) => <p key={message} className="text-sm text-destructive">{message}</p>)}
        {result === undefined ? null : (
          <>
            <Notice tone={result.failed_count === 0 ? "success" : "warning"}>{tf(result.dry_run ? "imports.checked" : "imports.done", counts)}</Notice>
            {result.dry_run && result.booked_count > 0 && file !== undefined ? <Button variant="primary" disabled={action.pending} onClick={() => void run(file, false)}>{tf("imports.confirm", counts)}</Button> : null}
            {result.errors.length === 0 ? null : (
              <DataTable<Result["errors"][number]> rows={result.errors} rowKey={(row, index) => `${String(row.row)}:${String(index)}`} empty="" columns={[
                { key: "row", label: t("imports.row"), render: (row) => row.row }, { key: "field", label: t("imports.field"), render: (row) => row.field.replaceAll("_", " ") }, { key: "message", label: t("imports.message"), render: (row) => row.message },
              ]} />
            )}
          </>
        )}
      </Section>
    </div>
  );
}
