/** WEB-06, IAM-10: the person's own data on the `account` card: a copy to download, and deleting the account after typing a word. */
import { useState } from "react";
import { isProblem } from "../api-client";
import { t } from "../strings";
import { Button, Notice, ProblemBanner, Section, TextField, useAction } from "../views/common";
import { deleteMe, exportMe } from "./auth-api";
import { AUTH_PATHS, leaveTo } from "./nav";

function saveJson(name: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function YourData() {
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  const [kept, setKept] = useState<readonly string[] | undefined>(undefined);
  const action = useAction();
  const download = async () => {
    const data = await action.run(() => exportMe());
    if (data !== undefined) saveJson("my-data.json", data);
  };
  const remove = async () => {
    const answer = await action.run(() => deleteMe());
    if (answer !== undefined) setKept(answer.retained);
  };
  if (kept !== undefined) {
    return (
      <Section title={t("auth.data.title")} actions={<Button variant="primary" onClick={() => leaveTo(AUTH_PATHS.signIn)}>{t("auth.data.leave")}</Button>}>
        <Notice tone="success">{t("auth.data.deleted")}</Notice>
        {kept.length === 0 ? null : (
          <div className="text-sm">
            <p>{t("auth.data.kept")}</p>
            <ul className="list-disc pl-5">{kept.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        )}
      </Section>
    );
  }
  return (
    <Section title={t("auth.data.title")} actions={<Button disabled={action.pending} onClick={() => void download()}>{t("auth.data.download")}</Button>}>
      <p className="text-sm text-muted-foreground">{t("auth.data.body")}</p>
      <ProblemBanner error={action.error} />
      {isProblem(action.error, "conflict") ? <Notice tone="warning">{Object.values(action.error.errors ?? {}).flat().join(" ")}</Notice> : null}
      {deleting ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void remove();
          }}
        >
          <Notice tone="warning">{t("auth.data.warning")}</Notice>
          <TextField label={t("auth.data.confirm")} value={typed} onChange={setTyped} autoComplete="off" />
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setDeleting(false);
                setTyped("");
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="danger" disabled={action.pending || typed.trim() !== t("auth.data.word")}>{t("auth.data.delete")}</Button>
          </div>
        </form>
      ) : (
        <Button variant="danger" onClick={() => setDeleting(true)}>{t("auth.data.delete")}</Button>
      )}
    </Section>
  );
}
