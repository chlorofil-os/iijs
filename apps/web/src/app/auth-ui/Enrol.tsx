// WEB-06 auth-ui (specs/19 "## WEB-06" behaviours 4, 6; doc 07 §5.1): enrolling a passkey and an
// authenticator app (TOTP), used by the invite flow and the security page. The TOTP QR code and its
// secret are shown once: they live only in this component's state and are never stored.
import { toDataURL } from "qrcode";
import { useEffect, useState } from "react";
import { t } from "../strings";
import { Button, ProblemBanner, TextField, useAction } from "../views/common";
import { enrolTotp, passkeyRegister, passkeyRegisterOptions, verifyTotp } from "./auth-api";
import { CodeEntry } from "./parts";
import { createAttestation, isWebAuthnCancel, passkeysSupported } from "./webauthn";

/** Adds a passkey on this device under the name the user gives it. */
export function PasskeyEnrol({ onDone, submitLabel = t("auth.enrol.passkeyAdd") }: { onDone: () => void; submitLabel?: string }) {
  const [name, setName] = useState(() => t("auth.enrol.defaultDevice"));
  const action = useAction();
  if (!passkeysSupported()) return <p className="text-sm text-muted-foreground">{t("auth.enrol.passkeyUnsupported")}</p>;
  const add = async () => {
    const done = await action.run(async () => {
      const options = await passkeyRegisterOptions();
      try {
        await passkeyRegister(await createAttestation(options), name);
        return true;
      } catch (error) {
        if (isWebAuthnCancel(error)) return undefined;
        throw error;
      }
    });
    if (done === true) onDone();
  };
  return (
    <div className="space-y-3">
      <TextField label={t("auth.enrol.deviceName")} value={name} onChange={setName} />
      <ProblemBanner error={action.error} />
      <Button variant="primary" className="w-full" disabled={action.pending || name.trim() === ""} onClick={() => void add()}>
        {submitLabel}
      </Button>
    </div>
  );
}

/** The secret of an `otpauth://` URI, for typing it in by hand. */
function secretOf(uri: string): string {
  try {
    return new URL(uri).searchParams.get("secret") ?? "";
  } catch {
    return "";
  }
}

/** Starts a TOTP enrolment, shows the QR code once and confirms it with a first code. */
export function TotpEnrol({ onDone }: { onDone: () => void }) {
  const [uri, setUri] = useState<string | undefined>(undefined);
  const [qr, setQr] = useState<string | undefined>(undefined);
  const action = useAction();
  useEffect(() => {
    if (uri === undefined) return undefined;
    let live = true;
    toDataURL(uri, { margin: 1, width: 220 }).then(
      (url) => {
        if (live) setQr(url);
      },
      () => {
        if (live) setQr(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [uri]);

  if (uri === undefined) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t("auth.enrol.totpIntro")}</p>
        <ProblemBanner error={action.error} />
        <Button
          variant="primary"
          className="w-full"
          disabled={action.pending}
          onClick={() => void action.run(async () => setUri((await enrolTotp()).otpauth_uri))}
        >
          {t("auth.enrol.totpStart")}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm">{t("auth.enrol.totpScan")}</p>
      {qr === undefined ? null : <img src={qr} alt={t("auth.enrol.totpQrAlt")} className="mx-auto h-56 w-56" />}
      <p className="text-xs text-muted-foreground">{t("auth.enrol.totpManual")}</p>
      <code className="block break-all rounded bg-muted px-2 py-1 text-sm">{secretOf(uri)}</code>
      <p className="text-xs text-muted-foreground">{t("auth.enrol.shownOnce")}</p>
      <CodeEntry
        label={t("auth.enrol.totpCode")}
        submitLabel={t("auth.enrol.totpConfirm")}
        onVerify={async (code) => {
          await verifyTotp(code);
          setUri(undefined);
          setQr(undefined);
          onDone();
        }}
      />
    </div>
  );
}
