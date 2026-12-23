// WEB-06 auth-ui (specs/19 "## WEB-06"): the public interface: the routes `/sign-in`,
// `/auth/magic`, `/invite`, `/security`, the step-up modal registered with WEB-02, and the signed-in
// user's profile (`/me`) that WEB-08, WEB-09 and WEB-10 gate their menus on.
export { getMe } from "./auth-api";
export { signOut } from "./sign-out";
export { AUTH_PATHS, type AuthRoute, authRouteOf, signInUrl } from "./nav";
export { installAuthUi, mountAuthRoute } from "./routes";
export { Security } from "./Security";
export { stepUp } from "./StepUpModal";
export type { Me, Method } from "./types";
