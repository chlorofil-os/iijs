// WEB-06 auth-ui (specs/19 "## WEB-06"): the auth screens as routes of the app, rendered by the
// host in place of the shell, and the two hooks WEB-02 calls: the step-up modal and the route to
// sign-in on `401 session_expired`.
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { onSessionExpired, onStepUpRequired } from "../api-client";
import { Invite } from "./Invite";
import { MagicLanding } from "./MagicLanding";
import { type AuthRoute, authRouteOf, leaveTo, signInUrl } from "./nav";
import { SignIn } from "./SignIn";
import { stepUp } from "./StepUpModal";

const SCREENS: Readonly<Record<AuthRoute, () => ReactElement>> = {
  signIn: () => <SignIn />,
  magic: () => <MagicLanding />,
  invite: () => <Invite />,
};

/** Renders the screen of `route` into `el` (the shell is not mounted on these routes). */
export function mountAuthRoute(el: HTMLElement, route: AuthRoute): () => void {
  const root = createRoot(el);
  root.render(SCREENS[route]());
  return () => root.unmount();
}

let installed = false;

/**
 * Registers the step-up modal with WEB-02 (`onStepUpRequired`) and the session-expired route
 * (`onSessionExpired`): sign-in with the current location as `next`. The unsaved card state is
 * kept by the framework's local store across the navigation (WEB-02 step-up.ts). On an auth
 * screen itself the expiry is shown by that screen, with no navigation.
 */
export function installAuthUi(): void {
  if (installed) return;
  installed = true;
  onStepUpRequired(stepUp);
  onSessionExpired((returnTo) => {
    const pathname = returnTo.split(/[?#]/, 1)[0] ?? "/";
    const route = authRouteOf(pathname);
    if (route !== undefined) return;
    leaveTo(signInUrl(returnTo));
  });
}
