// WEB-06 auth-ui (specs/19 "## WEB-06" behaviour 5; doc 07 §5.1): the second factor of a role with
// `is_multi_factor_required`, after the primary method left the session at `auth_level 1`: a
// passkey with user verification, an authenticator code, or a recovery code. A user who holds no factor yet
// enrols one here (behaviour 6): its first passkey or authenticator raises the session to auth_level 2.
import { useEffect, useState } from "react";
import { t } from "../strings";
import { Button, ProblemBanner, useAction } from "../views/common";
import { getMe, passkeySignIn, passkeySignInOptions, verifyRecoveryCode, verifyTotp } from "./auth-api";
import { PasskeyEnrol, TotpEnrol } from "./Enrol";
import { hasSecondFactor } from "./factors";
import { AuthFrame, CodeEntry } from "./parts";
import { getAssertion, isWebAuthnCancel, passkeysSupported } from "./webauthn";

type Way = "choose" | "totp" | "recovery" | "enrolPasskey" | "enrolTotp";

/** Calls `onDone` once the session is at `auth_level 2`. */
export function SecondFactor({ onDone }: { onDone: () => void }) {
  const [way, setWay] = useState<Way>("choose");
  const action = useAction();

  // Without any factor there is nothing to ask for: enrol one instead. If /me fails, ask as before.
  useEffect(() => {
    const abort = new AbortController();
    getMe(abort.signal).then(
      (me) => {
        if (!hasSecondFactor(me.factors)) setWay(passkeysSupported() ? "enrolPasskey" : "enrolTotp");
      },
      () => undefined,
    );
    return () => abort.abort();
  }, []);

  if (way === "enrolPasskey") {
    return (
      <AuthFrame title={t("auth.second.setupTitle")}>
        <p className="text-sm text-muted-foreground">{t("auth.second.setupBody")}</p>
        <PasskeyEnrol submitLabel={t("auth.invite.passkeyAdd")} onDone={onDone} />
        <Button variant="ghost" className="w-full" onClick={() => setWay("enrolTotp")}>
          {t("auth.invite.useTotp")}
        </Button>
      </AuthFrame>
    );
  }
  if (way === "enrolTotp") {
    return (
      <AuthFrame title={t("auth.second.setupTitle")}>
        <p className="text-sm text-muted-foreground">{t("auth.second.setupBody")}</p>
        <TotpEnrol onDone={onDone} />
        {passkeysSupported() ? (
          <Button variant="ghost" className="w-full" onClick={() => setWay("enrolPasskey")}>
            {t("auth.invite.usePasskey")}
          </Button>
        ) : null}
      </AuthFrame>
    );
  }

  const withPasskey = async () => {
    const done = await action.run(async () => {
      const options = await passkeySignInOptions();
      try {
        return await passkeySignIn(await getAssertion(options));
      } catch (error) {
        if (isWebAuthnCancel(error)) return undefined;
        throw error;
      }
    });
    if (done !== undefined) onDone();
  };

  if (way === "totp") {
    return (
      <AuthFrame title={t("auth.second.title")}>
        <CodeEntry
          label={t("auth.second.totpLabel")}
          onVerify={async (code) => {
            await verifyTotp(code);
            onDone();
          }}
        />
        <Button variant="ghost" className="w-full" onClick={() => setWay("choose")}>
          {t("auth.second.other")}
        </Button>
      </AuthFrame>
    );
  }
  if (way === "recovery") {
    return (
      <AuthFrame title={t("auth.second.title")}>
        <CodeEntry
          label={t("auth.second.recoveryLabel")}
          numeric={false}
          onVerify={async (code) => {
            await verifyRecoveryCode(code);
            onDone();
          }}
        />
        <Button variant="ghost" className="w-full" onClick={() => setWay("choose")}>
          {t("auth.second.other")}
        </Button>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title={t("auth.second.title")}>
      <p className="text-sm text-muted-foreground">{t("auth.second.body")}</p>
      <ProblemBanner error={action.error} />
      <div className="space-y-2">
        {passkeysSupported() ? (
          <Button variant="primary" className="w-full" disabled={action.pending} onClick={() => void withPasskey()}>
            {t("auth.second.passkey")}
          </Button>
        ) : null}
        <Button className="w-full" onClick={() => setWay("totp")}>
          {t("auth.second.totp")}
        </Button>
        <Button variant="ghost" className="w-full" onClick={() => setWay("recovery")}>
          {t("auth.second.recovery")}
        </Button>
      </div>
    </AuthFrame>
  );
}
