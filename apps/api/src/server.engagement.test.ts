// AP-00 (specs/16 "## AP-00") with WS-05 engagement mounted (specs/19 "## WS-05", OQ-82): the
// contract operations answer on the contract surface, /capabilities declares `notifications` with
// its connectors, and Web Push only with VAPID keys. Built from profile S as `main.ts --role web`
// does, then asked through Fastify inject: no listener, no database (every route asked here
// refuses an unsigned caller before any query). Every value is a made-up fixture.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig, profileEnv } from "./platform/config/index.js";
import { buildServer } from "./server.js";
import type { Server } from "./server.js";

const dir = mkdtempSync(join(tmpdir(), "ws05-mount-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, "index.html"), "<!doctype html><title>calc</title>\n");

/** AP-05 answers only the public origin's Host. */
const HOST = new URL(profileEnv("s").PUBLIC_ORIGIN ?? "").host;
const WS = "2f9b8a3e-6c1d-4e0a-9a51-6d3f0f4f2b10";
const ID = "0190b000-0000-7000-8000-000000000001";

/** Every WS-05 operation of the contract, as a client would call it. */
const OPERATIONS: ReadonlyArray<readonly ["GET" | "POST" | "PUT" | "PATCH" | "DELETE", string]> = [
  ["GET", `/workspaces/${WS}/people`],
  ["GET", `/workspaces/${WS}/activity`],
  ["GET", "/me/notifications"],
  ["POST", "/me/notifications/read"],
  ["DELETE", `/me/notifications/${ID}`],
  ["POST", `/workspaces/${WS}/notifications`],
  ["GET", `/workspaces/${WS}/notifications/scheduled`],
  ["DELETE", `/workspaces/${WS}/notifications/scheduled/renewal-1`],
  ["GET", "/me/notification-channels"],
  ["POST", "/me/notification-channels"],
  ["PATCH", `/me/notification-channels/${ID}`],
  ["DELETE", `/me/notification-channels/${ID}`],
  ["POST", `/me/notification-channels/${ID}/test`],
  ["POST", "/me/notification-channels/connect/webhook"],
  ["GET", `/workspaces/${WS}/notification-channels`],
  ["POST", `/workspaces/${WS}/notification-channels`],
  ["PATCH", `/workspaces/${WS}/notification-channels/${ID}`],
  ["DELETE", `/workspaces/${WS}/notification-channels/${ID}`],
  ["POST", `/workspaces/${WS}/notification-channels/${ID}/test`],
  ["POST", `/workspaces/${WS}/notification-channels/connect/webhook`],
  ["GET", "/me/notification-preferences"],
  ["PUT", "/me/notification-preferences"],
  ["POST", "/me/push-subscriptions"],
  ["DELETE", "/me/push-subscriptions?endpoint=https%3A%2F%2Fpush.example.net%2Fa"],
  ["GET", "/me/watches"],
  ["POST", "/me/watches"],
  ["DELETE", `/me/watches/${ID}`],
  ["GET", "/me/stream"],
  ["POST", "/me/stream-ticket"],
];

function vapid(): Record<string, string> {
  const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x ?? "", "base64url"), Buffer.from(jwk.y ?? "", "base64url")]);
  return { WEB_PUSH_PUBLIC_KEY: point.toString("base64url"), WEB_PUSH_PRIVATE_KEY: jwk.d ?? "", WEB_PUSH_SUBJECT: "mailto:push@example.com" };
}

async function web(overrides: Record<string, string> = {}): Promise<Server> {
  return buildServer(loadConfig(profileEnv("s", { WEB_ROOT: dir, ...overrides })), "web");
}

async function capabilities(server: Server): Promise<{ features: Record<string, boolean>; notifications?: { connectors: { kind: string }[]; webPush?: { vapidPublicKey: string } } }> {
  const response = await server.inject({ method: "GET", url: "/api/chlorofil/capabilities", headers: { host: HOST } });
  expect(response.statusCode).toBe(200);
  return JSON.parse(response.body) as Awaited<ReturnType<typeof capabilities>>;
}

describe("AP-00: WS-05 engagement on the contract surface", () => {
  it("without VAPID keys it starts, declares notifications with the inbox and the webhook, and no Web Push", async () => {
    const server = await web();
    try {
      const body = await capabilities(server);
      // The WS-01 / WS-02 writes record their activity (OQ-87): the feature is declared.
      expect(body.features).toMatchObject({ notifications: true, activity: true, streamTicket: true });
      expect(body.notifications?.connectors.map((c) => c.kind)).toEqual(["inApp", "webhook"]);
      expect(body.notifications?.webPush).toBeUndefined();
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("with VAPID keys it declares Web Push and its public key", async () => {
    const keys = vapid();
    const server = await web(keys);
    try {
      const body = await capabilities(server);
      expect(body.notifications?.connectors.map((c) => c.kind)).toEqual(["inApp", "webPush", "webhook"]);
      expect(body.notifications?.webPush).toEqual({ vapidPublicKey: keys["WEB_PUSH_PUBLIC_KEY"] });
      expect(JSON.stringify(body)).not.toContain(keys["WEB_PUSH_PRIVATE_KEY"]);
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("mounts every operation: each answers an unsigned caller 401, none is unknown", async () => {
    const server = await web();
    try {
      for (const [method, path] of OPERATIONS) {
        const response = await server.inject({ method, url: `/api/chlorofil${path}`, headers: { host: HOST } });
        expect(response.statusCode, `${method} ${path}`).toBe(401);
        expect(JSON.parse(response.body), `${method} ${path}`).toMatchObject({ type: "urn:chlorofil:problem:unauthenticated" });
      }
      const unknown = await server.inject({ method: "GET", url: "/api/chlorofil/me/nothing-here", headers: { host: HOST } });
      expect(unknown.statusCode).toBe(404);
    } finally {
      await server.stop();
    }
  }, 30_000);
});
