// AP-15 observability, health (specs/16 "## AP-15", behaviour 4): /healthz (process up),
// /readyz (database reachable, migrations at the expected version). Doc 20 §8 adds the
// required drivers. The checks are given by the composition root: this unit may not import AP-02.
import { describe, expect, it } from "vitest";
import { healthRoutes } from "./index.js";
import type { HealthRoute, Logger, ReadinessCheck } from "./index.js";
import { buildHealthRoutes } from "./health.js";

interface Logged {
  level: string;
  msg: string;
  fields: Record<string, unknown> | undefined;
}

function recorder(): { log: Logger; logged: Logged[] } {
  const logged: Logged[] = [];
  const log: Logger = {
    info: (msg, fields) => void logged.push({ level: "info", msg, fields }),
    warn: (msg, fields) => void logged.push({ level: "warn", msg, fields }),
    error: (msg, fields) => void logged.push({ level: "error", msg, fields }),
    child: () => log,
  };
  return { log, logged };
}

function route(routes: readonly HealthRoute[], path: string): HealthRoute {
  const found = routes.find((candidate) => candidate.path === path);
  if (found === undefined) throw new Error(`no route ${path}`);
  return found;
}

const ok = (name: string): ReadinessCheck => ({ name, check: async () => undefined });
const failing = (name: string, message: string): ReadinessCheck => ({
  name,
  check: async () => {
    throw new Error(message);
  },
});

describe("health routes", () => {
  it("are GET /healthz and GET /readyz, nothing else", () => {
    const routes = healthRoutes([ok("database")]);
    expect(routes.map((candidate) => `${candidate.method} ${candidate.path}`)).toEqual(["GET /healthz", "GET /readyz"]);
  });

  it("/healthz answers 200 while the process is up, whatever the checks say", async () => {
    const { log } = recorder();
    const routes = buildHealthRoutes([failing("database", "down")], log);
    expect(await route(routes, "/healthz").handler()).toEqual({ status: 200, body: { status: "ok" } });
  });

  it("/readyz answers 200 when the database and the migrations checks pass", async () => {
    const { log, logged } = recorder();
    const routes = buildHealthRoutes([ok("database"), ok("migrations")], log);
    expect(await route(routes, "/readyz").handler()).toEqual({
      status: 200,
      body: { status: "ok", checks: { database: "ok", migrations: "ok" } },
    });
    expect(logged).toEqual([]);
  });

  it("/readyz answers 503 when the database is not reachable, and names the check only", async () => {
    const { log, logged } = recorder();
    const routes = buildHealthRoutes([failing("database", "connect ECONNREFUSED 10.0.0.5:5432"), ok("migrations")], log);
    const response = await route(routes, "/readyz").handler();
    expect(response).toEqual({
      status: 503,
      body: { status: "unavailable", checks: { database: "failed", migrations: "ok" } },
    });
    expect(JSON.stringify(response)).not.toContain("ECONNREFUSED");
    expect(logged).toHaveLength(1);
    expect(logged[0]?.level).toBe("error");
    expect(logged[0]?.fields?.check).toBe("database");
    expect(logged[0]?.fields?.err).toBeInstanceOf(Error);
  });

  it("/readyz answers 503 when the migrations are not at the expected version", async () => {
    const { log } = recorder();
    const routes = buildHealthRoutes([ok("database"), failing("migrations", "expected 0011, found 0009")], log);
    const response = await route(routes, "/readyz").handler();
    expect(response.status).toBe(503);
    expect(response.body.checks).toEqual({ database: "ok", migrations: "failed" });
  });

  it("runs every check on every call, also after a failure", async () => {
    const { log } = recorder();
    let up = false;
    let calls = 0;
    const database: ReadinessCheck = {
      name: "database",
      check: async () => {
        calls += 1;
        if (!up) throw new Error("down");
      },
    };
    let driverCalls = 0;
    const storage: ReadinessCheck = {
      name: "storage",
      check: async () => {
        driverCalls += 1;
      },
    };
    const ready = route(buildHealthRoutes([database, storage], log), "/readyz");
    expect((await ready.handler()).status).toBe(503);
    up = true;
    expect((await ready.handler()).status).toBe(200);
    expect(calls).toBe(2);
    expect(driverCalls).toBe(2);
  });

  it("a check that throws instead of rejecting counts as failed", async () => {
    const { log } = recorder();
    const broken: ReadinessCheck = {
      name: "database",
      check: () => {
        throw new Error("sync");
      },
    };
    const response = await route(buildHealthRoutes([broken], log), "/readyz").handler();
    expect(response).toEqual({ status: 503, body: { status: "unavailable", checks: { database: "failed" } } });
  });

  it("a failed check is never hidden by a passing check of the same name", async () => {
    const { log } = recorder();
    const response = await route(buildHealthRoutes([failing("database", "down"), ok("database")], log), "/readyz").handler();
    expect(response.status).toBe(503);
    expect(response.body.checks).toEqual({ database: "failed" });
  });

  it("a failed check that is not required leaves /readyz at 200, degraded, and names it (OQ-92)", async () => {
    const { log, logged } = recorder();
    const replica: ReadinessCheck = { ...failing("database_readonly", "replica down"), required: false };
    const response = await route(buildHealthRoutes([ok("database"), replica], log), "/readyz").handler();
    expect(response).toEqual({ status: 200, body: { status: "degraded", checks: { database: "ok", database_readonly: "failed" } } });
    expect(logged.map((entry) => entry.level)).toEqual(["warn"]);
  });

  it("a check that is not required never makes /readyz ready alone, nor hides a failed primary", async () => {
    const { log } = recorder();
    const replica: ReadinessCheck = { ...ok("database_readonly"), required: false };
    const alone = await route(buildHealthRoutes([replica], log), "/readyz").handler();
    expect(alone.status).toBe(503);
    const primaryDown = await route(buildHealthRoutes([failing("database", "down"), replica], log), "/readyz").handler();
    expect(primaryDown).toEqual({ status: 503, body: { status: "unavailable", checks: { database: "failed", database_readonly: "ok" } } });
  });

  it("/readyz is not ready when no check was registered", async () => {
    const { log } = recorder();
    const response = await route(buildHealthRoutes([], log), "/readyz").handler();
    expect(response).toEqual({ status: 503, body: { status: "unavailable", checks: {} } });
  });
});
