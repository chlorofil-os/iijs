// WEB-06 auth-ui (specs/19 "## WEB-06" behaviour 4; doc 07 §5.1; FR-A2): invite acceptance. The
// invite link (`/invite#t=<token>`, *(confirm: path and fragment, doc 06 §2 names only the token)*)
// → an OTP to the mobile the admin recorded → set up a passkey, with an authenticator app as the
// fallback. No password field exists anywhere.
import { useState } from "react";
import { isProblem } from "../api-client";
import { t, tf } from "../strings";
import { Button, Notice, ProblemBanner, useAction } from "../views/common";
import { acceptInvite, resendAt, verifyOtp } from "./auth-api";
import { PasskeyEnrol, TotpEnrol } from "./Enrol";
import { leaveTo, takeFragmentToken } from "./nav";
import { AuthFrame, CodeEntry } from "./parts";
import type { Challenge } from "./types";
import { passkeysSupported } from "./webauthn";

type Stage =
  | { readonly kind: "start" }
  | { readonly kind: "code"; readonly challenge: Challenge }
  | { readonly kind: "passkey" }
  | { readonly kind: "totp" }
  | { readonly kind: "done" };

export function Invite() {
  const [token] = useState(takeFragmentToken);
  const [stage, setStage] = useState<Stage>({ kind: "start" });
  const action = useAction();

  if (token === undefined) {
    return (
      <AuthFrame title={t("auth.invite.title")}>
        <Notice tone="warning">{t("auth.invite.noToken")}</Notice>
      </AuthFrame>
    );
  }

  if (stage.kind === "code") {
    const { challenge } = stage;
    const at = resendAt(challenge);
    return (
      <AuthFrame title={t("auth.invite.codeTitle")}>
        <CodeEntry
          sentText={challenge.mobile_hint === undefined ? t("auth.invite.codeSent") : tf("auth.invite.codeSentTo", { mobile: challenge.mobile_hint })}
          onVerify={async (code) => {
            await verifyOtp(challenge.challenge_id, code);
            setStage(passkeysSupported() ? { kind: "passkey" } : { kind: "totp" });
          }}
          onResend={async () => {
            // A resend re-runs the accept, which sends a new code to the recorded mobile *(confirm)*.
            const next = await acceptInvite(token);
            setStage({ kind: "code", challenge: next });
            return resendAt(next);
          }}
          {...(at === undefined ? {} : { resendAtMs: at })}
        />
      </AuthFrame>
    );
  }

  if (stage.kind === "passkey") {
    return (
      <AuthFrame title={t("auth.invite.passkeyTitle")}>
        <p className="text-sm text-muted-foreground">{t("auth.invite.passkeyBody")}</p>
        <PasskeyEnrol submitLabel={t("auth.invite.passkeyAdd")} onDone={() => setStage({ kind: "done" })} />
        <Button variant="ghost" className="w-full" onClick={() => setStage({ kind: "totp" })}>
          {t("auth.invite.useTotp")}
        </Button>
      </AuthFrame>
    );
  }

  if (stage.kind === "totp") {
    return (
      <AuthFrame title={t("auth.invite.totpTitle")}>
        <TotpEnrol onDone={() => setStage({ kind: "done" })} />
        {passkeysSupported() ? (
          <Button variant="ghost" className="w-full" onClick={() => setStage({ kind: "passkey" })}>
            {t("auth.invite.usePasskey")}
          </Button>
        ) : null}
      </AuthFrame>
    );
  }

  if (stage.kind === "done") {
    return (
      <AuthFrame title={t("auth.invite.doneTitle")}>
        <Notice tone="success">{t("auth.invite.doneBody")}</Notice>
        <Button variant="primary" className="w-full" onClick={() => leaveTo("/")}>
          {t("auth.invite.open")}
        </Button>
        <Button variant="ghost" className="w-full" onClick={() => leaveTo("/")}>
          {t("auth.invite.toSecurity")}
        </Button>
      </AuthFrame>
    );
  }

  const start = async () => {
    const challenge = await action.run(() => acceptInvite(token));
    if (challenge !== undefined) setStage({ kind: "code", challenge });
  };
  const expired = isProblem(action.error, "challenge_expired") || isProblem(action.error, "invalid_credentials");
  return (
    <AuthFrame title={t("auth.invite.title")}>
      <p className="text-sm text-muted-foreground">{t("auth.invite.body")}</p>
      {expired ? <Notice tone="warning">{t("auth.invite.expired")}</Notice> : <ProblemBanner error={action.error} />}
      <Button variant="primary" className="w-full" disabled={action.pending || expired} onClick={() => void start()}>
        {t("auth.invite.continue")}
      </Button>
    </AuthFrame>
  );
}
