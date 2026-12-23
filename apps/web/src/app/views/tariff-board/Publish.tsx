// WEB-09 tariff-board (specs/19 "## WEB-09" behaviours 2, 3; TAR-01 rule 8): publish a validated
// document with a start date (an override may also have an end date). It needs a second admin
// (maker ≠ checker: shown here when the signed-in user created it; the server refuses anyway) and
// a step-up (`rate_card_publish`, opened by WEB-02 through the step-up modal). There is no activate
// or retire action: active and retired follow from the dates.
import type { FullContext } from "@chlorofil-os/core";
import { useState } from "react";
import { getMe } from "../../auth-ui";
import { t, tf } from "../../strings";
import { istDate } from "../../types/tariff-board/ref";
import { Button, Notice, ProblemBanner, TextField, useAction, useLoad } from "../common";
import { publishDoc, type TariffHeader, type TariffKind, type ValidationReport } from "./api";

export function PublishStep({
  ctx,
  kind,
  header,
  report,
  onPublished,
}: {
  ctx: FullContext<unknown>;
  kind: TariffKind;
  header: TariffHeader;
  report: ValidationReport | undefined;
  onPublished: (header: TariffHeader) => void;
}) {
  const [me] = useLoad((signal) => getMe(signal), "me");
  const [validFrom, setValidFrom] = useState("");
  const [validTo, setValidTo] = useState("");
  const action = useAction();

  if (header.status === "published") {
    return (
      <Notice tone="success">
        {header.validTo === undefined
          ? tf("tariff.publish.publishedFrom", { from: header.validFrom ?? "—" })
          : tf("tariff.publish.publishedRange", { from: header.validFrom ?? "—", to: header.validTo })}
      </Notice>
    );
  }
  if (header.status === "draft") return <Notice tone="warning">{t("tariff.publish.validateFirst")}</Notice>;

  const ownCard = me.status === "ok" && header.createdBy !== undefined && header.createdBy === me.data.id;
  const blocked = (report?.errors.length ?? 0) > 0;
  const today = istDate(new Date().toISOString());
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(validFrom) && (validTo === "" || validTo > validFrom);

  const publish = async () => {
    const sure = await ctx.confirm({
      title: t("tariff.publish.confirmTitle"),
      message: tf("tariff.publish.confirmBody", { code: header.code, from: validFrom }),
      confirmLabel: t("tariff.publish.run"),
    });
    if (!sure) return;
    const published = await action.run(() => publishDoc(kind, header.id, validFrom, kind === "insurer-override" ? validTo : undefined));
    if (published !== undefined) onPublished(published);
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("tariff.publish.body")}</p>
      {ownCard ? <Notice tone="warning">{t("tariff.publish.ownCard")}</Notice> : null}
      {blocked ? <Notice tone="warning">{t("tariff.publish.blocked")}</Notice> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("tariff.publish.validFrom")} type="date" value={validFrom} onChange={setValidFrom} hint={tf("tariff.publish.today", { today })} />
        {kind === "insurer-override" ? <TextField label={t("tariff.publish.validTo")} type="date" value={validTo} onChange={setValidTo} hint={t("tariff.publish.validToHint")} /> : null}
      </div>
      <ProblemBanner error={action.error} />
      <Button variant="primary" disabled={ctx.readOnly || action.pending || ownCard || blocked || !dateOk} onClick={() => void publish()}>
        {t("tariff.publish.run")}
      </Button>
    </div>
  );
}
