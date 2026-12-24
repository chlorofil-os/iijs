// WEB-10 admin (specs/19 "## WEB-10" behaviour 2; doc 05 `iam.method_policies`; OQ-39): sign-in
// policies per role and per step-up action: allowed and recommended methods (recommendations only,
// never restrictions), second factor, idle and absolute session age, step-up window. Super admin,
// step-up and audited on the server. The server checks the rules (MFA needs a second-factor
// method, idle ≤ absolute); its field errors show inline.
import { useState } from "react";
import { t, tf } from "../../strings";
import { Button, CheckField, Chip, DataTable, fieldErrors, Loading, Panel, ProblemBanner, TextField, useAction, useLoad } from "../common";
import { listPolicies, type MethodPolicy, patchPolicy, PRIMARY_METHODS, SECOND_METHODS } from "./api";
import { durationText, methodLabel, roleLabel, secondsOf } from "./format";
import { useHideOnForbidden } from "./hidden";

function MethodChecks({ label, all, chosen, onChange }: { label: string; all: readonly string[]; chosen: readonly string[]; onChange: (next: readonly string[]) => void }) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">{label}</legend>
      <div className="grid grid-cols-2 gap-x-4">
        {all.map((m) => (
          <CheckField key={m} label={methodLabel(m)} checked={chosen.includes(m)} onChange={(on) => onChange(on ? [...chosen, m] : chosen.filter((x) => x !== m))} />
        ))}
      </div>
    </fieldset>
  );
}

function EditPolicy({ policy, onClose, onDone }: { policy: MethodPolicy; onClose: () => void; onDone: () => void }) {
  const [draft, setDraft] = useState<MethodPolicy>(policy);
  const action = useAction();
  const isRole = policy.policy_scope === "role";
  const set = (changes: Partial<MethodPolicy>) => setDraft({ ...draft, ...changes });
  const [times, setTimes] = useState({ idle: durationText(policy.session_idle_max_age_seconds), absolute: durationText(policy.session_max_age_seconds), window: durationText(policy.step_up_window_seconds) });
  const [idle, absolute, window] = [secondsOf(times.idle), secondsOf(times.absolute), secondsOf(times.window)];
  const readable = isRole ? idle !== undefined && absolute !== undefined : window !== undefined;
  const save = async () => {
    const wanted: Partial<MethodPolicy> = { ...draft, ...(isRole ? { session_idle_max_age_seconds: idle ?? null, session_max_age_seconds: absolute ?? null } : { step_up_window_seconds: window ?? null }) };
    const changes = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(policy[key as keyof MethodPolicy])));
    if (Object.keys(changes).length === 0) return onClose();
    const saved = await action.run(() => patchPolicy(policy, changes));
    if (saved !== undefined) onDone();
  };
  return (
    <Panel title={tf("admin.policies.editTitle", { subject: isRole ? roleLabel(policy.subject_name) : policy.subject_name })} onClose={onClose}>
      {isRole ? (
        <>
          <MethodChecks
            label={t("admin.policies.primary")}
            all={PRIMARY_METHODS}
            chosen={draft.primary_authentication_methods ?? []}
            onChange={(next) => set({ primary_authentication_methods: next })}
          />
          <MethodChecks
            label={t("admin.policies.recommended")}
            all={PRIMARY_METHODS}
            chosen={draft.recommended_authentication_methods ?? []}
            onChange={(next) => set({ recommended_authentication_methods: next })}
          />
          <p className="text-xs text-muted-foreground">{t("admin.policies.recommendedHint")}</p>
          <CheckField label={t("admin.policies.mfa")} checked={draft.is_multi_factor_required === true} onChange={(on) => set({ is_multi_factor_required: on })} />
        </>
      ) : null}
      <MethodChecks label={t("admin.policies.second")} all={SECOND_METHODS} chosen={draft.second_factor_methods ?? []} onChange={(next) => set({ second_factor_methods: next })} />
      {isRole ? (
        <>
          <TextField
            label={t("admin.policies.idle")}
            value={times.idle}
            onChange={(v) => setTimes({ ...times, idle: v })}
            hint={t("admin.policies.intervalHint")}
            errors={fieldErrors(action.error, "session_idle_max_age_seconds")}
          />
          <TextField
            label={t("admin.policies.absolute")}
            value={times.absolute}
            onChange={(v) => setTimes({ ...times, absolute: v })}
            hint={t("admin.policies.intervalHint")}
            errors={fieldErrors(action.error, "session_max_age_seconds")}
          />
        </>
      ) : (
        <TextField
          label={t("admin.policies.window")}
          value={times.window}
          onChange={(v) => setTimes({ ...times, window: v })}
          hint={t("admin.policies.intervalHint")}
          errors={fieldErrors(action.error, "step_up_window_seconds")}
        />
      )}
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending || !readable} onClick={() => void save()}>
          {t("common.save")}
        </Button>
      </div>
    </Panel>
  );
}

