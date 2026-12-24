// WEB-06 auth-ui (specs/19 "## WEB-06" behaviours 1, 2; doc 07 §5.1; FR-A1, OQ-39): the sign-in
// screen. Every enabled method is offered to every user; the method that worked last on this
// device is marked as a recommendation only. Messages never say whether an account exists.
import { type FormEvent, useEffect, useState } from "react";
import { t, tf } from "../strings";
import { Button, call, Chip, Notice, ProblemBanner, TextField, useAction, useLoad } from "../views/common";
import {
  emailCodesOn,
  getMe,
  oauthProviders,
  oauthStartUrl,
  passkeySignIn,
  passkeySignInOptions,
  requestMagicLink,
  requestOtp,
  resendAt,
  verifyOtp,
} from "./auth-api";
import { AUTH_PATHS, currentNext, leaveTo, safeNext } from "./nav";
import { AuthFrame, CodeEntry, lastMethod, needsSecondFactor, rememberMethod } from "./parts";
import { SecondFactor } from "./SecondFactor";
import type { Challenge, Method, OtpChannel, SessionResult } from "./types";
import { getAssertion, isWebAuthnCancel, passkeysSupported } from "./webauthn";

/** Where to go after an account of another provider has signed in: the way there leaves this page. */
const NEXT_KEY = "calc.oauth-next";

type Stage =
  | { readonly kind: "identify" }
  | { readonly kind: "code"; readonly channel: OtpChannel; readonly challenge: Challenge }
  | { readonly kind: "linkSent" }
  | { readonly kind: "second" };

const CHANNEL_METHOD: Readonly<Record<OtpChannel, Method>> = { sms: "otp_sms", whatsapp: "otp_whatsapp", email: "otp_email" };

