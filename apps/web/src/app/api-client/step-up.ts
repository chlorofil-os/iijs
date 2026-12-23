// WEB-02 api-client (specs/19 "## WEB-02" behaviours 5 and 6): the hooks the UI registers for the
// two answers that need a person. `403 step_up_required` opens WEB-06's step-up modal through the
// registered handler; `401 session_expired` sends the user to sign-in.

/**
 * Asks the user for a fresh step-up for `action` (WEB-06 `<StepUpModal>`). Resolves true when the
 * step-up succeeded (the request is then retried once), false when the user cancelled or it failed.
 */
export type StepUpHandler = (action: string) => Promise<boolean>;

/** Called once per `401 session_expired`; `returnTo` is where the user was. */
export type SessionExpiredHandler = (returnTo: string) => void;

let stepUpHandler: StepUpHandler | undefined;

/**
 * Registers the step-up handler; a later call replaces it. Returns a function that removes it (if it
 * is still the registered one). With no handler a `403 step_up_required` is thrown to the caller.
 */
export function onStepUpRequired(handler: StepUpHandler): () => void {
  stepUpHandler = handler;
  return () => {
    if (stepUpHandler === handler) stepUpHandler = undefined;
  };
}

/** The registered step-up handler, if any. */
export function currentStepUpHandler(): StepUpHandler | undefined {
  return stepUpHandler;
}

/**
 * The sign-in route (WEB-06). (confirm: the client keeps the unsaved card state through the
 * framework's own local store, which survives the navigation; no copy is taken here.)
 */
const SIGN_IN_PATH = "/sign-in";

/** Default: go to sign-in with the current location as `next`. */
const goToSignIn: SessionExpiredHandler = (returnTo) => {
  window.location.assign(`${SIGN_IN_PATH}?next=${encodeURIComponent(returnTo)}`);
};

let sessionExpiredHandler: SessionExpiredHandler = goToSignIn;

/**
 * Registers what happens on `401 session_expired` (WEB-06 may route inside the app instead of a
 * full navigation); a later call replaces it. Returns a function that restores the default.
 */
export function onSessionExpired(handler: SessionExpiredHandler): () => void {
  sessionExpiredHandler = handler;
  return () => {
    if (sessionExpiredHandler === handler) sessionExpiredHandler = goToSignIn;
  };
}

/** Runs the registered session-expired handler for the current location. */
export function notifySessionExpired(): void {
  const { pathname, search, hash } = window.location;
  sessionExpiredHandler(`${pathname}${search}${hash}`);
}
