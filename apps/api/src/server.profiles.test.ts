// OPS-07 (doc 20 §13): each profile example of deploy/profiles boots. Loading the config is not
// enough: the drivers a profile chooses are built by AP-00, and a driver that cannot be built
// fails start-up there. So each profile goes through loadConfig and buildServer, in both roles,
// as `node dist/main.mjs --role web|worker` does. Construction does no I/O (AP-00), so no database,
// bucket, KMS or clamd is reached; start() is not called. Every value is a made-up fixture.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "./platform/config/index.js";
import { PROFILES, profileEnv } from "./platform/config/profiles.fixture.js";
import type { Profile } from "./platform/config/profiles.fixture.js";
import type { KmsClient } from "./platform/crypto/index.js";
import { buildServer } from "./server.js";
import type { ProcessRole } from "./server.js";

const dir = mkdtempSync(join(tmpdir(), "ops07-boot-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The image's WEB_ROOT (/app/web) holds the built PWA; here a folder with an index.html stands in.
writeFileSync(join(dir, "index.html"), "<!doctype html><title>calc</title>\n");

/** A KMS that records calls and answers none: booting must not need the KMS. */
function fixtureKms(): KmsClient & { calls: string[] } {
  const calls: string[] = [];
  const refuse = (what: string) => () => {
    calls.push(what);
    return Promise.reject(new Error(`fixture KMS: ${what} is not expected at boot`));
  };
  return { calls, wrap: refuse("wrap"), unwrap: refuse("unwrap"), getPublicKey: refuse("getPublicKey") };
}

/** Profile M and L choose a KMS key driver (doc 20 §2, §4); S keeps a key file. */
const KMS_PROFILES: readonly Profile[] = ["m", "l"];
const ROLES: readonly ProcessRole[] = ["web", "worker"];

function config(name: Profile) {
  return loadConfig(profileEnv(name, { WEB_ROOT: dir }));
}

describe("deploy/profiles: each example builds the server of each role", () => {
  for (const name of PROFILES) {
    it.each(ROLES)(`${name} builds the %s role`, async (role) => {
      const kms = fixtureKms();
      const server = await buildServer(config(name), role, KMS_PROFILES.includes(name) ? { kms } : {});
      try {
        expect(server.platform.crypto).toBeDefined();
        expect(kms.calls).toEqual([]);
      } finally {
        await server.stop();
      }
    }, 30_000);
  }
});

describe("deploy/profiles: M and L need the KMS client of the installation", () => {
  // (confirm) The specs name no KMS product, so no client ships and main.ts passes none: until one
  // is wired in AP-00, M and L refuse to start, named, rather than run without their key driver.
  it.each(KMS_PROFILES)("%s refuses to start without a KMS client", async (name) => {
    await expect(buildServer(config(name), "web")).rejects.toThrow(/key driver kms(-public-key)? needs a KMS client/);
  }, 30_000);
});