export function SignIn() {
  const [stage, setStage] = useState<Stage>({ kind: "identify" });
  const [identifier, setIdentifier] = useState("");
  const action = useAction();
  const [providers] = useLoad((signal) => oauthProviders(signal), "providers");
  // The server refuses e-mailed codes while notifications.email_otp_enabled is off, so the button is offered only when on.
  const [emailCodes] = useLoad((signal) => emailCodesOn(signal), "emailCodes");
  const [returned] = useState(() => new URLSearchParams(window.location.search).get("oauth"));
  useEffect(() => {
    if (returned !== "done") return;
    const next = safeNext(sessionStorage.getItem(NEXT_KEY));
    sessionStorage.removeItem(NEXT_KEY);
    window.history.replaceState(null, "", next === "/" ? AUTH_PATHS.signIn : `${AUTH_PATHS.signIn}?next=${encodeURIComponent(next)}`);
    getMe().then((me) => {
      if (me.auth_level === 1 && me.auth_policy?.is_multi_factor_required === true) setStage({ kind: "second" });
      else leaveTo(next);
    }, () => undefined);
  }, [returned]);
  const recommended = lastMethod();
  const isEmail = identifier.includes("@");
  const hasIdentifier = identifier.trim() !== "";

  const finish = (method: Method, result: SessionResult | undefined) => {
    rememberMethod(method);
    if (needsSecondFactor(result)) setStage({ kind: "second" });
    else leaveTo(currentNext());
  };

  const sendCode = async (channel: OtpChannel) => {
    const challenge = await action.run(() => requestOtp(identifier, channel));
    if (challenge !== undefined) setStage({ kind: "code", channel, challenge });
  };

  const sendLink = async () => {
    const sent = await action.run(async () => {
      await requestMagicLink(identifier);
      return true;
    });
    if (sent === true) {
      rememberMethod("magic_link");
      setStage({ kind: "linkSent" });
    }
  };

  const withPasskey = async () => {
    const result = await action.run(async () => {
      const options = await passkeySignInOptions(isEmail ? identifier : undefined);
      try {
        return { session: await passkeySignIn(await getAssertion(options)) };
      } catch (error) {
        if (isWebAuthnCancel(error)) return undefined;
        throw error;
      }
    });
    if (result !== undefined) finish("passkey", result.session);
  };

  if (stage.kind === "second") return <SecondFactor onDone={() => leaveTo(currentNext())} />;

  if (stage.kind === "code") {
    const { channel, challenge } = stage;
    const at = resendAt(challenge);
    return (
      <AuthFrame title={t("auth.signIn.codeTitle")}>
        <CodeEntry
          sentText={t("auth.signIn.codeSent")}
          onVerify={async (code) => {
            try {
              finish(CHANNEL_METHOD[channel], await verifyOtp(challenge.challenge_id, code));
            } catch (error) {
              if (needsSecondFactor(undefined, error)) setStage({ kind: "second" });
              else throw error;
            }
          }}
          onResend={async () => {
            const next = await requestOtp(identifier, channel);
            setStage({ kind: "code", channel, challenge: next });
            return resendAt(next);
          }}
          {...(at === undefined ? {} : { resendAtMs: at })}
        />
        <Button variant="ghost" className="w-full" onClick={() => setStage({ kind: "identify" })}>
          {t("auth.signIn.useOther")}
        </Button>
      </AuthFrame>
    );
  }

  if (stage.kind === "linkSent") {
    return (
      <AuthFrame title={t("auth.signIn.linkTitle")}>
        <Notice>{t("auth.signIn.linkSent")}</Notice>
        <p className="text-sm text-muted-foreground">{t("auth.signIn.linkSameBrowser")}</p>
        <Button variant="ghost" className="w-full" onClick={() => setStage({ kind: "identify" })}>
          {t("auth.signIn.useOther")}
        </Button>
      </AuthFrame>
    );
  }

  const badge = (method: Method) => (recommended === method ? <Chip label={t("auth.signIn.recommended")} tone="info" /> : null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!hasIdentifier) return;
    void (isEmail ? sendLink() : sendCode("sms"));
  };

  return (
    <AuthFrame title={t("auth.signIn.title")}>
      {import.meta.env.DEV && (
        <Button className="w-full" disabled={action.pending} onClick={() => void action.run(async () => {
          await call<SessionResult>("POST", "/auth/dev/sign-in", { body: { kind: "cookie" } });
          leaveTo(currentNext());
        })}>
          {t("auth.signIn.development")}
        </Button>
      )}
      <form className="space-y-4" onSubmit={submit} noValidate>
        <TextField
          label={t("auth.signIn.identifier")}
          hint={t("auth.signIn.identifierHint")}
          value={identifier}
          onChange={(value) => {
            setIdentifier(value);
            action.clear();
          }}
          autoComplete="username webauthn"
          inputMode={isEmail ? "email" : "tel"}
          autoFocus
        />
        <ProblemBanner error={action.error} />
        {returned === "failed" && action.error === undefined ? <Notice tone="warning">{t("auth.signIn.oauthFailed")}</Notice> : null}
        <div className="space-y-2">
          {isEmail ? (
            <>
              <Button type="submit" variant="primary" className="w-full" disabled={action.pending || !hasIdentifier}>
                {t("auth.signIn.magicLink")} {badge("magic_link")}
              </Button>
              {emailCodes.status === "ok" && emailCodes.data ? (
                <Button className="w-full" disabled={action.pending || !hasIdentifier} onClick={() => void sendCode("email")}>
                  {t("auth.signIn.otpEmail")} {badge("otp_email")}
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <Button type="submit" variant="primary" className="w-full" disabled={action.pending || !hasIdentifier}>
                {t("auth.signIn.otpSms")} {badge("otp_sms")}
              </Button>
              <Button className="w-full" disabled={action.pending || !hasIdentifier} onClick={() => void sendCode("whatsapp")}>
                {t("auth.signIn.otpWhatsapp")} {badge("otp_whatsapp")}
              </Button>
            </>
          )}
        </div>
      </form>
      <div className="space-y-2 border-t border-border pt-4">
        {passkeysSupported() ? (
          <Button className="w-full" disabled={action.pending} onClick={() => void withPasskey()}>
            {t("auth.signIn.passkey")} {badge("passkey")}
          </Button>
        ) : null}
        {(providers.status === "ok" ? providers.data : []).map((provider) => (
          <Button
            key={provider}
            className="w-full"
            disabled={action.pending}
            onClick={() => {
              rememberMethod("oauth");
              sessionStorage.setItem(NEXT_KEY, currentNext());
              leaveTo(oauthStartUrl(provider));
            }}
          >
            {tf("auth.signIn.oauth", { provider: t(`auth.provider.${provider}`) })} {badge("oauth")}
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t("auth.signIn.noPassword")}</p>
    </AuthFrame>
  );
}
