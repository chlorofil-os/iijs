// WEB-10 admin (specs/19 "## WEB-10" behaviour 5; doc 05 `platform.audit_log`): the audit log,
// filtered by actor, entity, action and period, newest first, server-paginated. PII fields carry
// field names only (the server never sends their values), so the changes column shows what it got.
import { type FormEvent, useState } from "react";
import { t } from "../../strings";
import { Button, DataTable, Loading, ProblemBanner, TextField, useLoad } from "../common";
import { type AuditFilter, type AuditRow, listAudit } from "./api";
import { useHideOnForbidden } from "./hidden";

const EMPTY: AuditFilter = { actor: "", entityType: "", entityId: "", action: "", from: "", to: "" };

/** `field_changes` as `field: before → after` lines; a bare name (PII) stays a name. */
function changes(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ");
  if (typeof value !== "object") return String(value);
  return Object.entries(value as Record<string, unknown>)
    .map(([field, change]) => {
      const { old, new: now } = (change ?? {}) as { old?: unknown; new?: unknown };
      return old === undefined && now === undefined ? field : `${field}: ${JSON.stringify(old ?? null)} → ${JSON.stringify(now ?? null)}`;
    })
    .join("; ");
}

const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-IN");
};

export function AuditLog({ onForbidden }: { onForbidden: (error: unknown) => boolean }) {
  const [draft, setDraft] = useState<AuditFilter>(EMPTY);
  const [filter, setFilter] = useState<AuditFilter>(EMPTY);
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const after = pages[pages.length - 1];
  const [list] = useLoad((signal) => listAudit(filter, after, signal), `audit:${JSON.stringify(filter)}:${after ?? ""}`);
  if (useHideOnForbidden(list, onForbidden)) return null;

  const apply = (event: FormEvent) => {
    event.preventDefault();
    setPages([undefined]);
    setFilter(draft);
  };
  const field = (key: keyof AuditFilter, label: string, type = "text") => (
    <TextField label={label} type={type} value={draft[key]} onChange={(v) => setDraft({ ...draft, [key]: v })} />
  );

  return (
    <div className="space-y-3">
      <form className="grid gap-2 sm:grid-cols-3" onSubmit={apply}>
        {field("actor", t("admin.audit.actor"))}
        {field("entityType", t("admin.audit.entityType"))}
        {field("entityId", t("admin.audit.entityId"))}
        {field("action", t("admin.audit.action"))}
        {field("from", t("admin.period.from"), "date")}
        {field("to", t("admin.period.to"), "date")}
        <div className="flex gap-2 sm:col-span-3">
          <Button type="submit" variant="primary">
            {t("common.apply")}
          </Button>
          <Button
            onClick={() => {
              setDraft(EMPTY);
              setPages([undefined]);
              setFilter(EMPTY);
            }}
          >
            {t("admin.audit.clear")}
          </Button>
        </div>
      </form>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<AuditRow>
            rows={list.data.data}
            rowKey={(r) => String(r.audit_log_id)}
            empty={t("admin.audit.none")}
            columns={[
              { key: "when", label: t("admin.audit.when"), render: (r) => when(r.occurred_at) },
              { key: "actor", label: t("admin.audit.actor"), render: (r) => [r.actor_user_id ?? t("admin.audit.noActor"), r.actor_role_name].filter(Boolean).join(" · ") },
              { key: "action", label: t("admin.audit.action"), render: (r) => <span className="font-mono text-xs">{r.action_name}</span> },
              { key: "entity", label: t("admin.audit.entity"), render: (r) => [r.entity_type, r.entity_id].filter(Boolean).join(" ") },
              { key: "changes", label: t("admin.audit.changes"), render: (r) => <span className="break-all text-xs">{[changes(r.field_changes), Object.entries(r.metadata ?? {}).map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join("; ")].filter(Boolean).join("; ")}</span> },
              { key: "request", label: t("admin.audit.request"), render: (r) => <span className="font-mono text-xs">{r.request_id ?? ""}</span> },
            ]}
          />
          <div className="flex gap-2">
            {pages.length > 1 ? <Button onClick={() => setPages(pages.slice(0, -1))}>{t("common.previous")}</Button> : null}
            {list.data.meta?.next ? <Button onClick={() => setPages([...pages, list.data.meta?.next ?? undefined])}>{t("common.next")}</Button> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
