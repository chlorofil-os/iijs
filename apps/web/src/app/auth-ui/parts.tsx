// WEB-06 auth-ui (specs/19 "## WEB-06"): pieces the auth screens share: the page frame, the code
// entry with its resend countdown, and what follows a successful primary sign-in.
import { type FormEvent, type ReactNode, useState } from "react";
import { isProblem } from "../api-client";
import { t, tf } from "../strings";
import { Button, ProblemBanner, TextField, useAction, useCountdown } from "../views/common";
import type { Method, SessionResult } from "./types";

/** The centred frame of a public auth screen. */
export function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-start justify-center bg-background p-4 text-foreground sm:items-center">
      <div className="w-full max-w-sm space-y-5 rounded-lg border border-border p-6 shadow-sm">
        <p className="text-sm font-medium text-muted-foreground">{document.title}</p>
        <h1 className="text-xl font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/**
 * A code is typed in the middle of its field, larger, in even-width digits spaced apart; the indent
 * equals the spacing, so the trailing space of the last digit does not pull the code off centre.
 */
const CODE_DIGITS = "text-center font-mono text-lg tabular-nums tracking-[0.4em] indent-[0.4em]";
/** A recovery code (letters, dashes) is centred too, without the digit spacing. */
const CODE_TEXT = "text-center font-mono text-base";

/**
 * A one-time code form: verify, and resend once the countdown has run out. `onResend` resolves to
 * the time (ms) of the next allowed resend. The resend does not reset the failure count (doc 06 §1).
 */
export function CodeEntry({
  sentText,
  label = t("auth.code.label"),
  submitLabel = t("auth.code.verify"),
  onVerify,
  onResend,
  resendAtMs,
  numeric = true,
}: {
  sentText?: string;
  label?: string;
  submitLabel?: string;
  onVerify: (code: string) => Promise<unknown>;
  onResend?: () => Promise<number | undefined>;
  resendAtMs?: number;
  numeric?: boolean;
}) {
  const [code, setCode] = useState("");
  const [nextResend, setNextResend] = useState(resendAtMs);
  const [resent, setResent] = useState(false);
  const left = useCountdown(nextResend);
  const action = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim() === "") return;
    void action.run(() => onVerify(code));
  };
  const resend = async () => {
    if (onResend === undefined) return;
    setResent(false);
    const done = await action.run(async () => ({ at: await onResend() }));
    if (done !== undefined) {
      setNextResend(done.at);
      setResent(true);
      setCode("");
    }
  };
  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      {sentText === undefined ? null : <p className="text-sm text-muted-foreground">{sentText}</p>}
      <TextField
        label={label}
        value={code}
        onChange={setCode}
        autoComplete="one-time-code"
        inputMode={numeric ? "numeric" : "text"}
        inputClassName={numeric ? CODE_DIGITS : CODE_TEXT}
        autoFocus
        required
      />
      <ProblemBanner error={action.error} />
      {resent ? <p className="text-sm text-muted-foreground">{t("auth.code.resent")}</p> : null}
      <Button type="submit" variant="primary" className="w-full" disabled={action.pending || code.trim() === ""}>
        {submitLabel}
      </Button>
      {onResend === undefined ? null : (
        <Button variant="ghost" className="w-full" disabled={action.pending || left > 0} onClick={() => void resend()}>
          {left > 0 ? tf("auth.code.resendIn", { s: left }) : t("auth.code.resend")}
        </Button>
      )}
    </form>
  );
}

/** True when a sign-in answer, or the failure of one, asks for the second factor. */
export function needsSecondFactor(result: SessionResult | undefined, error?: unknown): boolean {
  if (isProblem(error, "second_factor_required")) return true;
  return result?.second_factor_required === true;
}

const LAST_METHOD_KEY = "calc-v2.auth.lastMethod";

/** Remembers the method that worked on this device (the method only, no identifier). */
export function rememberMethod(method: Method): void {
  try {
    window.localStorage.setItem(LAST_METHOD_KEY, method);
  } catch {
    // Storage off: no recommendation next time.
  }
}

/** The method that worked last on this device, as a recommendation only (OQ-39). */
export function lastMethod(): Method | undefined {
  try {
    const value = window.localStorage.getItem(LAST_METHOD_KEY);
    const methods: readonly string[] = ["otp_sms", "otp_whatsapp", "otp_email", "magic_link", "passkey", "oauth"];
    return value !== null && methods.includes(value) ? (value as Method) : undefined;
  } catch {
    return undefined;
  }
}
