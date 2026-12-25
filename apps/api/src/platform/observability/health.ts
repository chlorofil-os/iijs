// AP-15 observability, health (specs/16 "## AP-15", behaviour 4): `/healthz` (process up) and
// `/readyz` (database reachable, migrations at the expected version; doc 20 §8 adds the required
// drivers).
//
// This unit may import AP-01 only (doc 14 §3.2), so it holds neither a database pool (AP-02) nor
// the Fastify app (AP-05): the composition root (AP-00) hands in the checks and registers the
// routes returned here. (confirm: the route and check shapes; the specs name the two paths and
// what `/readyz` verifies, not how the checks reach this unit or the response bodies)
import type { Logger } from "./logger.js";

/**
 * One thing `/readyz` verifies. `check` resolves when it is ready and rejects when it is not. A check with
 * `required: false` reports a path the process can do without (the read replica, OQ-92): when it fails, `/readyz`
 * stays 200 with status `degraded` and names it, so a load balancer keeps the process.
 */
export interface ReadinessCheck {
  name: string;
  check(): Promise<void>;
  required?: boolean;
}

export interface HealthResponse {
  status: 200 | 503;
  body: { status: "ok" | "degraded" | "unavailable"; checks?: Record<string, "ok" | "failed"> };
}

export interface HealthRoute {
  method: "GET";
  path: string;
  handler(): Promise<HealthResponse>;
}

export function buildHealthRoutes(checks: readonly ReadinessCheck[], log: Logger): HealthRoute[] {
  async function ready(): Promise<HealthResponse> {
    const results = await Promise.all(
      checks.map(async ({ name, check, required = true }) => {
        try {
          await check();
          return { name, passed: true, required };
        } catch (err) {
          // The reason goes to the log only: the response names the check and nothing else.
          if (required) log.error("readiness check failed", { check: name, err });
          else log.warn("readiness check failed", { check: name, err });
          return { name, passed: false, required };
        }
      }),
    );
    const outcome: Record<string, "ok" | "failed"> = {};
    for (const { name, passed } of results) {
      if (!passed) outcome[name] = "failed";
      else if (outcome[name] === undefined) outcome[name] = "ok";
    }
    // Nothing required verified is not ready: `/readyz` must not pass because the checks were left out.
    const isReady = results.some((result) => result.required) && results.every((result) => result.passed || !result.required);
    const status = !isReady ? "unavailable" : results.every((result) => result.passed) ? "ok" : "degraded";
    return { status: isReady ? 200 : 503, body: { status, checks: outcome } };
  }

  return [
    { method: "GET", path: "/healthz", handler: async () => ({ status: 200, body: { status: "ok" } }) },
    { method: "GET", path: "/readyz", handler: ready },
  ];
}
