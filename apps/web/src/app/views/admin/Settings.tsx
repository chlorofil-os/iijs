// WEB-10 admin (specs/19 "## WEB-10" behaviour 3; doc 05 `platform.settings`; OQ-30): site
// settings: branding, support and grievance contacts, IRDAI licence text, notice version, feature
// flags, company legal details, quote validity days, reminder cadence. Each key is edited by the
// type of its stored value (text, number, on/off, a field each for a group of numbers and switches, or
// JSON for any other structured value); only changed keys are sent. Other keys show under "Other".
import { useState } from "react";
import { type StringKey, t, tf } from "../../strings";
import { Button, CheckField, Loading, Notice, ProblemBanner, Section, TextField, useAction, useLoad } from "../common";
import { getSettings, patchSettings } from "./api";
import { useHideOnForbidden } from "./hidden";

const GROUPS: readonly { readonly title: StringKey; readonly keys: readonly string[] }[] = [
  { title: "admin.settings.branding", keys: ["branding.app_config", "branding.landing_config", "i18n.locale_config"] },
  { title: "admin.settings.legal", keys: ["supplier.legal_name", "supplier.gstin", "supplier.pan", "supplier.state_code", "supplier.sac_code", "supplier.is_reverse_charge", "invoice.prefix"] },
  { title: "admin.settings.quotes", keys: ["quotes.validity_days", "quotes.share_links", "quotes.qr_verification_enabled", "mis.renewal_reminders_config"] },
  { title: "admin.settings.flags", keys: ["features.flags", "mis.partner_self_booking_enabled", "mis.virtual_hierarchy_enabled"] },
  { title: "admin.settings.oauth", keys: ["auth.oauth_providers", "auth.staff_oauth_domains", "notifications.email_otp_enabled"] },
];

type Draft = Readonly<Record<string, string | boolean>>;

/** The editor text of a stored value: strings as they are, numbers as digits, others as JSON. */
function toDraft(value: unknown): string | boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  return JSON.stringify(value, null, 2);
}

/** The value to store for an edited key, typed like the stored one; undefined when it cannot be read. */
function fromDraft(original: unknown, edited: string | boolean): { ok: true; value: unknown } | { ok: false } {
  if (typeof original === "boolean") return { ok: true, value: edited === true };
  if (typeof edited === "boolean") return { ok: true, value: edited };
  if (original === null) return { ok: true, value: edited.trim() === "" ? null : edited.trim() };
  if (typeof original === "string") return { ok: true, value: edited };
  if (typeof original === "number") {
    const n = Number(edited);
    return edited.trim() !== "" && Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(edited) as unknown };
  } catch {
    return { ok: false };
  }
}

/** The fields of a stored group that holds numbers and switches only; undefined for any other value. */
function flatParts(value: string, original: unknown): Record<string, number | boolean> | undefined {
  if (typeof original !== "object" || original === null || Array.isArray(original)) return undefined;
  const plain = Object.values(original);
  if (plain.length === 0 || !plain.every((part) => typeof part === "number" || typeof part === "boolean")) return undefined;
  try {
    return JSON.parse(value) as Record<string, number | boolean>;
  } catch {
    return undefined;
  }
}

