// AP-00 wiring: identity and access (IAM-01 to IAM-05, IAM-08 to IAM-10, the development sign-in). Builds the IAM
// units in dependency order (doc 14 §8) and hands their ports to the lower units:
//  - IAM-10 `recordRegistrationConsent` → IAM-05 `onRegistered`;
//  - IAM-04 `authenticateRequest` → AP-18 `PrincipalResolver`;
//  - IAM-04 CSRF verifier → AP-05 `CsrfVerifier`;
//  - IAM-09 step-up guard → AP-05 `RouteGuards.stepUp`.
// Kept apart from `server.ts` and `routes.ts` so the composition root only calls `buildIam`.
import { createCrypto } from "../platform/crypto/index.js";
import type { Crypto } from "../platform/crypto/index.js";
import type { PrincipalResolver } from "../platform/authz/index.js";
import type { Config } from "../platform/config/index.js";
import type { Database } from "../platform/db/index.js";
import type { Events } from "../platform/events/index.js";
import type { Purger } from "../platform/housekeeping/index.js";
import type { CsrfVerifier, Route, RouteHook } from "../platform/http/index.js";
import { InviteNotPossibleError, challengeRoutes, challengesPurger, createChallenges } from "../iam/challenges/index.js";
import type { Challenges } from "../iam/challenges/index.js";
import { NotifyError } from "../platform/notify/index.js";
import type { Notify } from "../platform/notify/index.js";
import { logger } from "../platform/observability/index.js";
import { appConfig, emailOtpEnabled, oauthProviders as oauthProviderSettings, staffOauthDomains } from "../platform/settings/index.js";
import type { Settings } from "../platform/settings/index.js";
import { createMethodPolicies, methodPolicyRoutes, rolePolicyJson } from "../iam/method-policies/index.js";
import type { MethodPolicies } from "../iam/method-policies/index.js";
import {
  createAuthenticator,
  createRefresh,
  createSessions,
  sessionRoutes,
  sessionsPurger,
  subscribeSessionHandlers,
} from "../iam/sessions/index.js";
import type { Authenticator, PrincipalEnricher, Sessions } from "../iam/sessions/index.js";
import { createOAuth, createProviderClient, google, microsoft, oauthRoutes } from "../iam/oauth/index.js";
import type { ConfiguredProvider, FetchLike } from "../iam/oauth/index.js";
import { countPasskeys, createPasskeys, passkeyChallengesPurger, passkeyRoutes } from "../iam/passkeys/index.js";
import { createStepUp, createStepUpGuard, stepUpRoutes } from "../iam/step-up/index.js";
import { createSecondFactors, secondFactorRoutes, totpEnrolmentsPurger } from "../iam/totp-recovery/index.js";
import { createThrottles, throttlesPurger } from "../iam/throttles/index.js";
import type { Throttles } from "../iam/throttles/index.js";
import { createPrivacy, privacyRoutes } from "../iam/privacy/index.js";
import type { Privacy } from "../iam/privacy/index.js";
import { createUsers, userRoutes } from "../iam/users/index.js";
import type { InviteSender, Users } from "../iam/users/index.js";

export interface IamOptions {
  /** AP-13 and AP-11, for the codes and links of IAM-05. */
  notify: Notify;
  settings: Settings;
  /** AP-06; built here from the config when the caller has none. */
  crypto?: Crypto;
  /** AP-16; without it `UserDisabled` is not published and the IAM-04 handlers are not subscribed. */
  events?: Events;
  /** PRT-01's `PrincipalEnricher`, once PRT-01 is built. */
  enricher?: PrincipalEnricher;
}

