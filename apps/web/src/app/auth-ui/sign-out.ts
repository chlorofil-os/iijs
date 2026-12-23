/** WEB-06: ends this session, then shows the sign-in page. */
import { logout } from "./auth-api";
import { AUTH_PATHS, leaveTo } from "./nav";

export async function signOut(): Promise<void> {
  await logout(false);
  leaveTo(AUTH_PATHS.signIn);
}
