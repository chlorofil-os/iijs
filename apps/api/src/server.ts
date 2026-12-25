// AP-00 server, the composition root (specs/16 "## AP-00"): the only unit that knows every
// module. Builds the units in dependency order (doc 14 §8), wires the ports (doc 14 §6) and the
// routes, and runs one process role. `main.ts` is the command line around it.
//
// Built so far: AP-01 config, AP-02 db, AP-05 http, AP-06 crypto, AP-07 audit, AP-08 jobs,
// AP-09 storage, AP-10 documents, AP-11 settings, AP-13 notify, AP-14 pdf, AP-15 observability,
// AP-16 events, AP-18 authz, AP-20 housekeeping (wiring/platform.ts), IAM-01 to IAM-05,
// IAM-08, IAM-09 (wiring/iam.ts), and the ChloroFilOS contract surface (WS-01 store, WS-02 sync, WS-03 stream, WS-04
// share, WS-05 engagement, WS-07 directory, WS-06 assistant while offered) at `/api/chlorofil`. WS-05's
// inbox is also AP-13's in-app channel; its outgoing requests pass the request-forgery guard and Web Push
// needs VAPID keys (OQ-82, wiring/engagement.ts). Ports of units not built yet have interim
// implementations below, each marked.
import { createPartnerEnricher } from "./partners/partners/index.js";
import { reportRoutes } from "./reporting/reports/index.js";
import { buildCommission } from "./wiring/commission.js";
import { buildPolicies } from "./wiring/policies.js";
import { buildExtraction } from "./wiring/extraction.js";
import { buildPartners } from "./wiring/partners.js";
import { registerPrivacyPorts } from "./wiring/privacy.js";
import { registerInAppChannel } from "./wiring/notifications.js";
import { mountClient } from "./wiring/client.js";
import { buildEngagement, buildUserStream, engagementCapabilities, engagementRoutes } from "./wiring/engagement.js";
import { registerUserStreamRoutes } from "./workspace/engagement/index.js";
import type { UserStreamService } from "./workspace/engagement/index.js";
import { sql } from "kysely";
import type { Config } from "./platform/config/index.js";
import { createDb } from "./platform/db/index.js";
import { STAFF_ROLES, createAccessGuard } from "./platform/authz/index.js";
import { buildIam } from "./wiring/iam.js";
import type { Iam } from "./wiring/iam.js";
import { registerUploadParser } from "./platform/documents/index.js";
import { createApp } from "./platform/http/index.js";
import type { App, Route, RouteGuards } from "./platform/http/index.js";
import { logger } from "./platform/observability/index.js";
import type { ReadinessCheck } from "./platform/observability/index.js";
import { createDirectoryHandlers, ensureWorkspaces, listFor, membershipOf, roleProvisioner, subscribeDirectoryHandlers } from "./workspace/directory/index.js";
import { createEngagementRepository, createInAppChannel, workspaceAudience } from "./workspace/engagement/index.js";
import { CSRF_COOKIE, SESSION_COOKIE } from "./iam/sessions/index.js";
import { CSRF_HEADER } from "./platform/http/index.js";
import type { WorkspaceAccess } from "./workspace/store/index.js";
import { DOCUMENT_LIMITS, createStoreHandlers, createWorkspaceRepository } from "./workspace/store/index.js";
import { createSyncHandlers } from "./workspace/sync/index.js";
import { STREAM_MAX_SECONDS, createStreamService, createStreamTickets, registerStreamRoutes, revalidateWith } from "./workspace/stream/index.js";
import type { StreamService } from "./workspace/stream/index.js";
import { createShare, createShareHandlers, createShareRepository, subscribeShareHandlers } from "./workspace/share/index.js";
import type { SharePeople } from "./workspace/share/index.js";
import { CONTRACT_BASE, contractRoutes, mountContractSurface } from "./wiring/contract.js";
import { createLlm } from "./platform/llm/index.js";
import { featureFlags } from "./platform/settings/index.js";
import { ASSISTANT_CAPABILITY_LIMITS, assistantOffered, createAssistant, registerAssistantRoutes } from "./workspace/assistant/index.js";
import { buildPlatform } from "./wiring/platform.js";
import type { PlatformOptions, PlatformUnits } from "./wiring/platform.js";
import { buildTariff, tariffRoutes } from "./wiring/tariff.js";
import { checkRouteTable, domainRoutes, mountHealth, mountPublicRoutes, registerDomainRoutes } from "./wiring/routes.js";

