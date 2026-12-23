// WEB-06 auth-ui (specs/19 "## WEB-06" behaviour 5; doc 07 §5.1): the second factor of a role with
// `is_multi_factor_required`, after the primary method left the session at `auth_level 1`: a
// passkey with user verification, an authenticator code, or a recovery code.
import { useState } from "react";
import { t } from "../strings";
import { Button, ProblemBanner, useAction } from "../views/common";
import { passkeySignIn, passkeySignInOptions, verifyRecoveryCode, verifyTotp } from "./auth-api";
import { AuthFrame, CodeEntry } from "./parts";
import { getAssertion, isWebAuthnCancel, passkeysSupported } from "./webauthn";

type Way = "choose" | "totp" | "recovery";

/** Calls `onDone` once the session is at `auth_level 2`. */
export function SecondFactor({ onDone }: { onDone: () => void }) {
  const [way, setWay] = useState<Way>("choose");
  const action = useAction();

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
