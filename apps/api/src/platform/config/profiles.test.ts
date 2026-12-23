// OPS-07 profiles (doc 20 §2, §4, §13): each profile example of deploy/profiles loads, and AP-01
// refuses the unsafe driver combinations of doc 20 §4 at boot. Every value below is a made-up fixture.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./index.js";
import { INSTALLATION, PROFILES, profileEnv, readProfile } from "./profiles.fixture.js";
import { ENV_KEYS } from "./schema.js";

/** Keys whose value is a secret or carries one (doc 20 §6): a profile never holds a value for them. */
const SECRET_KEYS = [
  "DATABASE_URL", "DATABASE_READONLY_URL", "CRYPTO_PEPPER", "S3_KEY", "S3_SECRET",
  "MSG91_AUTH_KEY", "SMTP_URL", "ANTHROPIC_API_KEY", "LLM_PROVIDER_KEY",
];

function configError(env: NodeJS.ProcessEnv): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected loadConfig to throw a ConfigError");
}

describe("deploy/profiles: each example is a valid configuration set", () => {
  it.each(PROFILES)("%s holds only keys the config reads, each once", (name) => {
    const keys = readProfile(name).map(([key]) => key);
    for (const key of keys) expect(ENV_KEYS as readonly string[]).toContain(key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(PROFILES)("%s holds no secret value: every secret key is left to the installation", (name) => {
    const profile = new Map(readProfile(name));
    for (const key of SECRET_KEYS) if (profile.has(key)) expect(profile.get(key)).toBe("");
  });

  it.each(PROFILES)("%s leaves empty only installation values", (name) => {
    for (const [key, value] of readProfile(name)) if (value === "") expect(Object.keys(INSTALLATION)).toContain(key);
  });

  // That each profile also builds a server is the AP-00 test src/server.profiles.test.ts.
  it.each(PROFILES)("%s loads in production with the image environment", (name) => {
    const config = loadConfig(profileEnv(name));
    expect(config.env).toBe("production");
    expect(config.http.publicOrigin).toBe("https://calc.example.in");
  });
});

describe("deploy/profiles: the driver choices of doc 20 §2 and §4", () => {
  it("S: key file, filesystem storage, clamd on the host", () => {
    const config = loadConfig(profileEnv("s"));
    expect(config.crypto.kek.driver).toBe("file");
    expect(config.storage.driver).toBe("fs");
    expect(config.clamd).toBeDefined();
  });

  it("M: KMS, S3-compatible bucket, clamd service", () => {
    const config = loadConfig(profileEnv("m"));
    expect(config.crypto.kek.driver).toBe("kms");
    expect(config.storage.driver).toBe("s3");
    expect(config.clamd).toBeDefined();
  });

  it("L: KMS with a public-key wrap, S3-compatible bucket, clamd pool", () => {
    const config = loadConfig(profileEnv("l"));
    expect(config.crypto.kek.driver).toBe("kms-public-key");
    expect(config.storage.driver).toBe("s3");
    expect(config.clamd).toBeDefined();
  });

  it.each(PROFILES)("%s: the assistant is off and no development driver is chosen", (name) => {
    const config = loadConfig(profileEnv(name));
    expect(config.llm.driver).toBe("off");
    expect(config.notify.otp.driver).not.toBe("console");
    expect(config.notify.email.driver).not.toBe("console");
    expect(config.devSignIn).toBeUndefined();
  });
});

describe("AP-01 driver combinations: virus scanning", () => {
  it("refuses production without a scanner (scan driver none)", () => {
    const error = configError(profileEnv("m", { CLAMD_ADDRESS: undefined }));
    expect(error.keys).toEqual(["CLAMD_ADDRESS"]);
    expect(error.issues[0]?.reason).toMatch(/production/);
  });

  it("treats an empty address as no scanner", () => {
    expect(configError(profileEnv("m", { CLAMD_ADDRESS: "" })).keys).toEqual(["CLAMD_ADDRESS"]);
  });

  it.each(["development", "staging"])("allows no scanner when NODE_ENV is %s", (nodeEnv) => {
    expect(loadConfig(profileEnv("m", { NODE_ENV: nodeEnv, CLAMD_ADDRESS: undefined })).clamd).toBeUndefined();
  });
});

const dir = mkdtempSync(join(tmpdir(), "ops07-kek-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A key file with the given mode bits. Its content is never read by the config. */
function keyFile(name: string, mode: number): string {
  const path = join(dir, name);
  writeFileSync(path, "{}\n");
  chmodSync(path, mode);
  return path;
}

describe("AP-01 driver combinations: the key file", () => {
  it("refuses KEY_DRIVER=file in production when others can read the key file", () => {
    const error = configError(profileEnv("s", { KEY_REF: keyFile("open.json", 0o644) }));
    expect(error.keys).toEqual(["KEY_REF"]);
    expect(error.issues[0]?.reason).toMatch(/production/);
  });

  it.each([0o400, 0o600, 0o640])("accepts a key file of mode %o in production", (mode) => {
    const path = keyFile(`closed-${mode.toString(8)}.json`, mode);
    expect(loadConfig(profileEnv("s", { KEY_REF: path })).crypto.kek.keyRef).toBe(path);
  });

  it("leaves a key file that is not there to the crypto unit, which refuses the operations needing it", () => {
    expect(loadConfig(profileEnv("s", { KEY_REF: join(dir, "absent.json") })).crypto.kek.driver).toBe("file");
  });

  it("allows a world-readable key file outside production", () => {
    const path = keyFile("dev.json", 0o644);
    expect(loadConfig(profileEnv("s", { NODE_ENV: "development", KEY_REF: path })).crypto.kek.keyRef).toBe(path);
  });

  it("does not look at the file of a KMS key reference", () => {
    const path = keyFile("kms-named.json", 0o644);
    expect(loadConfig(profileEnv("m", { KEY_REF: path })).crypto.kek.driver).toBe("kms");
  });
});

describe("AP-01 driver combinations: reported with every other issue", () => {
  it("lists the refused combinations together with the missing keys and the failed production checks", () => {
    const error = configError(profileEnv("s", {
      CLAMD_ADDRESS: undefined,
      KEY_REF: keyFile("all.json", 0o644),
      DATABASE_URL: undefined,
      PUBLIC_ORIGIN: "http://calc.example.in",
    }));
    expect([...error.keys].sort()).toEqual(["CLAMD_ADDRESS", "DATABASE_URL", "KEY_REF", "PUBLIC_ORIGIN"]);
    const printed = [error.message, String(error), JSON.stringify(error.issues)].join("\n");
    expect(printed).not.toContain(INSTALLATION.CRYPTO_PEPPER);
    expect(printed).not.toContain("ro-pw-fixture");
  });
});
