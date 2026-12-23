// WEB-10 admin (specs/19 "## WEB-10" behaviour 1; FR-A3): users and roles. Invite, assign roles,
// disable (the server revokes the user's sessions). Every change needs a step-up (`user_admin`),
// asked through the WEB-06 modal by WEB-02. There is no credential field: an admin can never set or
// see one.
import type { FullContext } from "@chlorofil-os/core";
import { useState } from "react";
import { formatDate } from "../../locale";
import { t, tf } from "../../strings";
import { Button, CheckField, Chip, DataTable, fieldErrors, Loading, Modal, ProblemBanner, TextField, useAction, useLoad } from "../common";
import { disableUser, inviteUser, listUsers, ROLES, setRoles, type UserRow } from "./api";
import { roleLabel } from "./format";
import { useHideOnForbidden } from "./hidden";

function RolePicker({ roles, onChange }: { roles: readonly string[]; onChange: (roles: readonly string[]) => void }) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{t("admin.users.roles")}</legend>
      <div className="grid grid-cols-2 gap-x-4">
        {ROLES.map((role) => (
          <CheckField
            key={role}
            label={roleLabel(role)}
            checked={roles.includes(role)}
            onChange={(on) => onChange(on ? [...roles, role] : roles.filter((r) => r !== role))}
          />
        ))}
      </div>
    </fieldset>
  );
}

function InviteDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const [roles, setRolesState] = useState<readonly string[]>([]);
  const action = useAction();
  const ready = name.trim() !== "" && (mobile.trim() !== "" || email.trim() !== "") && roles.length > 0;
  const send = async () => {
    const user = await action.run(() => inviteUser({ full_name: name, mobile_number: mobile, email_address: email, roles }));
    if (user !== undefined) onDone();
  };
  return (
    <Modal title={t("admin.users.invite")} onClose={onClose}>
      <TextField label={t("admin.users.name")} value={name} onChange={setName} errors={fieldErrors(action.error, "full_name")} />
      <TextField label={t("admin.users.mobile")} value={mobile} onChange={setMobile} inputMode="tel" hint={t("admin.users.mobileHint")} errors={fieldErrors(action.error, "mobile")} />
      <TextField label={t("admin.users.email")} value={email} onChange={setEmail} inputMode="email" errors={fieldErrors(action.error, "email")} />
      <RolePicker roles={roles} onChange={setRolesState} />
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={!ready || action.pending} onClick={() => void send()}>
          {t("admin.users.sendInvite")}
        </Button>
      </div>
    </Modal>
  );
}

function RolesDialog({ user, onClose, onDone }: { user: UserRow; onClose: () => void; onDone: () => void }) {
  const [roles, setRolesState] = useState<readonly string[]>(user.roles);
  const action = useAction();
  const save = async () => {
    const saved = await action.run(() => setRoles(user.id, roles));
    if (saved !== undefined) onDone();
  };
  return (
    <Modal title={tf("admin.users.rolesOf", { name: user.full_name })} onClose={onClose}>
      <RolePicker roles={roles} onChange={setRolesState} />
      <ProblemBanner error={action.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={action.pending} onClick={() => void save()}>
          {t("common.save")}
        </Button>
      </div>
    </Modal>
  );
}

const STATUS_TONES = { active: "success", invited: "info", disabled: "neutral", anonymised: "neutral" } as const;

export function Users({ ctx, onForbidden }: { ctx: Pick<FullContext<unknown>, "confirm" | "readOnly">; onForbidden: (error: unknown) => boolean }) {
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [pages, setPages] = useState<readonly (string | undefined)[]>([undefined]);
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<UserRow | undefined>(undefined);
  const after = pages[pages.length - 1];
  const [list, reload] = useLoad((signal) => listUsers(applied, after, signal), `users:${applied}:${after ?? ""}`);
  const action = useAction();

  if (useHideOnForbidden(list, onForbidden)) return null;

  const disable = async (user: UserRow) => {
    const sure = await ctx.confirm({
      title: t("admin.users.disableTitle"),
      message: tf("admin.users.disableBody", { name: user.full_name }),
      confirmLabel: t("admin.users.disable"),
      destructive: true,
    });
    if (!sure) return;
    const done = await action.run(async () => {
      await disableUser(user.id, t("admin.users.disableReason"));
      return true;
    });
    if (done === true) reload();
  };
  const contact = (u: UserRow) => [u.mobile_number, u.email_address].filter((c): c is string => typeof c === "string" && c !== "").join(" · ");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <form
          className="flex flex-1 flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setPages([undefined]);
            setApplied(query);
          }}
        >
          <div className="min-w-64 flex-1">
            <TextField label={t("admin.users.search")} value={query} onChange={setQuery} />
          </div>
          <Button type="submit">{t("common.apply")}</Button>
        </form>
        <Button variant="primary" disabled={ctx.readOnly} onClick={() => setInviting(true)}>
          {t("admin.users.invite")}
        </Button>
      </div>
      <ProblemBanner error={action.error} />
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <>
          <DataTable<UserRow>
            rows={list.data.data}
            rowKey={(u) => u.id}
            empty={t("admin.users.none")}
            columns={[
              { key: "name", label: t("admin.users.name"), render: (u) => u.full_name },
              { key: "contact", label: t("admin.users.contact"), render: contact },
              { key: "roles", label: t("admin.users.roles"), render: (u) => <div className="flex flex-wrap gap-1">{u.roles.map((r) => <Chip key={r} label={roleLabel(r)} />)}</div> },
              {
                key: "status",
                label: t("admin.users.status"),
                render: (u) => <Chip label={u.status} tone={STATUS_TONES[u.status as keyof typeof STATUS_TONES] ?? "neutral"} />,
              },
              { key: "created", label: t("admin.users.created"), render: (u) => (u.created_at === undefined ? "" : formatDate(u.created_at)) },
              {
                key: "actions",
                label: t("common.actions"),
                render: (u) => (
                  <div className="flex flex-wrap gap-1">
                    <Button variant="ghost" disabled={ctx.readOnly || u.status === "anonymised"} onClick={() => setEditing(u)}>
                      {t("admin.users.editRoles")}
                    </Button>
                    <Button variant="ghost" disabled={ctx.readOnly || action.pending || u.status === "disabled" || u.status === "anonymised"} onClick={() => void disable(u)}>
                      {t("admin.users.disable")}
                    </Button>
                  </div>
                ),
              },
            ]}
          />
          <div className="flex gap-2">
            {pages.length > 1 ? <Button onClick={() => setPages(pages.slice(0, -1))}>{t("common.previous")}</Button> : null}
            {list.data.meta?.next ? <Button onClick={() => setPages([...pages, list.data.meta?.next ?? undefined])}>{t("common.next")}</Button> : null}
          </div>
        </>
      ) : null}
      {inviting ? (
        <InviteDialog
          onClose={() => setInviting(false)}
          onDone={() => {
            setInviting(false);
            reload();
          }}
        />
      ) : null}
      {editing === undefined ? null : (
        <RolesDialog
          user={editing}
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
