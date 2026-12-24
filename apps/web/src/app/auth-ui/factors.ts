// WEB-06 auth-ui (specs/19 "## WEB-06" behaviours 5, 6; doc 07 §5.1): whether a signed-in user already holds a
// second factor. A role that needs one sends a user without any (a first super_admin from `create-admin`, a user
// whose factors were all removed) to enrol instead of asking for a factor they cannot give; IAM-06 / IAM-08 let
// a session at auth_level 1 enrol its first factor and raise the session with it.
import type { Factors } from "./types";

/** True when the user holds a passkey, an authenticator or an unused recovery code; unknown counts as held. */
export function hasSecondFactor(factors: Factors | null | undefined): boolean {
  if (factors === null || factors === undefined) return true;
  return (factors.passkeys ?? 0) > 0 || factors.totp === true || (factors.recovery_codes_left ?? 0) > 0;
}
