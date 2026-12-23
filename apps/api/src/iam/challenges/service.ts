/** IAM-05 challenges, the service: the codes, links and invites behind one interface. */
import type { ChallengesDeps } from "./common.js";
import { createInvites } from "./invite.js";
import type { InviteService } from "./invite.js";
import { createMagicLinks } from "./magic-link.js";
import type { MagicLinkService } from "./magic-link.js";
import { createOtp } from "./otp.js";
import type { OtpService } from "./otp.js";

export type Challenges = Pick<OtpService, "requestOtp" | "verifyOtp" | "consumeOtp"> &
  Pick<MagicLinkService, "requestMagicLink" | "confirmMagicLink"> &
  InviteService;

export function createChallenges(deps: ChallengesDeps): Challenges {
  const otp = createOtp(deps);
  const links = createMagicLinks(deps, otp);
  const invites = createInvites(deps, otp, links);
  return {
    requestOtp: otp.requestOtp,
    verifyOtp: otp.verifyOtp,
    consumeOtp: otp.consumeOtp,
    requestMagicLink: links.requestMagicLink,
    confirmMagicLink: links.confirmMagicLink,
    issueInvite: invites.issueInvite,
    acceptInvite: invites.acceptInvite,
  };
}
