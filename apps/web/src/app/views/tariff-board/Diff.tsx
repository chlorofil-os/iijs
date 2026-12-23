// WEB-09 tariff-board (specs/19 "## WEB-09" behaviour 2; doc 03 §10 item 5; TAR-01 rule 7): the
// diff step of a rate card against another card, cell by cell, with the percentage change the
// server computed, for human sign-off. Allowed in any status.
import { useState } from "react";
import { formatPercent } from "../../locale";
import { t } from "../../strings";
import { Button, CheckField, Chip, DataTable, Loading, ProblemBanner, SelectField, useAction, useLoad } from "../common";
import { type DiffCell, diffCards, listDocs, type TariffHeader } from "./api";

const percent = (value: string | undefined): string => {
  if (value === undefined) return "";
  try {
    return formatPercent(value);
  } catch {
    return `${value}%`;
  }
};

const KIND_TONES = { added: "success", removed: "danger", changed: "warning" } as const;

export function DiffStep({ header }: { header: TariffHeader }) {
  const [cards] = useLoad((signal) => listDocs("rate-card", signal), "rate-cards");
  const [against, setAgainst] = useState("");
  const [cells, setCells] = useState<readonly DiffCell[] | undefined>(undefined);
  const [changedOnly, setChangedOnly] = useState(true);
  const action = useAction();

  if (cards.status === "loading") return <Loading />;
  if (cards.status === "error") return <ProblemBanner error={cards.error} />;
  const others = cards.data.filter((c) => c.id !== header.id);
  const options = [{ value: "", label: t("tariff.diff.pick") }, ...others.map((c) => ({ value: c.id, label: `${c.code} (${c.status}${c.validFrom === undefined ? "" : `, ${c.validFrom}`})` }))];
  const run = async () => {
    if (against === "") return;
    const result = await action.run(() => diffCards(header.id, against));
    if (result !== undefined) setCells(result);
  };
  const shown = cells === undefined ? [] : changedOnly ? cells.filter((c) => c.kind === "changed") : cells;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("tariff.diff.body")}</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1">
          <SelectField label={t("tariff.diff.against")} value={against} options={options} onChange={setAgainst} />
        </div>
        <Button variant="primary" disabled={action.pending || against === ""} onClick={() => void run()}>
          {t("tariff.diff.run")}
        </Button>
      </div>
      <ProblemBanner error={action.error} />
      {cells === undefined ? null : (
        <>
          <CheckField label={t("tariff.diff.changedOnly")} checked={changedOnly} onChange={setChangedOnly} />
          <DataTable<DiffCell>
            rows={shown}
            rowKey={(c, i) => `${c.kind}:${c.table}:${c.key}:${String(i)}`}
            empty={t("tariff.diff.none")}
            columns={[
              { key: "kind", label: t("tariff.diff.kind"), render: (c) => <Chip label={t(`tariff.diff.${c.kind}`)} tone={KIND_TONES[c.kind]} /> },
              { key: "table", label: t("tariff.diff.table"), render: (c) => c.table },
              { key: "key", label: t("tariff.diff.key"), render: (c) => <span className="font-mono text-xs">{c.key}</span> },
              { key: "from", label: t("tariff.diff.from"), render: (c) => c.from ?? "", align: "right" },
              { key: "to", label: t("tariff.diff.to"), render: (c) => c.to ?? "", align: "right" },
              { key: "change", label: t("tariff.diff.change"), render: (c) => c.change ?? "", align: "right" },
              { key: "percent", label: t("tariff.diff.percent"), render: (c) => percent(c.changePercent), align: "right" },
            ]}
          />
        </>
      )}
    </div>
  );
}
