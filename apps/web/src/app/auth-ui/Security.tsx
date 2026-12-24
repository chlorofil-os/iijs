// WEB-06 auth-ui (specs/19 "## WEB-06" behaviour 6; doc 07 §5.1; FR-A4): the full view of the `account` card:
// passkeys (list, add, rename, revoke), authenticator app (enrol with a QR shown once, remove),
// recovery codes (shown once), linked sign-in accounts and sessions (sign out one or everywhere).
// Removing the last usable factor is refused by the server with `last_factor`, shown with its
// explanation. Changes that need a step-up get it through the api-client's handler (StepUpModal).
import { useState } from "react";
import { isProblem } from "../api-client";
import { formatDate } from "../locale";
import { t, tf } from "../strings";
import { Button, Chip, copyText, DataTable, Loading, Notice, Panel, ProblemBanner, Section, TextField, useAction, useLoad } from "../views/common";
import {
  getMe,
  listPasskeys,
  listSessions,
  logout,
  regenerateRecoveryCodes,
  removeTotp,
  renamePasskey,
  revokePasskey,
  revokeSession,
  oauthProviders,
  startOauthLink,
  unlinkOauth,
} from "./auth-api";
import { YourData } from "./YourData";
import { PasskeyEnrol, TotpEnrol } from "./Enrol";
import { AUTH_PATHS, leaveTo } from "./nav";
import type { Me, Passkey, SessionRow } from "./types";

const when = (iso: string | null | undefined): string => {
  if (iso === null || iso === undefined || iso === "") return "—";
  try {
    return formatDate(iso);
  } catch {
    return iso;
  }
};

/** The failure of a factor removal, with the last-factor explanation. */
function FactorProblem({ error }: { error: unknown }) {
  if (isProblem(error, "last_factor")) return <Notice tone="warning">{t("auth.security.lastFactor")}</Notice>;
  return <ProblemBanner error={error} />;
}

function Passkeys() {
  const [list, reload] = useLoad((signal) => listPasskeys(signal), "passkeys");
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Passkey | undefined>(undefined);
  const [newName, setNewName] = useState("");
  const action = useAction();

  const revoke = async (passkey: Passkey) => {
    const done = await action.run(async () => {
      await revokePasskey(passkey.id);
      return true;
    });
    if (done === true) reload();
  };
  const rename = async () => {
    if (renaming === undefined) return;
    const done = await action.run(() => renamePasskey(renaming.id, newName));
    if (done !== undefined) {
      setRenaming(undefined);
      reload();
    }
  };

  return (
    <Section
      title={t("auth.security.passkeys")}
      actions={
        <Button variant="primary" onClick={() => setAdding(true)}>
          {t("auth.security.passkeyAdd")}
        </Button>
      }
    >
      <FactorProblem error={action.error} />
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <DataTable
          rows={list.data}
          rowKey={(p) => p.id}
          empty={t("auth.security.passkeysNone")}
          columns={[
            { key: "name", label: t("auth.security.deviceName"), render: (p) => p.device_name },
            { key: "created", label: t("auth.security.added"), render: (p) => when(p.created_at) },
            { key: "used", label: t("auth.security.lastUsed"), render: (p) => when(p.last_used_at) },
            {
              key: "actions",
              label: t("common.actions"),
              render: (p) => (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setNewName(p.device_name);
                      setRenaming(p);
                    }}
                  >
                    {t("auth.security.rename")}
                  </Button>
                  <Button variant="ghost" disabled={action.pending} onClick={() => void revoke(p)}>
                    {t("auth.security.revoke")}
                  </Button>
                </div>
              ),
            },
          ]}
        />
      ) : null}
      {adding ? (
        <Panel title={t("auth.security.passkeyAdd")} onClose={() => setAdding(false)}>
          <PasskeyEnrol
            onDone={() => {
              setAdding(false);
              reload();
            }}
          />
        </Panel>
      ) : null}
      {renaming === undefined ? null : (
        <Panel title={t("auth.security.rename")} onClose={() => setRenaming(undefined)}>
          <TextField label={t("auth.security.deviceName")} value={newName} onChange={setNewName} />
          <ProblemBanner error={action.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setRenaming(undefined)}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={action.pending || newName.trim() === ""} onClick={() => void rename()}>
              {t("common.save")}
            </Button>
          </div>
        </Panel>
      )}
    </Section>
  );
}