export interface Iam {
  users: Users;
  /** IAM-10; the modules' `Anonymiser` and `DataExporter` are registered on it by `registerPrivacyPorts` (wiring/privacy.ts). */
  privacy: Privacy;
  policies: MethodPolicies;
  throttles: Throttles;
  sessions: Sessions;
  challenges: Challenges;
  invite: InviteSender;
  authenticator: Authenticator;
  resolvePrincipal: PrincipalResolver;
  csrf: CsrfVerifier;
  /** AP-05 `RouteGuards.stepUp`: IAM-09 `requireStepUp`. */
  stepUp(action: string): RouteHook;
  /** AP-20 purgers of IAM-03 to IAM-05 and IAM-08; AP-00 registers them. */
  purgers: Purger[];
  /** The `/api/v1` routes of the IAM units (web role); seeds the development user when enabled. */
  webRoutes(): Promise<Route[]>;
}

/** The user stays created when the invite cannot go out; staff see it in the answer. */
function inviteSender(challenges: Challenges): InviteSender {
  return async (user, invitedBy) => {
    try {
      await challenges.issueInvite(user.userId, invitedBy);
      return true;
    } catch (error) {
      if (error instanceof InviteNotPossibleError || error instanceof NotifyError) {
        logger.warn("invite not sent", { user_id: user.userId, reason: error instanceof NotifyError ? error.kind : error.reason });
        return false;
      }
      throw error;
    }
  };
}

/**
 * The providers with credentials in the configuration. A development machine without Google credentials gets a stand-in.
 */
async function configuredProviders(config: Config): Promise<{ providers: Map<string, ConfiguredProvider>; routes: Route[] }> {
  const providers = new Map<string, ConfiguredProvider>();
  const call: FetchLike = (url, init) => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) });
  for (const [name, adapter] of Object.entries({ google, microsoft })) {
    const client = config.oauth[name];
    if (client === undefined) continue;
    const credentials = { clientId: client.clientId, clientSecret: client.clientSecret.reveal() };
    providers.set(name, { adapter, client: createProviderClient(adapter, credentials, `${config.http.publicOrigin}/api/v1/auth/oauth/${name}/callback`, call) });
  }
  if (providers.has("google") || config.devSignIn === undefined || config.env !== "development") return { providers, routes: [] };
  const { createDevProvider } = await import("../iam/dev-sign-in/index.js");
  const stand = createDevProvider(config.http.publicOrigin);
  providers.set("google", stand.provider);
  return { providers, routes: stand.routes() };
}