export type ProcessRole = "web" | "worker";

export interface Server {
  /**
   * Adds `/api/v1` routes before `start()` (for a unit wired outside `wiring/routes.ts`, and
   * for tests). Throws after start.
   */
  registerRoutes(routes: readonly Route[]): void;
  /** The platform units, for units wired outside this file and for tests. */
  readonly platform: PlatformUnits;
  /** A request to the HTTP app without a listener (Fastify `inject`), for tests. */
  inject(request: { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string; headers?: Record<string, string>; payload?: string }): Promise<{ statusCode: number; body: string }>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Raw contract body cap: the stored-document limit plus room for `meta` and whitespace. */
const CONTRACT_BODY_LIMIT = DOCUMENT_LIMITS.maxDocumentBytes + 64 * 1024;

// --- Ports ------------------------------------------------------------------------------------

/** AP-18 gets the principal from IAM-04 `authenticateRequest`; the step-up guard is IAM-09. */
function guards(iam: Iam): RouteGuards {
  return {
    access: createAccessGuard(iam.resolvePrincipal),
    stepUp: (action) => iam.stepUp(action),
  };
}

// --------------------------------------------------------------------------------------------

/**
 * Builds the server of one process role. `web` serves the domain API, the contract surface, the
 * public manifest and storage download, and health; `worker` serves health only and runs the
 * pg-boss workers and schedules (AP-08, AP-20). Both roles define every queue and start AP-08,
 * so a web node can enqueue. (confirm: the worker's health listener uses the same HTTP_HOST /
 * HTTP_PORT) `options` carries what an installation supplies beyond its configuration (the KMS
 * client of profiles M and L).
 */
export async function buildServer(config: Config, role: ProcessRole, options: PlatformOptions = {}): Promise<Server> {
  // Tier 0–1: config is loaded by the caller (fail fast in main.ts), then the pool.
  const db = createDb(config);
  let app: App | undefined;
  let platform: PlatformUnits | undefined;
  let started = false;
  /** WS-03 open streams (web role), ended on stop so the listener can close. */
  let streams: StreamService | undefined;
  /** WS-05 open user streams (web role), ended on stop as the WS-03 ones. */
  let userStreams: UserStreamService | undefined;

  try {
    // Tiers 1–4 of the platform: constructed only, no I/O (queues are defined, not created).
    platform = buildPlatform(config, db, role, options);
    // IAM-01 to IAM-05: sign-in and the session layer behind the AP-18 guard and the AP-05 CSRF check.
    const iam = await buildIam(config, db, { notify: platform.notify, settings: platform.settings, crypto: platform.crypto,
      events: platform.events, enricher: createPartnerEnricher(db) });
    for (const purger of iam.purgers) platform.housekeeping.registerPurger(purger);
    const repository = createWorkspaceRepository(db);
    subscribeDirectoryHandlers(platform.events, { repository, provisioner: roleProvisioner });
    // WS-04: grants and links; UserDisabled and UserAnonymised revoke a user's grants (doc 14 §5).
    const shares = createShareRepository(db);
    const share = createShare({ shares, workspaces: repository });
    // OQ-88: a role change ends the direct grants to someone left without a staff role; IAM-01 is asked as the system actor.
    subscribeShareHandlers(platform.events, shares, {
      holdsStaffRole: userId => db.withTransaction({ kind: "system" }, async tx =>
        (await iam.users.getUser(tx, userId))?.roles.some(role => STAFF_ROLES.includes(role)) ?? false),
    });
    const tariff = buildTariff(platform, { publicOrigin: config.http.publicOrigin, throttles: iam.throttles });

    const partners = buildPartners(platform, iam);
    const policies = buildPolicies(platform, partners.partners);
    // POL-04 (AI-1): its queues in both roles; off by default (wiring/extraction.ts).
    const extraction = buildExtraction(config, platform, partners.partners);
    const commission = buildCommission(platform, partners.partners, partners.kyc, iam.users, policies.booking);
    // IAM-10: the modules' Anonymiser and DataExporter ports (doc 14 §6).
    registerPrivacyPorts(iam.privacy, { db, partners: partners.partners, statementExporter: commission.exporter });
    // AP-13's in-app channel: WS-05's inbox (doc 14 §6 `InAppChannel`), written in the notify.deliver job as `system`.
    registerInAppChannel(platform.notify, createInAppChannel({ repository: createEngagementRepository(db), audience: workspaceAudience(iam.users) }));
    // What a caller holds: WS-07 membership over the whole workspace, WS-04 grants and redeemed
    // links on card subtrees.
    const access: WorkspaceAccess = {
      view: (caller, ws) => db.withTransaction(caller.actor, async tx => ({
        workspace: (await membershipOf(tx, caller, ws))?.held ?? null, cards: await share.cardsHeld(caller, ws),
      })),
    };
    // WS-05 engagement in both roles: it defines its two AP-08 queues (worker runs them, web enqueues).
    const engagement = buildEngagement(config, db, platform, { store: repository, access, users: iam.users });

    // Tier 2: the HTTP kernel with the guards of the higher units.
    app = await createApp({ config, csrf: iam.csrf, guards: guards(iam) });

    // AP-15 `/readyz`: the primary reachable through the app pool; the read path (the replica in
    // profile L, OQ-92) is reported beside it and never makes the process unready. (confirm: "migrations
    // at the expected version" needs the expected version from AP-03, which has no runtime interface yet)
    const checks: ReadinessCheck[] = [
      { name: "database", check: () => db.withTransaction({ kind: "system" }, async (trx) => void (await sql`select 1`.execute(trx))) },
      { name: "database_readonly", required: false, check: () => db.withReadonly(async (trx) => void (await sql`select 1`.execute(trx))) },
    ];
    mountHealth(app.server, checks);

    if (role === "web") {
      // AP-10: the multipart parser of upload routes (AP-05 leaves the transport to AP-10).
      await registerUploadParser(app.server);

      // WS-01 / WS-02 / WS-04 / WS-05 / WS-07: the ChloroFilOS contract surface (doc 13 §6 Surface A).
      const notifications = engagementCapabilities(engagement);
      // WS-01 / WS-02 writes record their WS-05 activity and watch notices before they commit (OQ-87).
      const recorded = engagement.recording(repository);
      const store = createStoreHandlers({ repository: recorded, access, basePath: CONTRACT_BASE });
      // WS-06: the assistant is offered only with an AP-19 driver and the AI flag on at start
      // (no provider is approved yet, OQ-47 and OQ-85); the flag is read only when a driver is set.
      const llm = createLlm(config);
      const settings = platform.settings;
      const aiFlag = async (): Promise<boolean> => (await settings.getSetting(featureFlags)).ai_features;
      const assistantOn = assistantOffered(llm, llm.enabled && (await aiFlag()));
      const directory = createDirectoryHandlers({
        repository, access, basePath: CONTRACT_BASE,
        capabilities: { levels: ["L0", "L1", "L2", "L3"], auth: [
          { type: "cookie", loginUrl: "/sign-in", cookieName: SESSION_COOKIE, csrf: { cookie: CSRF_COOKIE, header: CSRF_HEADER } },
          { type: "bearer" },
        ], features: { streamTicket: true, ...notifications.features, ...(assistantOn ? { assistant: true } : {}) }, streamMaxSeconds: STREAM_MAX_SECONDS,
        notifications: notifications.notifications,
        ...(assistantOn ? { limits: ASSISTANT_CAPABILITY_LIMITS } : {}) },
        ports: {
          list: async caller => {
            const granted = await share.workspacesGranted(caller);
            return db.withTransaction(caller.actor, tx => listFor(tx, caller, granted));
          },
          ensure: async caller => {
            await ensureWorkspaces({ repository: repository.as(caller.actor), provisioner: roleProvisioner }, caller);
          },
          me: caller => db.withTransaction(caller.actor, async tx => {
            const user = await iam.users.getUser(tx, caller.userId);
            return user ? { name: user.fullName } : null;
          }),
          provisioned: (caller, ws) => db.withTransaction(caller.actor, async tx =>
            (await membershipOf(tx, caller, ws))?.provisioned ?? false),
        },
      });
      const sync = createSyncHandlers({ repository: recorded, access });
      // WS-04 with named staff (OQ-81): who a card may be shared with, read as the system actor (name, status and roles only).
      const people: SharePeople = {
        find: userId => db.withTransaction({ kind: "system" }, async tx => {
          const user = await iam.users.getUser(tx, userId);
          return user === null ? null
            : { name: user.fullName, activeStaff: user.status === "active" && user.roles.some(role => STAFF_ROLES.includes(role)) };
        }),
      };
      const shareHandlers = createShareHandlers({ repository, shares, access, people });
      // WS-03: the L3 stream over the WS-02 change feed, sessions re-validated through IAM-04
      // (by id, never sliding the idle expiry); stream tickets in the database every node shares;
      // the WS-05 activity entries as `activity.appended` (feature activity, OQ-87).
      const stream = createStreamService({
        repository, access, revalidate: revalidateWith(iam.authenticator), tickets: createStreamTickets(db),
        activity: engagement.streamActivity,
      });
      streams = stream;
      const userStream = buildUserStream(db, iam.authenticator);
      userStreams = userStream;
      await mountContractSurface(app.server, {
        iam,
        bodyLimit: CONTRACT_BODY_LIMIT,
        routes: [...contractRoutes({ directory, store, sync, share: shareHandlers }), ...engagementRoutes(engagement.handlers)],
        mount: (scope, csrf) => {
          registerStreamRoutes(scope, { stream, authenticator: iam.authenticator, csrf });
          registerUserStreamRoutes(scope, { stream: userStream, authenticator: iam.authenticator, csrf });
          if (assistantOn) {
            registerAssistantRoutes(scope, { assistant: createAssistant({ llm, enabled: aiFlag, access }), authenticator: iam.authenticator, csrf });
          }
        },
      });

      // Public routes outside /api/v1: the manifest at the site root, the fs storage download.
      mountPublicRoutes(app.server, platform);
      if (config.http.webRoot !== undefined) await mountClient(app.server, config.http.webRoot);

      // The domain API at /api/v1.
      registerDomainRoutes(app, await iam.webRoutes());
      registerDomainRoutes(app, domainRoutes(platform, partners.partners));
      registerDomainRoutes(app, tariffRoutes(tariff));
      registerDomainRoutes(app, partners.routes);
      registerDomainRoutes(app, policies.routes);
      registerDomainRoutes(app, extraction.routes);
      registerDomainRoutes(app, commission.routes);
      registerDomainRoutes(app, reportRoutes(db));
    }
  } catch (err) {
    await db.close();
    throw err;
  }

  const built = app;
  const units = platform;
  return {
    platform: units,

    async inject(request) {
      const response = await built.server.inject(request);
      return { statusCode: response.statusCode, body: response.body };
    },

    registerRoutes(routes) {
      if (started) throw new Error("routes must be registered before start()");
      if (role !== "web") throw new Error("the worker role serves no domain routes");
      registerDomainRoutes(built, routes);
    },

    async start() {
      if (started) return;
      checkRouteTable(built);
      started = true;
      // AP-08: connect and create or update every defined queue (both roles); the worker then
      // runs the handlers and the AP-20 schedules. The pgboss schema is installed by db:migrate.
      await units.jobs.start();
      if (role === "worker") await units.jobs.startWorkers();
      await built.server.listen({ host: config.http.host, port: config.http.port });
      logger.info("api started", {
        role,
        address: `http://${config.http.host}:${String(config.http.port)}`,
        contract: role === "web" ? CONTRACT_BASE : undefined,
      });
    },

    async stop() {
      // Stops accepting connections and waits for the in-flight requests, then drains the jobs
      // (running handlers finish), closes the PDF browser, then the pools.
      try {
        // A hijacked stream response is never "in flight" to Fastify; end them first.
        streams?.closeAll();
        userStreams?.closeAll();
        await built.server.close();
      } finally {
        try {
          await units.jobs.stop();
        } finally {
          try {
            await units.pdf.close();
          } finally {
            await db.close();
          }
        }
      }
    },
  };
}
