/**
 * IAM-05 challenges, magic links (specs/16 "## IAM-05" behaviours 5 and 7; S18): a single-use
 * ten-minute link in the URL fragment, confirmed by a POST from the browser that asked for it.
 * The token names its challenge, `<challenge id>.<256 random bits>`, and only its hash is stored.
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Db } from "../../platform/db/index.js";
import type { SessionKind } from "../sessions/index.js";
import { ChallengeError, auditFailure, checkRequestLimits, refused, sentToRecordedContact, signIn, targetOf, unwrap } from "./common.js";
import type { ChallengesDeps, Outcome, Purpose, RequestInfo, SignedIn } from "./common.js";
import type { OtpService } from "./otp.js";

export const MAGIC_LINK_MINUTES = 10;

const TOKEN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;

/** What a confirmed token was for. An invite is only recognised here; IAM-05 `acceptInvite` accepts it. */
export type Confirmed = ({ purpose: "login" } & SignedIn) | { purpose: "link_email" } | { purpose: "invite" };

/** An open link whose token was proved; it is not consumed yet. */
export interface OpenLink {
  challengeId: string;
  purpose: Purpose;
  userId: string | null;
  sessionId: string | null;
  targetHash: string;
  bindingHash: string | null;
}

export interface MagicLinkService {
  /** Resolves to the nonce for the browser's cookie, for a known and an unknown address alike. */
  requestMagicLink(input: { email: string; purpose: "login" | "link_email" }, nonce: string | undefined, info: RequestInfo): Promise<string>;
  confirmMagicLink(token: string, nonce: string | undefined, kind: SessionKind, info: RequestInfo): Promise<Confirmed>;
  newToken(): { challengeId: string; token: string; secretHash: string };
  /** Finds and locks the open link of a token. */
  openLink(trx: Db, token: string): Promise<Outcome<OpenLink>>;
}

export function createMagicLinks(deps: ChallengesDeps, otp: Pick<OtpService, "dispatch">): MagicLinkService {
  const { db, crypto, users, policies, throttles, notify } = deps;

  function newToken(): { challengeId: string; token: string; secretHash: string } {
    const challengeId = randomUUID();
    const token = `${challengeId}.${crypto.randomToken(32)}`;
    return { challengeId, token, secretHash: crypto.hmac(token) };
  }

  const openLink: MagicLinkService["openLink"] = async (trx, token) => {
    const challengeId = TOKEN.exec(token)?.[1];
    if (challengeId === undefined) return refused("invalid_credentials");
    const row = await trx
      .selectFrom("iam.challenges")
      .select([
        "purpose",
        "user_id",
        "session_id",
        "target_hash",
        "secret_hash",
        "binding_hash",
        sql<boolean>`consumed_at is not null`.as("consumed"),
        sql<boolean>`expires_at <= now()`.as("expired"),
      ])
      .where("challenge_id", "=", challengeId)
      .where("delivery_method", "=", "magic_link")
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined || !crypto.timingSafeEqual(crypto.hmac(token), row.secret_hash) || row.consumed) {
      await auditFailure(trx, challengeId, "magic_link", row?.consumed === true ? "used_link" : "wrong_token");
      return refused("invalid_credentials");
    }
    if (row.expired) return refused("challenge_expired");
    return {
      ok: true,
      value: {
        challengeId,
        purpose: row.purpose as Purpose,
        userId: row.user_id,
        sessionId: row.session_id,
        targetHash: row.target_hash,
        bindingHash: row.binding_hash,
      },
    };
  };

  return {
    newToken,
    openLink,

    async requestMagicLink(input, nonce, info) {
      const { value: email } = targetOf({ email: input.email });
      const { session } = info;
      if (input.purpose === "link_email" && session === undefined) throw new ChallengeError("session_expired");
      const targetHash = crypto.hmac(email);
      const browserNonce = nonce ?? crypto.randomToken(32);
      const { challengeId, token, secretHash } = newToken();

      const deliver = await db.withTransaction({ kind: "authentication" }, async (trx) => {
        await checkRequestLimits(trx, throttles, targetHash, info.device.ipAddress);
        const user = await users.findByContact(trx, { email });
        const policy = await policies.effectivePolicy(user === null || user.roles.length === 0 ? ["customer"] : user.roles, trx);
        const permitted = input.purpose === "link_email" ? user?.userId === session?.userId : policy.primaryMethods.includes("magic_link");
        const known = user !== null && user.status === "active" && permitted;
        await trx
          .insertInto("iam.challenges")
          .values({
            challenge_id: challengeId,
            delivery_method: "magic_link",
            purpose: input.purpose,
            user_id: known ? user.userId : null,
            session_id: input.purpose === "link_email" ? (session?.sessionId ?? null) : null,
            target_hash: targetHash,
            secret_hash: secretHash,
            binding_hash: crypto.sha256(browserNonce),
            device_id: info.device.deviceId ?? randomUUID(),
            ip_address: info.device.ipAddress ?? null,
            expires_at: sql<string>`now() + make_interval(mins => ${MAGIC_LINK_MINUTES})`,
          })
          .execute();
        await audit(trx, {
          action: "magic_link_requested",
          entityType: "challenge",
          entityId: challengeId,
          metadata: { purpose: input.purpose, target_hash: targetHash },
        });
        return known;
      });
      if (deliver) {
        const url = new URL("/auth/magic", deps.publicOrigin);
        url.hash = `t=${token}`;
        otp.dispatch(() => notify.sendEmail(email, "magic_link", { url: url.toString(), minutes: String(MAGIC_LINK_MINUTES) }));
      }
      return browserNonce;
    },

    async confirmMagicLink(token, nonce, kind, info) {
      const outcome = await db.withTransaction({ kind: "authentication" }, async (trx): Promise<Outcome<Confirmed>> => {
        const open = await openLink(trx, token);
        if (!open.ok) return open;
        const link = open.value;
        if (link.purpose === "invite") return { ok: true, value: { purpose: "invite" } };
        if (nonce === undefined || link.bindingHash === null || !crypto.timingSafeEqual(crypto.sha256(nonce), link.bindingHash)) {
          return refused("same_browser_required");
        }
        if (link.purpose === "link_email" && link.sessionId !== info.session?.sessionId) return refused("session_expired");

        const user = link.userId === null ? null : await users.getUser(trx, link.userId);
        if (user === null || user.status !== "active" || !sentToRecordedContact(crypto, user, "email", link.targetHash)) {
          await auditFailure(trx, link.challengeId, "magic_link", "no_account");
          return refused("invalid_credentials");
        }
        await trx.updateTable("iam.challenges").set({ consumed_at: sql<string>`now()` }).where("challenge_id", "=", link.challengeId).execute();
        await audit(trx, { action: "magic_link_consumed", entityType: "challenge", entityId: link.challengeId, metadata: { purpose: link.purpose } });
        await users.markContactVerified(trx, user.userId, "email");
        if (link.purpose === "link_email") return { ok: true, value: { purpose: "link_email" } };
        const session = await signIn(trx, deps, user, "magic_link", "magic_link", kind, info.device);
        return { ok: true, value: { purpose: "login", user, ...session, isNew: false } };
      });
      return unwrap(outcome);
    },
  };
}