function Editor({ name, original, value, onChange, invalid }: { name: string; original: unknown; value: string | boolean; onChange: (v: string | boolean) => void; invalid: boolean }) {
  if (typeof value === "boolean") return <CheckField label={name} checked={value} onChange={onChange} />;
  const parts = flatParts(value, original);
  if (parts !== undefined) {
    const set = (key: string, next: number | boolean) => onChange(JSON.stringify({ ...parts, [key]: next }, null, 2));
    return (
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{name}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {Object.entries(parts).map(([key, part]) => typeof part === "boolean"
            ? <CheckField key={key} label={key.replaceAll("_", " ")} checked={part} onChange={(next) => set(key, next)} />
            : <TextField key={key} label={key.replaceAll("_", " ")} value={String(part)} inputMode="numeric" onChange={(next) => set(key, Number(next.replace(/\D/g, "")))} />)}
        </div>
      </fieldset>
    );
  }
  const structured = typeof original === "object" && original !== null;
  if (!structured) {
    return <TextField label={name} value={value} onChange={onChange} inputMode={typeof original === "number" ? "numeric" : "text"} errors={invalid ? [t("admin.settings.invalid")] : []} />;
  }
  return (
    <label className="block space-y-1">
      <span className="block text-sm font-medium">{name}</span>
      <textarea
        className="block min-h-24 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid}
      />
      {invalid ? <span className="text-xs text-destructive">{t("admin.settings.invalidJson")}</span> : null}
    </label>
  );
}

function SettingsForm({ settings, readOnly, onSaved }: { settings: Readonly<Record<string, unknown>>; readOnly: boolean; onSaved: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, toDraft(v)])));
  const [saved, setSaved] = useState(false);
  const [moved, setMoved] = useState<readonly string[]>([]);
  const action = useAction();
  const changed = Object.keys(draft).filter((k) => draft[k] !== toDraft(settings[k]));
  const invalid = new Set(changed.filter((k) => !fromDraft(settings[k], draft[k] ?? "").ok));
  const known = new Set(GROUPS.flatMap((g) => g.keys));
  const other = Object.keys(settings).filter((k) => !known.has(k)).sort();

  const save = async () => {
    const changes: Record<string, unknown> = {};
    for (const key of changed) {
      const read = fromDraft(settings[key], draft[key] ?? "");
      if (read.ok) changes[key] = read.value;
    }
    const done = await action.run(async () => {
      const now = await getSettings();
      const moved = Object.keys(changes).filter((key) => JSON.stringify(now[key]) !== JSON.stringify(settings[key]));
      setMoved(moved);
      if (moved.length > 0) return false;
      await patchSettings(changes);
      return true;
    });
    if (done === true) {
      setSaved(true);
      onSaved();
    }
  };

  const editors = (keys: readonly string[]) =>
    keys
      .filter((k) => k in settings)
      .map((k) => (
        <Editor
          key={k}
          name={k}
          original={settings[k]}
          value={draft[k] ?? ""}
          invalid={invalid.has(k)}
          onChange={(v) => {
            setSaved(false);
            setDraft({ ...draft, [k]: v });
          }}
        />
      ));

  return (
    <div className="space-y-4">
      {GROUPS.map((group) => {
        const fields = editors(group.keys);
        return fields.length === 0 ? null : (
          <Section key={group.title} title={t(group.title)}>
            {fields}
          </Section>
        );
      })}
      {other.length === 0 ? null : <Section title={t("admin.settings.other")}>{editors(other)}</Section>}
      <ProblemBanner error={action.error} />
      {moved.length === 0 ? null : <Notice tone="warning">{tf("admin.settings.moved", { keys: moved.join(", ") })} <Button variant="ghost" onClick={onSaved}>{t("admin.settings.reload")}</Button></Notice>}
      {saved ? <Notice tone="success">{t("admin.settings.saved")}</Notice> : null}
      <Button variant="primary" disabled={readOnly || action.pending || changed.length === 0 || invalid.size > 0} onClick={() => void save()}>
        {t("admin.settings.save")}
      </Button>
    </div>
  );
}

export function Settings({ readOnly, onForbidden }: { readOnly: boolean; onForbidden: (error: unknown) => boolean }) {
  const [settings, reload] = useLoad((signal) => getSettings(signal), "settings");
  if (useHideOnForbidden(settings, onForbidden)) return null;
  if (settings.status === "loading") return <Loading />;
  if (settings.status === "error") return <ProblemBanner error={settings.error} />;
  return <SettingsForm key={JSON.stringify(settings.data)} settings={settings.data} readOnly={readOnly} onSaved={reload} />;
}
