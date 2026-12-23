/** Pieces the console's screens share: a date field pattern, reasons, pages of a list and the documents of a partner or policy. */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type StringKey, t } from "../../strings";
import { Button, Chip, DataTable, Loading, Modal, ProblemBanner, Section, SelectField, TextField, type Tone, useAction, useLoad } from "../common";
import { partnerByCode, decideDocument, type DocumentRow, documentUrl, listDocuments, uploadDocument } from "./api";

/** The words for a code of the server, `prefix.code`. */
export const word = (prefix: string, code: string): string => t(`${prefix}.${code}` as StringKey) ?? code;
export const options = <V extends string>(prefix: string, codes: readonly V[]) => codes.map((value) => ({ value, label: word(prefix, value) }));

export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-4 border-b border-border py-1">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-medium">{value === null || value === "" ? "–" : value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Pages({ pages, next, onChange }: { pages: readonly (string | undefined)[]; next: string | null | undefined; onChange: (pages: readonly (string | undefined)[]) => void }) {
  return (
    <div className="flex gap-2">
      {pages.length > 1 ? <Button onClick={() => onChange(pages.slice(0, -1))}>{t("common.previous")}</Button> : null}
      {next ? <Button onClick={() => onChange([...pages, next])}>{t("common.next")}</Button> : null}
    </div>
  );
}

/** Hands what a view has read to its card, once per answer. */
export function useRead<T>(state: { readonly status: string; readonly data?: T }, onRead: (value: T) => void): void {
  const latest = useRef(onRead);
  latest.current = onRead;
  const { data } = state;
  useEffect(() => {
    if (data !== undefined) latest.current(data);
  }, [data]);
}

/** Asks for the reason that goes to the audit log, then runs `work`. */
export function ReasonDialog({ title, body, confirm, onClose, work, children, ready = true }: {
  title: string;
  body?: string;
  confirm: string;
  onClose: () => void;
  work: (reason: string) => Promise<unknown>;
  children?: ReactNode;
  ready?: boolean;
}) {
  const [reason, setReason] = useState("");
  const action = useAction();
  const run = async () => {
    const done = await action.run(async () => {
      await work(reason.trim());
      return true;
    });
    if (done === true) onClose();
  };
  return (
    <Modal title={title} onClose={onClose}>
      {body === undefined ? null : <p className="text-sm text-muted-foreground">{body}</p>}
      {children}
      <TextField label={t("console.reason")} value={reason} onChange={setReason} />
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={!ready || reason.trim() === "" || action.pending} onClick={() => void run()}>{confirm}</Button>
      </div>
    </Modal>
  );
}

const CHECK_TONES: Readonly<Record<DocumentRow["status"], Tone>> = { pending: "warning", verified: "success", rejected: "danger" };
const SCAN_TONES: Readonly<Record<DocumentRow["virus_scan_status"], Tone>> = { pending: "neutral", clean: "success", infected: "danger", error: "danger" };

/** The documents of `base` (`/partners/<id>` or `/policies/<id>`): view, upload and, where `canDecide`, verify or reject. */
export function DocumentsSection({ base, types, canUpload, canDecide, onChange }: { base: string; types: readonly string[]; canUpload: boolean; canDecide: boolean; onChange?: () => void }) {
  const [list, reload] = useLoad((signal) => listDocuments(base, signal), base);
  const [type, setType] = useState(types[0] ?? "");
  const [rejecting, setRejecting] = useState<string | undefined>();
  const action = useAction();
  const run = async (work: () => Promise<unknown>) => {
    const done = await action.run(async () => {
      await work();
      return true;
    });
    if (done !== true) return;
    reload();
    onChange?.();
  };
  const view = (id: string) => action.run(async () => window.open((await documentUrl(id)).url, "_blank", "noopener"));
  return (
    <Section title={t("docs.title")}>
      <ProblemBanner error={action.error} />
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <DataTable<DocumentRow>
          rows={list.data.data}
          rowKey={(row) => row.document_id}
          empty={t("docs.none")}
          columns={[
            { key: "type", label: t("docs.type"), render: (row) => word("docs.type", row.document_type) },
            { key: "version", label: t("docs.version"), render: (row) => row.version_number },
            { key: "scan", label: t("docs.scan"), render: (row) => <Chip label={word("docs.scan", row.virus_scan_status)} tone={SCAN_TONES[row.virus_scan_status]} /> },
            { key: "status", label: t("docs.status"), render: (row) => (
              <div>
                <Chip label={word("docs.status", row.status)} tone={CHECK_TONES[row.status]} />
                {row.rejection_reason === null ? null : <p className="text-xs text-muted-foreground">{row.rejection_reason}</p>}
              </div>
            ) },
            { key: "actions", label: t("common.actions"), render: (row) => (
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" onClick={() => void view(row.document_id)}>{t("docs.view")}</Button>
                {canDecide && row.status === "pending" ? (
                  <>
                    <Button variant="ghost" disabled={action.pending || row.virus_scan_status !== "clean"} onClick={() => void run(() => decideDocument(base, row.document_id, { status: "verified" }))}>{t("docs.verify")}</Button>
                    <Button variant="ghost" disabled={action.pending} onClick={() => setRejecting(row.document_id)}>{t("docs.reject")}</Button>
                  </>
                ) : null}
              </div>
            ) },
          ]}
        />
      ) : null}
      {canUpload ? (
        <div className="flex flex-wrap items-end gap-3">
          <SelectField label={t("docs.type")} value={type} options={options("docs.type", types)} onChange={setType} />
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("docs.file")}</span>
            <input type="file" accept="application/pdf,image/jpeg,image/png" disabled={action.pending} onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file !== undefined) void run(() => uploadDocument(base, type, file));
            }} />
          </label>
        </div>
      ) : null}
      {rejecting === undefined ? null : (
        <ReasonDialog title={t("docs.rejectTitle")} confirm={t("docs.reject")} onClose={() => setRejecting(undefined)}
          work={async (reason) => {
            await decideDocument(base, rejecting, { status: "rejected", reason });
            reload();
            onChange?.();
          }} />
      )}
    </Section>
  );
}

/** Narrows a list to the partner with a code; an empty field lifts it. */
export function PartnerFilter({ onChange }: { onChange: (partnerId: string | undefined) => void }) {
  const [code, setCode] = useState("");
  const [unknown, setUnknown] = useState(false);
  const action = useAction();
  const find = async () => {
    const found = code.trim() === "" ? undefined : await action.run(async () => (await partnerByCode(code)) ?? null);
    setUnknown(found === null);
    if (found !== null) onChange(found?.partner_id);
  };
  return (
    <form className="flex items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      void find();
    }}>
      <TextField label={t("policies.partnerCode")} value={code} onChange={setCode} errors={unknown ? [t("partners.none")] : []} />
      <Button type="submit" disabled={action.pending}>{t("common.apply")}</Button>
    </form>
  );
}
