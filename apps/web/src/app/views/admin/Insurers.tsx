// WEB-10 admin (specs/19 "## WEB-10" behaviour 4; OQ-26): the insurer master list, inactive ones
// included: add, rename (the slug is kept), lines of business, logo, active flag. Audited on the
// server.
import { useState } from "react";
import { t, tf } from "../../strings";
import { Button, CheckField, Chip, DataTable, fieldErrors, Loading, Panel, ProblemBanner, TextField, useAction, useLoad } from "../common";
import { addInsurer, type AdminInsurer, listAllInsurers, patchInsurer, uploadLogo } from "./api";
import { useHideOnForbidden } from "./hidden";

const LOBS = ["motor", "health", "non_motor"] as const;

function LobPicker({ lobs, onChange }: { lobs: readonly string[]; onChange: (next: readonly string[]) => void }) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">{t("admin.insurers.lobs")}</legend>
      <div className="flex flex-wrap gap-x-4">
        {LOBS.map((lob) => (
          <CheckField key={lob} label={t(`admin.lob.${lob}`)} checked={lobs.includes(lob)} onChange={(on) => onChange(on ? [...lobs, lob] : lobs.filter((l) => l !== lob))} />
        ))}
      </div>
    </fieldset>
  );
}

function AddDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [lobs, setLobs] = useState<readonly string[]>(["motor"]);
  const action = useAction();
  const add = async () => {
    const added = await action.run(() => addInsurer({ name, slug, lobs }));
    if (added !== undefined) onDone();
  };
  return (
    <Panel title={t("admin.insurers.add")} onClose={onClose}>
      <TextField label={t("admin.insurers.name")} value={name} onChange={setName} errors={fieldErrors(action.error, "name")} />
      <TextField label={t("admin.insurers.slug")} value={slug} onChange={setSlug} hint={t("admin.insurers.slugHint")} errors={fieldErrors(action.error, "slug")} />
      <LobPicker lobs={lobs} onChange={setLobs} />
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending || name.trim() === "" || slug.trim() === "" || lobs.length === 0} onClick={() => void add()}>
          {t("admin.insurers.add")}
        </Button>
      </div>
    </Panel>
  );
}

function EditDialog({ insurer, onClose, onDone }: { insurer: AdminInsurer; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(insurer.name);
  const [lobs, setLobs] = useState<readonly string[]>(insurer.lobs);
  const [active, setActive] = useState(insurer.is_active !== false);
  const [logo, setLogo] = useState<File | undefined>(undefined);
  const action = useAction();
  const save = async () => {
    const done = await action.run(async () => {
      await patchInsurer(insurer.id, { name: name.trim(), lobs, is_active: active });
      if (logo !== undefined) await uploadLogo(insurer.id, logo);
      return true;
    });
    if (done === true) onDone();
  };
  return (
    <Panel title={tf("admin.insurers.editTitle", { slug: insurer.slug })} onClose={onClose}>
      <TextField label={t("admin.insurers.name")} value={name} onChange={setName} errors={fieldErrors(action.error, "name")} />
      <LobPicker lobs={lobs} onChange={setLobs} />
      <CheckField label={t("admin.insurers.active")} checked={active} onChange={setActive} />
      <label className="block space-y-1 text-sm">
        <span className="font-medium">{t("admin.insurers.logo")}</span>
        <input type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" className="block" onChange={(e) => setLogo(e.target.files?.[0] ?? undefined)} />
      </label>
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending || name.trim() === "" || lobs.length === 0} onClick={() => void save()}>
          {t("common.save")}
        </Button>
      </div>
    </Panel>
  );
}

export function Insurers({ readOnly, onForbidden }: { readOnly: boolean; onForbidden: (error: unknown) => boolean }) {
  const [list, reload] = useLoad((signal) => listAllInsurers(signal), "insurers");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AdminInsurer | undefined>(undefined);
  if (useHideOnForbidden(list, onForbidden)) return null;
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button variant="primary" disabled={readOnly} onClick={() => setAdding(true)}>
          {t("admin.insurers.add")}
        </Button>
      </div>
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <DataTable<AdminInsurer>
          rows={list.data}
          rowKey={(i) => i.id}
          empty={t("admin.insurers.none")}
          columns={[
            {
              key: "logo",
              label: t("admin.insurers.logo"),
              render: (i) => (i.logo_url === undefined ? null : <img src={i.logo_url} alt="" className="h-8 w-auto" />),
            },
            { key: "name", label: t("admin.insurers.name"), render: (i) => i.name },
            { key: "slug", label: t("admin.insurers.slug"), render: (i) => <span className="font-mono text-xs">{i.slug}</span> },
            { key: "lobs", label: t("admin.insurers.lobs"), render: (i) => i.lobs.map((l) => t(`admin.lob.${l}`)).join(", ") },
            {
              key: "active",
              label: t("admin.insurers.status"),
              render: (i) => (i.is_active === false ? <Chip label={t("admin.insurers.inactive")} /> : <Chip label={t("admin.insurers.activeChip")} tone="success" />),
            },
            {
              key: "edit",
              label: t("common.actions"),
              render: (i) => (
                <Button variant="ghost" disabled={readOnly} onClick={() => setEditing(i)}>
                  {t("admin.insurers.edit")}
                </Button>
              ),
            },
          ]}
        />
      ) : null}
      {adding ? (
        <AddDialog
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            reload();
          }}
        />
      ) : null}
      {editing === undefined ? null : (
        <EditDialog
          insurer={editing}
          onClose={() => setEditing(undefined)}
          onDone={() => {
            setEditing(undefined);
            reload();
          }}
        />
      )}
    </div>
  );
}