const methods = (list: readonly string[] | undefined) => (
  <div className="flex flex-wrap gap-1">
    {(list ?? []).map((m) => (
      <Chip key={m} label={methodLabel(m)} />
    ))}
  </div>
);

export function AuthPolicies({ readOnly, onForbidden }: { readOnly: boolean; onForbidden: (error: unknown) => boolean }) {
  const [list, reload] = useLoad((signal) => listPolicies(signal), "auth-policies");
  const [editing, setEditing] = useState<MethodPolicy | undefined>(undefined);
  if (useHideOnForbidden(list, onForbidden)) return null;
  if (list.status === "loading") return <Loading />;
  if (list.status === "error") return <ProblemBanner error={list.error} />;
  const roles = list.data.filter((p) => p.policy_scope === "role");
  const actions = list.data.filter((p) => p.policy_scope === "action");
  const edit = (p: MethodPolicy) => (
    <Button variant="ghost" disabled={readOnly} onClick={() => setEditing(p)}>
      {t("admin.policies.edit")}
    </Button>
  );
  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">{t("admin.policies.roles")}</h3>
      <DataTable<MethodPolicy>
        rows={roles}
        rowKey={(p) => `role:${p.subject_name}`}
        empty={t("admin.policies.none")}
        columns={[
          { key: "role", label: t("admin.policies.role"), render: (p) => roleLabel(p.subject_name) },
          { key: "primary", label: t("admin.policies.primary"), render: (p) => methods(p.primary_authentication_methods) },
          { key: "recommended", label: t("admin.policies.recommended"), render: (p) => methods(p.recommended_authentication_methods) },
          { key: "mfa", label: t("admin.policies.mfa"), render: (p) => (p.is_multi_factor_required === true ? t("common.yes") : t("common.no")) },
          { key: "idle", label: t("admin.policies.idle"), render: (p) => durationText(p.session_idle_max_age_seconds) },
          { key: "absolute", label: t("admin.policies.absolute"), render: (p) => durationText(p.session_max_age_seconds) },
          { key: "edit", label: t("common.actions"), render: edit },
        ]}
      />
      <h3 className="text-sm font-semibold">{t("admin.policies.actions")}</h3>
      <DataTable<MethodPolicy>
        rows={actions}
        rowKey={(p) => `action:${p.subject_name}`}
        empty={t("admin.policies.none")}
        columns={[
          { key: "action", label: t("admin.policies.action"), render: (p) => <span className="font-mono text-xs">{p.subject_name}</span> },
          { key: "second", label: t("admin.policies.second"), render: (p) => methods(p.second_factor_methods) },
          { key: "window", label: t("admin.policies.window"), render: (p) => durationText(p.step_up_window_seconds) },
          { key: "edit", label: t("common.actions"), render: edit },
        ]}
      />
      {editing === undefined ? null : (
        <EditPolicy
          policy={editing}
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
