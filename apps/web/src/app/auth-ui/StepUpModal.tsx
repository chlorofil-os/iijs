// WEB-06 auth-ui (specs/19 "## WEB-06" behaviour 7; doc 07 §5.1; S14): the step-up modal. WEB-02
// opens it on `403 step_up_required` through `stepUp(action)`; it asks for a passkey or an
// authenticator code (an SMS or WhatsApp code where the policy allows; never the e-mail code), and
// resolves true after `POST /auth/step-up/verify`, when the api-client retries the request once.
// The step-up then holds for the policy's window (5 min, doc 06 §2), kept by the server.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { type StringKey, t } from "../strings";
import { Button, Modal, ProblemBanner, useAction, useLoad } from "../views/common";
import { getMe, passkeySignInOptions, requestStepUp, resendAt, verifyStepUp } from "./auth-api";
import { CodeEntry } from "./parts";
import type { Challenge, Me, StepUpMethod } from "./types";
import { getAssertion, isWebAuthnCancel, passkeysSupported } from "./webauthn";

/** The step-up actions of doc 06 §2 with a text of their own; any other shows the general text. */
const ACTION_TEXTS: Readonly<Record<string, StringKey>> = {
  payout_approve: "auth.stepUp.action.payout_approve",
  rule_approve: "auth.stepUp.action.rule_approve",
  rate_card_publish: "auth.stepUp.action.rate_card_publish",
  user_admin: "auth.stepUp.action.user_admin",
};

/**
 * The methods offered: the policy's step-up methods when `/me` names them *(confirm: field)*,
 * else passkey, authenticator and SMS code, each only when it can work here.
 */
function methodsFor(me: Me | undefined): readonly StepUpMethod[] {
  const allowed = me?.auth_policy?.step_up_methods;
  const base: readonly StepUpMethod[] =
    allowed === undefined
      ? ["passkey", "totp", "otp_sms"]
      : allowed.filter((m): m is StepUpMethod => m === "passkey" || m === "totp" || m === "otp_sms" || m === "otp_whatsapp");
  return base.filter((m) => {
    if (m === "passkey") return passkeysSupported() && (me?.factors?.passkeys === undefined || me.factors.passkeys > 0);
    if (m === "totp") return me?.factors?.totp !== false;
    return true;
  });
}

type Stage = { readonly kind: "choose" } | { readonly kind: "totp" } | { readonly kind: "otp"; readonly method: "otp_sms" | "otp_whatsapp"; readonly challenge: Challenge };

export function StepUpModal({ action, onDone }: { action: string; onDone: (ok: boolean) => void }) {
  const [me] = useLoad((signal) => getMe(signal), "me");
  const [stage, setStage] = useState<Stage>({ kind: "choose" });
  const run = useAction();
  const methods = methodsFor(me.status === "ok" ? me.data : undefined);
  const textKey = ACTION_TEXTS[action] ?? "auth.stepUp.body";

  const withPasskey = async () => {
    const ok = await run.run(async () => {
      const options = await passkeySignInOptions();
      try {
        await verifyStepUp(action, "passkey", { assertion: await getAssertion(options) });
        return true;
      } catch (error) {
        if (isWebAuthnCancel(error)) return undefined;
        throw error;
      }
    });
    if (ok === true) onDone(true);
  };
  const sendCode = async (method: "otp_sms" | "otp_whatsapp") => {
    const challenge = await run.run(() => requestStepUp(action, method));
    if (challenge !== undefined) setStage({ kind: "otp", method, challenge });
  };

  let body;
  if (stage.kind === "totp") {
    body = (
      <CodeEntry
        label={t("auth.stepUp.totpLabel")}
        submitLabel={t("auth.stepUp.confirm")}
        onVerify={async (code) => {
          await verifyStepUp(action, "totp", { code });
          onDone(true);
        }}
      />
    );
  } else if (stage.kind === "otp") {
    const { method, challenge } = stage;
    const at = resendAt(challenge);
    body = (
      <CodeEntry
        sentText={t("auth.stepUp.codeSent")}
        submitLabel={t("auth.stepUp.confirm")}
        onVerify={async (code) => {
          await verifyStepUp(action, method, { code, challengeId: challenge.challenge_id });
          onDone(true);
        }}
        onResend={async () => {
          const next = await requestStepUp(action, method);
          setStage({ kind: "otp", method, challenge: next });
          return resendAt(next);
        }}
        {...(at === undefined ? {} : { resendAtMs: at })}
      />
    );
  } else {
    body = (
      <div className="space-y-2">
        {methods.includes("passkey") ? (
          <Button variant="primary" className="w-full" disabled={run.pending} onClick={() => void withPasskey()}>
            {t("auth.stepUp.passkey")}
          </Button>
        ) : null}
        {methods.includes("totp") ? (
          <Button className="w-full" disabled={run.pending} onClick={() => setStage({ kind: "totp" })}>
            {t("auth.stepUp.totp")}
          </Button>
        ) : null}
        {methods.includes("otp_sms") ? (
          <Button className="w-full" disabled={run.pending} onClick={() => void sendCode("otp_sms")}>
            {t("auth.stepUp.otpSms")}
          </Button>
        ) : null}
        {methods.includes("otp_whatsapp") ? (
          <Button className="w-full" disabled={run.pending} onClick={() => void sendCode("otp_whatsapp")}>
            {t("auth.stepUp.otpWhatsapp")}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <Modal title={t("auth.stepUp.title")} onClose={() => onDone(false)}>
      <p className="text-sm text-muted-foreground">{t(textKey)}</p>
      <ProblemBanner error={run.error} />
      {body}
      <div className="flex justify-between gap-2">
        {stage.kind === "choose" ? <span /> : <Button variant="ghost" onClick={() => setStage({ kind: "choose" })}>{t("auth.stepUp.other")}</Button>}
        <Button variant="ghost" onClick={() => onDone(false)}>
          {t("common.cancel")}
        </Button>
      </div>
    </Modal>
  );
}

/** The open step-up of each action, so requests that need the same one share a single modal. */
const open = new Map<string, Promise<boolean>>();

/**
 * Asks the user for a fresh step-up for `action`; resolves true after `/auth/step-up/verify`
 * succeeded, false when the user cancelled. The modal renders in a root of its own on top of the
 * page (the shell or an auth screen).
 */
export function stepUp(action: string): Promise<boolean> {
  const pending = open.get(action);
  if (pending !== undefined) return pending;
  const result = new Promise<boolean>((resolve) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      open.delete(action);
      // Unmount after the current event, not inside React's own handler.
      queueMicrotask(() => {
        root.unmount();
        host.remove();
      });
      resolve(ok);
    };
    root.render(<StepUpModal action={action} onDone={done} />);
  });
  open.set(action, result);
  return result;
}