function Authenticator({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [enrolling, setEnrolling] = useState(false);
  const action = useAction();
  const enrolled = me.factors?.totp === true;
  const remove = async () => {
    const done = await action.run(async () => {
      await removeTotp();
      return true;
    });
    if (done === true) onChanged();
  };
  return (
    <Section
      title={t("auth.security.totp")}
      actions={
        enrolled ? (
          <Button disabled={action.pending} onClick={() => void remove()}>
            {t("auth.security.totpRemove")}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => setEnrolling(true)}>
            {t("auth.security.totpAdd")}
          </Button>
        )
      }
    >
      <p className="text-sm">{enrolled ? t("auth.security.totpOn") : t("auth.security.totpOff")}</p>
      <FactorProblem error={action.error} />
      {enrolling ? (
        <Panel title={t("auth.security.totpAdd")} onClose={() => setEnrolling(false)}>
          <TotpEnrol
            onDone={() => {
              setEnrolling(false);
              onChanged();
            }}
          />
        </Panel>
      ) : null}
    </Section>
  );
}

function RecoveryCodes({ me }: { me: Me }) {
  const [codes, setCodes] = useState<readonly string[] | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const action = useAction();
  const left = me.factors?.recovery_codes_left;
  const regenerate = async () => {
    const next = await action.run(() => regenerateRecoveryCodes());
    if (next !== undefined) {
      setCopied(false);
      setCodes(next);
    }
  };
  return (
    <Section
      title={t("auth.security.recovery")}
      actions={
        <Button disabled={action.pending} onClick={() => void regenerate()}>
          {t("auth.security.recoveryRegenerate")}
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        {left === undefined ? t("auth.security.recoveryBody") : tf("auth.security.recoveryLeft", { n: left })}
      </p>
      <ProblemBanner error={action.error} />
      {codes === undefined ? null : (
        <Panel title={t("auth.security.recoveryNew")} onClose={() => setCodes(undefined)}>
          <Notice tone="warning">{t("auth.security.recoveryWarning")}</Notice>
          <ul className="grid grid-cols-2 gap-2 font-mono text-sm">
            {codes.map((code) => (
              <li key={code} className="rounded bg-muted px-2 py-1">
                {code}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={() => void copyText(codes.join("\n")).then(setCopied)}>{copied ? t("common.copied") : t("common.copy")}</Button>
            <Button onClick={() => window.print()}>{t("common.print")}</Button>
            <Button variant="primary" onClick={() => setCodes(undefined)}>
              {t("auth.security.recoverySaved")}
            </Button>
          </div>
        </Panel>
      )}
    </Section>
  );
}

function LinkedAccounts({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const action = useAction();
  const [offered] = useLoad((signal) => oauthProviders(signal), "providers");
  const [returned] = useState(() => new URLSearchParams(window.location.search).get("oauth"));
  const linked = me.factors?.linked_accounts ?? [];
  const link = async (provider: string) => {
    const answer = await action.run(() => startOauthLink(provider));
    if (answer !== undefined) leaveTo(answer.authorization_url);
  };
  const unlink = async (provider: string) => {
    const done = await action.run(async () => {
      await unlinkOauth(provider);
      return true;
    });
    if (done === true) onChanged();
  };
  if (offered.status !== "ok" || offered.data.length === 0) return null;
  return (
    <Section title={t("auth.security.linked")}>
      <FactorProblem error={action.error} />
      {returned === "failed" ? <Notice tone="warning">{t("auth.security.linkFailed")}</Notice> : null}
      <ul className="space-y-2">
        {offered.data.map((provider) => {
          const account = linked.find((a) => a.provider === provider);
          return (
            <li key={provider} className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">
                {t(`auth.provider.${provider}`)}
                {account?.email === undefined ? null : <span className="text-muted-foreground"> · {account.email}</span>}
              </span>
              {account === undefined ? (
                <Button disabled={action.pending} onClick={() => void link(provider)}>
                  {t("auth.security.link")}
                </Button>
              ) : (
                <Button variant="ghost" disabled={action.pending} onClick={() => void unlink(provider)}>
                  {t("auth.security.unlink")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Sessions() {
  const [list, reload] = useLoad((signal) => listSessions(signal), "sessions");
  const action = useAction();
  const revoke = async (session: SessionRow) => {
    const done = await action.run(async () => {
      await revokeSession(session.id);
      return true;
    });
    if (done === true) {
      if (session.current === true) leaveTo(AUTH_PATHS.signIn);
      else reload();
    }
  };
  const everywhere = async () => {
    const done = await action.run(async () => {
      await logout(true);
      return true;
    });
    if (done === true) leaveTo(AUTH_PATHS.signIn);
  };
  return (
    <Section
      title={t("auth.security.sessions")}
      actions={
        <Button variant="danger" disabled={action.pending} onClick={() => void everywhere()}>
          {t("auth.security.signOutAll")}
        </Button>
      }
    >
      <ProblemBanner error={action.error} />
      {list.status === "loading" ? <Loading /> : null}
      {list.status === "error" ? <ProblemBanner error={list.error} /> : null}
      {list.status === "ok" ? (
        <DataTable
          rows={list.data}
          rowKey={(s) => s.id}
          empty={t("auth.security.sessionsNone")}
          columns={[
            {
              key: "device",
              label: t("auth.security.device"),
              render: (s) => (
                <span>
                  {s.device_label ?? s.user_agent ?? "—"} {s.current === true ? <Chip label={t("auth.security.thisDevice")} tone="info" /> : null}
                </span>
              ),
            },
            { key: "seen", label: t("auth.security.lastSeen"), render: (s) => when(s.last_seen_at) },
            { key: "idle", label: t("auth.security.idleExpiry"), render: (s) => when(s.idle_expires_at) },
            { key: "absolute", label: t("auth.security.absoluteExpiry"), render: (s) => when(s.absolute_expires_at) },
            {
              key: "actions",
              label: t("common.actions"),
              render: (s) => (
                <Button variant="ghost" disabled={action.pending} onClick={() => void revoke(s)}>
                  {t("auth.security.signOut")}
                </Button>
              ),
            },
          ]}
        />
      ) : null}
    </Section>
  );
}

export function Security() {
  const [me, reloadMe] = useLoad((signal) => getMe(signal), "me");
  const action = useAction();
  const signOut = async () => {
    const done = await action.run(async () => {
      await logout(false);
      return true;
    });
    if (done === true) leaveTo(AUTH_PATHS.signIn);
  };
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("auth.security.title")}</h2>
        <div className="flex gap-2">
          <Button disabled={action.pending} onClick={() => void signOut()}>
            {t("auth.security.signOutHere")}
          </Button>
        </div>
      </header>
      <ProblemBanner error={action.error} />
      {me.status === "loading" ? <Loading /> : null}
      {me.status === "error" ? <ProblemBanner error={me.error} /> : null}
      {me.status === "ok" ? (
        <>
          <Passkeys />
          <Authenticator me={me.data} onChanged={reloadMe} />
          <RecoveryCodes me={me.data} />
          <LinkedAccounts me={me.data} onChanged={reloadMe} />
          <Sessions />
          <YourData />
        </>
      ) : null}
    </div>
  );
}
