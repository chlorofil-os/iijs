/**
 * IAM-05 challenges, invites (specs/16 "## IAM-05" behaviour 6; S4): a seven-day link that signs
 * nobody in. Accepting it sends a code to the mobile staff recorded; that code opens the first
 * session and closes the link, so the link can ask for a new code until then.
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import { maskTarget } from "../../platform/notify/index.js";
import { checkRequestLimits, refused, unwrap } from "./common.js";
import type { ChallengesDeps, Outcome, RequestInfo } from "./common.js";
import type { MagicLinkService } from "./magic-link.js";
import { RESEND_AFTER_SECONDS } from "./otp.js";
import type { ChallengeRef, OtpService } from "./otp.js";

export const INVITE_DAYS = 7;

/** The user cannot be invited: not in status `invited`, or without a recorded mobile or e-mail. */
export class InviteNotPossibleError extends Error {
  readonly reason: "status" | "mobile" | "email";

  constructor(reason: "status" | "mobile" | "email") {
    super(`invite not possible: ${reason}`);
    this.name = "InviteNotPossibleError";
    this.reason = reason;
  }
}

export interface InviteService {
  /**
   * Revokes the open links of the user, stores a new one and e-mails it. Call after the user is
   * committed. Rejects with NotifyError when the e-mail could not be sent; the link then stays
   * unusable and a new invite replaces it.
   */
  issueInvite(userId: string, invitedBy: string): Promise<void>;
  acceptInvite(token: string, info: RequestInfo): Promise<ChallengeRef & { mobileHint: string }>;
}

export function createInvites(deps: ChallengesDeps, otp: OtpService, links: Pick<MagicLinkService, "newToken" | "openLink">): InviteService {
  const { db, crypto, users, throttles, notify } = deps;

  return {
    async issueInvite(userId, invitedBy) {
      const { challengeId, token, secretHash } = links.newToken();
      const email = await db.withTransaction({ kind: "authentication", userId: invitedBy }, async (trx) => {
        const user = await users.getUser(trx, userId);
        if (user === null || user.status !== "invited") throw new InviteNotPossibleError("status");
        if (user.mobileNumber === undefined) throw new InviteNotPossibleError("mobile");
        if (user.emailAddress === undefined) throw new InviteNotPossibleError("email");
        await trx.deleteFrom("iam.challenges").where("user_id", "=", userId).where("purpose", "=", "invite").where("consumed_at", "is", null).execute();
        await trx
          .insertInto("iam.challenges")
          .values({
            challenge_id: challengeId,
            delivery_method: "magic_link",
            purpose: "invite",
            user_id: userId,
            target_hash: crypto.hmac(user.emailAddress.toLowerCase()),
            secret_hash: secretHash,
            device_id: randomUUID(),
            expires_at: sql<string>`now() + make_interval(hours => ${INVITE_DAYS * 24})`,
          })
          .execute();
        await audit(trx, { action: "invite_issued", entityType: "user", entityId: userId, metadata: { challenge_id: challengeId } });
        return user.emailAddress;
      });
      const url = new URL("/invite", deps.publicOrigin);
      url.hash = `t=${token}`;
      await notify.sendEmail(email, "invite", { url: url.toString(), days: String(INVITE_DAYS) });
    },

    async acceptInvite(token, info) {
      const outcome = await db.withTransaction(
        { kind: "authentication" },
        async (trx): Promise<Outcome<{ challengeId: string; code: string; mobile: string }>> => {
          const open = await links.openLink(trx, token);
          if (!open.ok) return open;
          const { purpose, userId } = open.value;
          const user = purpose !== "invite" || userId === null ? null : await users.getUser(trx, userId);
          if (user === null || user.status !== "invited" || user.mobileNumber === undefined) return refused("invalid_credentials");
          const targetHash = crypto.hmac(user.mobileNumber);
          await checkRequestLimits(trx, throttles, targetHash, info.device.ipAddress);
          const stored = await otp.storeOtp(trx, { method: "otp_sms", purpose: "invite", targetHash, userId: user.userId }, info);
          return { ok: true, value: { ...stored, mobile: user.mobileNumber } };
        },
      );
      const { challengeId, code, mobile } = unwrap(outcome);
      otp.dispatch(() => notify.sendOtp("sms", mobile, code));
      return { challengeId, resendAfter: RESEND_AFTER_SECONDS, mobileHint: maskTarget(mobile) };
    },
  };
}
