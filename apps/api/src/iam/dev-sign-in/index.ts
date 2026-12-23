// Development sign-in (doc 14 §8): "a fixed seeded user selected by an environment variable,
// compiled out of production builds and refused at boot when the environment is production".
// It makes the app usable before the real sign-in methods (IAM-05 to IAM-08) exist.
//
//  - AP-01 reads DEV_SIGN_IN_EMAIL / DEV_SIGN_IN_ROLES and refuses them in production.
//  - AP-00 imports this module dynamically, only when the key is set and the environment is
//    not production, so a production process never loads it. A production build drops the
//    directory `iam/dev-sign-in/` from its output. (confirm: the build step that removes it;
//    the API has no bundler yet)
//  - At boot the user is seeded (created active, or its roles set) as the `system` actor.
//  - `POST /auth/dev/sign-in` issues a session for that user with no challenge. It is recorded
//    as methods `otp` + `totp` (level 2) with a step-up at issue, so MFA roles and step-up
//    routes work for 5 minutes after each sign-in. (confirm: the recorded methods; the session
//    table allows no "dev" method)
export { createDevProvider } from "./oidc.js";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, isRoleName } from "../../platform/authz/index.js";
import type { RoleName } from "../../platform/authz/index.js";
import type { Config } from "../../platform/config/index.js";
import type { Database } from "../../platform/db/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { logger } from "../../platform/observability/index.js";
import { deviceInfoOf, sessionResponse } from "../sessions/index.js";
import type { Sessions } from "../sessions/index.js";
import { inRequest, userJson } from "../users/index.js";
import type { Users } from "../users/index.js";

export interface DevSignInDeps {
  config: Config;
  db: Database;
  users: Users;
  sessions: Sessions;
}

export interface DevSignIn {
  /** Creates or updates the fixed user; resolves to its id. Call once at boot. */
  seed(): Promise<string>;
  routes(): Route[];
}

const body = z.object({ kind: z.enum(["cookie", "bearer"]).default("cookie") });

/** (confirm: the full name of the seeded user) */
const DEV_USER_NAME = "Development user";

export function createDevSignIn(deps: DevSignInDeps): DevSignIn {
  const { config, db, users, sessions } = deps;
  const dev = config.devSignIn;
  if (config.env === "production") throw new Error("the development sign-in is refused in production");
  if (dev === undefined) throw new Error("the development sign-in needs DEV_SIGN_IN_EMAIL");
  const unknown = dev.roles.filter((role) => !isRoleName(role));
  if (unknown.length > 0) throw new Error(`DEV_SIGN_IN_ROLES: unknown role(s) ${unknown.join(", ")}`);
  const roles = dev.roles.filter(isRoleName) satisfies RoleName[];
  if (roles.length === 0) throw new Error("DEV_SIGN_IN_ROLES: at least one role");

  let userId: string | undefined;

  return {
    async seed() {
      userId = await db.withTransaction({ kind: "system" }, async (trx) => {
        let user = await users.findByContact(trx, { email: dev.email });
        if (user === null) {
          user = await users.createUser(trx, { fullName: DEV_USER_NAME, email: dev.email, status: "active", roles });
        } else {
          if (user.status === "disabled" || user.status === "anonymised") {
            throw new Error("DEV_SIGN_IN_EMAIL names a disabled or anonymised user");
          }
          await users.setRoles(trx, user.userId, roles);
        }
        await users.markContactVerified(trx, user.userId, "email");
        return user.userId;
      });
      logger.warn("development sign-in is enabled", { roles });
      return userId;
    },

    routes() {
      return [
        route({
          method: "POST",
          path: "/auth/dev/sign-in",
          access: accessFor("POST", "/auth/dev/sign-in"),
          body,
          handler: async (ctx) => {
            const id = userId;
            if (id === undefined) throw problem("not_found");
            const result = await inRequest(ctx, null, () =>
              db.withTransaction({ kind: "authentication" }, async (trx) => {
                const user = await users.getUser(trx, id);
                if (user === null || user.status !== "active") throw problem("invalid_credentials", { status: 401 });
                const issued = await sessions.issueSession(trx, id, ctx.body.kind, ["otp", "totp"], deviceInfoOf(ctx.request, "development sign-in"), {
                  stepUp: "totp",
                });
                await audit(trx, { action: "login_success", entityType: "user", entityId: id, metadata: { method: "development" } });
                return { user, issued };
              }),
            );
            return sessionResponse(ctx.reply, result.issued, { user: userJson(result.user), is_new: false });
          },
        }),
      ];
    },
  };
}
