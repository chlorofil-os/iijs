// IAM-10 privacy, the route (specs/16 "## IAM-10" behaviours 2, 3 and 5; doc 06 §2 "Profile";
// doc 08 §4): `DELETE /me` anonymises the caller. The request is recorded first in its own
// transaction, so a refused request stays on record; the anonymisation is one transaction under
// the caller's actor (migration 0046 lets a partner or agent actor do it on their own row). The
// answer tells the user what statutory retention kept, and the session cookies are cleared: the
// trigger of 0002 has revoked every session of the user. `Clear-Site-Data` makes the browser drop the
// workspace copy the shell keeps for offline use.
// `GET /me/export` answers the caller's data export (behaviour 4) and `DELETE /me/consents/:purpose` withdraws a
// consent (behaviour 1). (confirm: neither route is in doc 06; doc 06 makes export jobs asynchronous (`202` + job
// resource), but the export here is the JSON merge of the modules' parts and is answered inline)
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, isStaff, principalOf } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Database } from "../../platform/db/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { clearedSessionCookies } from "../sessions/index.js";
import { UserNotFoundError, inRequest } from "../users/index.js";
import { AnonymisationRefusedError } from "./privacy.js";
import type { Privacy } from "./privacy.js";

/** `ck_consents_purpose` (0002). */
const purposeOf = z.string().max(64).regex(/^[a-z0-9_.-]+$/);

export interface PrivacyRoutesDeps {
  db: Database;
  privacy: Privacy;
  /**
   * IAM-09 `requireFresh` for a privileged (staff) caller, which IAM-10 may not import; AP-00
   * hands it in. (confirm: LLD "Errors" `step_up_required` for privileged roles; the action is
   * `user_admin`, the one of doc 06 for account administration)
   */
  requireFreshStepUp?: (principal: Principal) => Promise<void>;
}

export function privacyRoutes(deps: PrivacyRoutesDeps): Route[] {
  const { db, privacy, requireFreshStepUp } = deps;

  return [
    route({
      method: "DELETE",
      path: "/me",
      access: accessFor("DELETE", "/me"),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        if (isStaff(principal)) await requireFreshStepUp?.(principal);
        const actor = actorOf(ctx.request);
        const { userId } = principal;
        const result = await inRequest(ctx, principal, async () => {
          // Behaviour 5: the request is on record whatever becomes of it.
          await db.withTransaction(actor, (trx) =>
            audit(trx, { action: "privacy_request_received", entityType: "user", entityId: userId, metadata: { request_kind: "erasure" } }),
          );
          try {
            return await db.withTransaction(actor, (trx) => privacy.anonymiseUser(trx, userId));
          } catch (error) {
            if (error instanceof AnonymisationRefusedError) {
              const errors: Record<string, string[]> = {};
              for (const { module, reason } of error.refusals) (errors[module] ??= []).push(reason);
              throw problem("conflict", { detail: "Statutory retention does not allow the account to be anonymised now", errors });
            }
            if (error instanceof UserNotFoundError) throw problem("session_expired", { status: 401 });
            throw error;
          }
        });
        void ctx.reply.header("set-cookie", clearedSessionCookies());
        void ctx.reply.header("clear-site-data", '"storage"');
        return { retained: result.retained };
      },
    }),
    route({
      method: "GET",
      path: "/me/export",
      access: accessFor("GET", "/me/export"),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        // The export is limited to the caller: the user id comes from the session, never from the request.
        const exported = await inRequest(ctx, principal, () => privacy.exportUserData(principal.userId)).catch((error: unknown) => {
          if (error instanceof UserNotFoundError) throw problem("session_expired", { status: 401 });
          throw error;
        });
        void ctx.reply.header("cache-control", "private, no-store");
        return exported;
      },
    }),
    route({
      method: "DELETE",
      path: "/me/consents/:purpose",
      access: accessFor("DELETE", "/me/consents/:purpose"),
      handler: async (ctx) => {
        const purpose = purposeOf.safeParse(ctx.params["purpose"]);
        if (!purpose.success) throw problem("not_found");
        const principal = principalOf(ctx.request);
        await inRequest(ctx, principal, () => db.withTransaction(actorOf(ctx.request), (trx) => privacy.withdrawConsent(trx, principal.userId, purpose.data)));
        return undefined;
      },
    }),
  ];
}
