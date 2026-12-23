// WEB-06 auth-ui (specs/19 "## WEB-06" behaviour 3; doc 07 §5.1; OQ-38): the page behind a magic
// link, `/auth/magic#t=<token>`. Opening it never signs in: only Continue consumes the token. A
// missing same-browser cookie (`409 same_browser_required`) offers the OTP fallback.
import { useState } from "react";
import { isProblem } from "../api-client";
import { t } from "../strings";
import { Button, Notice, ProblemBanner, useAction } from "../views/common";
import { confirmMagicLink } from "./auth-api";
import { AUTH_PATHS, currentNext, leaveTo, signInUrl, takeFragmentToken } from "./nav";
import { AuthFrame, needsSecondFactor } from "./parts";
import { SecondFactor } from "./SecondFactor";

export function MagicLanding() {
  const [token] = useState(takeFragmentToken);
  const [second, setSecond] = useState(false);
  const [otherBrowser, setOtherBrowser] = useState(false);
  const action = useAction();

  if (second) return <SecondFactor onDone={() => leaveTo(currentNext())} />;

  if (token === undefined) {
    return (
      <AuthFrame title={t("auth.magic.title")}>
        <Notice tone="warning">{t("auth.magic.noToken")}</Notice>
        <Button variant="primary" className="w-full" onClick={() => leaveTo(AUTH_PATHS.signIn)}>
          {t("auth.magic.toSignIn")}
        </Button>
      </AuthFrame>
    );
  }

  if (otherBrowser) {
    return (
      <AuthFrame title={t("auth.magic.title")}>
        <Notice tone="warning">{t("auth.magic.sameBrowser")}</Notice>
        <Button variant="primary" className="w-full" onClick={() => leaveTo(signInUrl(currentNext()))}>
          {t("auth.magic.useOtp")}
        </Button>
      </AuthFrame>
    );
  }

  const proceed = async () => {
    const result = await action.run(async () => {
      try {
        return { session: await confirmMagicLink(token) };
      } catch (error) {
        if (isProblem(error, "same_browser_required")) {
          setOtherBrowser(true);
          return undefined;
        }
        if (needsSecondFactor(undefined, error)) return { second: true as const };
        throw error;
      }
    });
    if (result === undefined) return;
    if ("second" in result || needsSecondFactor(result.session)) setSecond(true);
    else leaveTo(currentNext());
  };

  return (
    <AuthFrame title={t("auth.magic.title")}>
      <p className="text-sm text-muted-foreground">{t("auth.magic.body")}</p>
      <ProblemBanner error={action.error} />
      <Button variant="primary" className="w-full" disabled={action.pending} onClick={() => void proceed()}>
        {t("auth.magic.continue")}
      </Button>
    </AuthFrame>
  );
}
