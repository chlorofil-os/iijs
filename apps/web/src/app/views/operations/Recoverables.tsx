/** Commission, what cut and pay left owing (COM-04): the amounts, and recording a receivable that was paid in another system. */
import { useState } from "react";
import { formatAmount, formatDate } from "../../locale";
import { t } from "../../strings";
import { Button, Chip, type Column, DataTable, fieldErrors, Loading, Panel, ProblemBanner, TextField, type Tone, useAction, useLoad } from "../common";
import { listRecoverables, type RecoverableRow, settleRecoverable } from "./api";
import { Pages, PartnerFilter, word } from "./parts";

const TONES: Readonly<Record<RecoverableRow["state"], Tone>> = { receivable: "warning", unbatched: "info", in_batch: "info", settled: "success", recovered: "success" };

/** Finance records that a receivable was paid outside the payouts; no money is moved here. */
function Settle({ row, onClose, onDone }: { row: RecoverableRow; onClose: () => void; onDone: () => void }) {
  const [on, setOn] = useState("");
  const [reference, setReference] = useState("");
  const action = useAction();
  const save = async () => {
    if ((await action.run(() => settleRecoverable(row.recoverable_id, { settled_on: on.trim(), reference: reference.trim() }))) !== undefined) onDone();
  };
  return (
    <Panel title={`${t("owed.settle")}: ${row.partner_code}, ${formatAmount(row.recoverable_amount)}`} onClose={onClose}>
      <TextField label={t("owed.settledOn")} value={on} onChange={setOn} errors={fieldErrors(action.error, "settled_on")} />
      <TextField label={t("owed.reference")} value={reference} onChange={setReference} errors={fieldErrors(action.error, "reference")} />
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending || on.trim() === "" || reference.trim() === ""} onClick={() => void save()}>{t("common.save")}</Button>
      </div>
    </Panel>
  );
}

export function Recoverables({ isFinance }: { isFinance: boolean }) {
  const [partner, setPartner] = useState<string | undefined>();
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const [settling, setSettling] = useState<RecoverableRow | undefined>();
  const after = pages[pages.length - 1];
  const [list, reload] = useLoad((signal) => listRecoverables(partner, after, signal), `owed:${partner ?? ""}:${after ?? ""}`);
  const settle: readonly Column<RecoverableRow>[] = isFinance
    ? [{ key: "settle", label: t("common.actions"), render: (row) => (row.state === "receivable" ? <Button variant="ghost" onClick={() => setSettling(row)}>{t("owed.settle")}</Button> : null) }]
    : [];
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("owed.intro")}</p>
      {isFinance ? <PartnerFilter onChange={(next) => {
        setPages([undefined]);
        setPartner(next);
      }} /> : null}
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<RecoverableRow> rows={list.data.data} rowKey={(row) => row.recoverable_id} empty={t("owed.none")} columns={[
            { key: "since", label: t("owed.since"), render: (row) => formatDate(row.created_at) },
            { key: "partner", label: t("policies.partner"), render: (row) => row.partner_code },
            { key: "kind", label: t("owed.kind"), render: (row) => word("owed.kind", row.recoverable_kind) },
            { key: "amount", label: t("owed.amount"), align: "right", render: (row) => formatAmount(row.recoverable_amount) },
            { key: "state", label: t("owed.state"), render: (row) => <Chip label={word("owed.state", row.state)} tone={TONES[row.state]} /> },
            ...settle,
          ]} />
          <Pages pages={pages} next={list.data.meta?.next} onChange={setPages} />
        </>
      ) : null}
      {settling === undefined ? null : <Settle key={settling.recoverable_id} row={settling} onClose={() => setSettling(undefined)} onDone={() => {
        setSettling(undefined);
        reload();
      }} />}
    </div>
  );
}
