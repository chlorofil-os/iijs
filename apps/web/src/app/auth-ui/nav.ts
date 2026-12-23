// WEB-06 auth-ui (specs/19 "## WEB-06"): the routes of the unit and where a finished sign-in goes.
// The routes are paths of the app's origin outside the shell's `#/` routes; the server answers each
// with the app's index.html *(confirm: SPA fallback for these paths, OPS-05)*.

export const AUTH_PATHS = {
  signIn: "/sign-in",
  magic: "/auth/magic",
  invite: "/invite",
} as const;

export type AuthRoute = keyof typeof AUTH_PATHS;

/** The auth route `pathname` is, if any. */
export function authRouteOf(pathname: string): AuthRoute | undefined {
  const path = pathname.replace(/\/+$/, "") || "/";
  for (const [route, routePath] of Object.entries(AUTH_PATHS) as [AuthRoute, string][]) {
    if (path === routePath) return route;
  }
  return undefined;
}

/** `next` when it is a path of this origin that is not an auth route; else the app's start. */
export function safeNext(next: string | null | undefined): string {
  if (next === null || next === undefined || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  const pathname = next.split(/[?#]/, 1)[0] ?? "/";
  const route = authRouteOf(pathname);
  return route === undefined ? next : "/";
}

/** Where the current page says to go after sign-in (`?next=`). */
export function currentNext(): string {
  return safeNext(new URLSearchParams(window.location.search).get("next"));
}

/** The sign-in page that returns to `returnTo`. */
export function signInUrl(returnTo?: string): string {
  const next = safeNext(returnTo);
  return next === "/" ? AUTH_PATHS.signIn : `${AUTH_PATHS.signIn}?next=${encodeURIComponent(next)}`;
}

/** Leaves the auth screens for `path` with a full load, so the shell mounts on a fresh session. */
export function leaveTo(path: string): void {
  window.location.assign(path);
}

/**
 * The token of a link in the URL fragment (`#t=<token>`), and removes the fragment from the address
 * bar and history, so the token does not linger where it can be copied or synced.
 */
export function takeFragmentToken(): string | undefined {
  if (takenToken !== null) return takenToken;
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const token = params.get("t") ?? "";
  if (window.location.hash !== "") {
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
  }
  takenToken = token === "" ? undefined : token;
  return takenToken;
}

/** The token taken from this page load's fragment (null: not taken yet), so a second read gets it too. */
let takenToken: string | undefined | null = null;