export async function buildIam(config: Config, db: Database, options: IamOptions): Promise<Iam> {
  const crypto = options.crypto ?? createCrypto(config);
  const users = createUsers(options.events === undefined ? {} : { events: options.events });
  const policies = createMethodPolicies(db);
  const throttles = createThrottles(crypto);
  const sessions = createSessions({ crypto, policies });
  const authenticator = createAuthenticator({
    db,
    crypto,
    policies,
    ...(options.enricher === undefined ? {} : { enricher: options.enricher }),
  });
  const rotateRefresh = createRefresh({ db, crypto, policies });
  // IAM-10 before IAM-05: registration records the consent to the notice version in force (behaviour 1).
  const privacy = createPrivacy({
    db, users, ...(options.events === undefined ? {} : { events: options.events }),
    noticeVersion: async () => (await options.settings.getSetting(appConfig)).notice_version,
  });
  const challenges = createChallenges({
    db,
    crypto,
    users,
    sessions,
    policies,
    throttles,
    notify: options.notify,
    emailOtpEnabled: () => options.settings.getSetting(emailOtpEnabled),
    publicOrigin: config.http.publicOrigin,
    log: logger,
    onRegistered: (trx, userId) => privacy.recordRegistrationConsent(trx, userId),
  });
  const factors = createSecondFactors({
    db,
    crypto,
    users,
    sessions,
    throttles,
    countPasskeys,
    notify: options.notify,
    issuer: async () => (await options.settings.getSetting(appConfig)).site_name,
    requireFreshStepUp: (principal) => stepUp.requireFresh(principal, "factor_change"),
  });
  const passkeys = createPasskeys({
    db, crypto, users, sessions, policies, throttles, notify: options.notify, publicOrigin: config.http.publicOrigin, hasTotp: factors.hasTotp,
    siteName: async () => (await options.settings.getSetting(appConfig)).site_name,
    requireFreshStepUp: (principal) => stepUp.requireFresh(principal, "factor_change"),
  });
  const stepUp = createStepUp({ db, policies, sessions, users, challenges, factors, passkeys });
  stepUp.registerAction("factor_change", "IAM-08");
  stepUp.registerAction("user_admin", "IAM-01");
  stepUp.registerAction("rate_card_publish", "TAR-01");
  stepUp.registerAction("rule_approve", "COM-02");
  stepUp.registerAction("payout_approve", "COM-05");
  const oauthProviders = await configuredProviders(config);
  const oauth = createOAuth({
    db, crypto, users, sessions, policies, throttles, notify: options.notify, log: logger, providers: oauthProviders.providers, countPasskeys,
    rules: async (provider) => {
      const chosen = (await options.settings.getSetting(oauthProviderSettings))[provider];
      return chosen?.enabled === false ? undefined : { tenant: chosen?.tenant, staffDomains: await options.settings.getSetting(staffOauthDomains) };
    },
    requireFreshStepUp: (principal) => stepUp.requireFresh(principal, "factor_change"),
  });
  options.notify.registerContactResolver(async (userId) => {
    const user = await db.withTransaction({ kind: "system" }, (trx) => users.getUser(trx, userId));
    if (user === null || user.status !== "active") return null;
    return {
      ...(user.emailAddress === undefined || user.emailVerifiedAt === undefined ? {} : { email: user.emailAddress }),
      ...(user.mobileNumber === undefined || user.mobileVerifiedAt === undefined ? {} : { mobileE164: user.mobileNumber }),
    };
  });
  if (options.events !== undefined) subscribeSessionHandlers(options.events, sessions, options.enricher);

  return {
    users,
    privacy,
    policies,
    throttles,
    sessions,
    challenges,
    invite: inviteSender(challenges),
    authenticator,
    resolvePrincipal: authenticator.authenticateRequest,
    csrf: authenticator.csrfVerifier,
    stepUp: createStepUpGuard(stepUp),
    purgers: [throttlesPurger(db), sessionsPurger(db), challengesPurger(db), totpEnrolmentsPurger(db), passkeyChallengesPurger(db)],

    async webRoutes() {
      const routes: Route[] = [
        ...userRoutes({
          db,
          users,
          invite: inviteSender(challenges),
          me: {
            authPolicy: async (roles) => ({ ...rolePolicyJson(await policies.effectivePolicy(roles)), step_up_methods: await stepUp.methods() }),
            factors: async (userId) => {
              const enrolled = await factors.factorsOf(userId);
              const linked = await db.withTransaction({ kind: "system" }, (trx) => oauth.linkedOf(trx, userId));
              return { passkeys: enrolled.passkeys, totp: enrolled.totp, recovery_codes_left: enrolled.recoveryCodesLeft, linked_accounts: linked };
            },
          },
        }),
        ...methodPolicyRoutes({ db, policies }),
        ...sessionRoutes({ db, sessions, rotateRefresh }),
        ...challengeRoutes(challenges),
        ...passkeyRoutes(passkeys, crypto),
        ...secondFactorRoutes(factors),
        ...stepUpRoutes(stepUp),
        ...oauthRoutes(oauth, crypto),
        ...oauthProviders.routes,
        ...privacyRoutes({ db, privacy, requireFreshStepUp: (principal) => stepUp.requireFresh(principal, "user_admin") }),
      ];
      // doc 14 §8: loaded only outside production and only when configured (AP-01 refuses the
      // key in production), so a production process never imports the module.
      if (config.devSignIn !== undefined && config.env !== "production") {
        const { createDevSignIn } = await import("../iam/dev-sign-in/index.js");
        const dev = createDevSignIn({ config, db, users, sessions });
        await dev.seed();
        routes.push(...dev.routes());
      }
      return routes;
    },
  };
}
