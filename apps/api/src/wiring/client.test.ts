/** The built PWA served by the web role: caching, the page policy, and nothing beyond the known files. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountClient } from "./client.js";

const server = Fastify();
let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "client-"));
  await mkdir(join(folder, "web/assets"), { recursive: true });
  await writeFile(join(folder, "secret.txt"), "secret");
  await writeFile(join(folder, "web/index.html"), "<!doctype html><title>app</title>");
  await writeFile(join(folder, "web/sw.js"), "self");
  await writeFile(join(folder, "web/assets/app-1a2b.js"), "app");
  await mountClient(server, join(folder, "web"));
});
afterAll(async () => {
  await server.close();
  await rm(folder, { recursive: true, force: true });
});

const get = (url: string, headers = {}) => server.inject({ method: "GET", url, headers });

describe("the client", () => {
  it("answers the pages with the app under its own policy, revalidated each time", async () => {
    for (const page of ["/", "/sign-in", "/auth/magic", "/invite", "/quotes/shared", "/quotes/verify?t=x"]) {
      const answer = await get(page);
      expect([page, answer.statusCode, answer.headers["cache-control"]]).toEqual([page, 200, "no-cache"]);
      expect(answer.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(answer.body).toContain("<title>app</title>");
    }
    const tag = (await get("/")).headers.etag;
    expect((await get("/", { "if-none-match": tag })).statusCode).toBe(304);
  });

  it("caches hashed assets for good and the service worker never", async () => {
    expect((await get("/assets/app-1a2b.js")).headers).toMatchObject({ "cache-control": "public, max-age=31536000, immutable", "content-type": "text/javascript; charset=utf-8" });
    expect((await get("/sw.js")).headers["cache-control"]).toBe("no-cache");
  });

  it("serves nothing else", async () => {
    for (const path of ["/secret.txt", "/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt", "/nothing", "/assets/old.js"]) {
      expect([path, (await get(path)).statusCode]).toEqual([path, 404]);
    }
  });

  it("refuses a folder without a build", async () => {
    await expect(mountClient(Fastify(), join(folder, "web/assets"))).rejects.toThrow("index.html");
  });
});
