// AP-01 config (specs/16 "## AP-01", LLD tests): missing or malformed keys rejected with all
// names listed; secrets redacted in the error; production checks. Doc 20 §4 and §6 give the
// driver names and what is a secret. Every value below is a made-up fixture.
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { ConfigError, Secret, loadConfig } from "./index.js";
import type { Config } from "./index.js";
import { ENV_KEYS } from "./schema.js";

const APP_PASSWORD = "app-pw-1f9c77";
const READONLY_PASSWORD = "ro-pw-7d2e41";
const PEPPER = "pepper-fixture-0a1b2c3d4e5f";
/** Web Push keys of the right form (the config checks the form, not the curve). */
const WEB_PUSH = {
  WEB_PUSH_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url"),
  WEB_PUSH_PRIVATE_KEY: Buffer.alloc(32, 9).toString("base64url"),
  WEB_PUSH_SUBJECT: "mailto:push@example.com",
};

function devEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "development",
    TENANT_ID: "0193a1b2-c3d4-7e5f-8a6b-0123456789ab",
    HTTP_HOST: "0.0.0.0",
    HTTP_PORT: "3000",
    PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc`,
    DATABASE_READONLY_URL: `postgresql://calc_readonly:${READONLY_PASSWORD}@db:5432/calc`,
    DATABASE_POOL_MAX: "10",
    CRYPTO_PEPPER: PEPPER,
    KEY_DRIVER: "file",
    KEY_REF: "/run/keys/kek.json",
    KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs",
    STORAGE_FS_ROOT: "/var/lib/calc/objects",
    OTP_DRIVER: "console",
    EMAIL_DRIVER: "console",
    ...overrides,
  };
}

function prodEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return devEnv({
    NODE_ENV: "production",
    PUBLIC_ORIGIN: "https://calc.example.in",
    KEY_DRIVER: "kms",
    KEY_REF: "kms-key-fixture-01",
    // OPS-07: production refuses to start without a virus scanner (doc 20 §4).
    CLAMD_ADDRESS: "clamd:3310",
    ...overrides,
  });
}

function configError(env: NodeJS.ProcessEnv): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected loadConfig to throw a ConfigError");
}

/** Every text form an error can reach a log in. */
function renderings(error: ConfigError): string {
  return [error.message, String(error), error.stack ?? "", JSON.stringify(error), JSON.stringify(error.issues), inspect(error, { depth: 10 })].join("\n");
}

function reasonOf(error: ConfigError, key: string): string | undefined {
  return error.issues.find((issue) => issue.key === key)?.reason;
}

describe("loadConfig: a valid environment", () => {
  it("returns the typed config of the LLD", () => {
    const config = loadConfig(devEnv());
    expect(config.env).toBe("development");
    expect(config.http).toEqual({ host: "0.0.0.0", port: 3000, publicOrigin: "http://localhost:3000" });
    expect(config.db).toEqual({
      appUrl: `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc`,
      readonlyUrl: `postgresql://calc_readonly:${READONLY_PASSWORD}@db:5432/calc`,
      poolMax: 10,
    });
    expect(config.crypto.pepper).toBeInstanceOf(Secret);
    expect(config.crypto.pepper.reveal()).toBe(PEPPER);
    expect(config.crypto.kek).toEqual({ driver: "file", keyRef: "/run/keys/kek.json" });
    expect(config.crypto.activeKeyVersion).toBe(1);
    expect(config.storage).toEqual({ driver: "fs", root: "/var/lib/calc/objects" });
    expect(config.notify).toEqual({ otp: { driver: "console" }, email: { driver: "console" } });
    expect(config.llm).toEqual({ driver: "off" });
    expect(config.oauth).toEqual({});
  });

  it("accepts each environment name and no other", () => {
    expect(loadConfig(devEnv({ NODE_ENV: "staging" })).env).toBe("staging");
    expect(loadConfig(prodEnv()).env).toBe("production");
    expect(configError(devEnv({ NODE_ENV: "test" })).keys).toEqual(["NODE_ENV"]);
    expect(configError(devEnv({ NODE_ENV: "Production" })).keys).toEqual(["NODE_ENV"]);
  });

  it("numbers are numbers, not strings", () => {
    const config = loadConfig(devEnv({ HTTP_PORT: "8443", DATABASE_POOL_MAX: "25", KEY_ACTIVE_VERSION: "3" }));
    expect(config.http.port).toBe(8443);
    expect(config.db.poolMax).toBe(25);
    expect(config.crypto.activeKeyVersion).toBe(3);
  });

  it("reads the trusted proxies and refuses a range that is no edge", () => {
    expect(loadConfig(devEnv({ TRUSTED_PROXIES: "10.0.0.5,10.1.0.0/16,fd00::/64" })).http.trustedProxies).toEqual(["10.0.0.5", "10.1.0.0/16", "fd00::/64"]);
    for (const value of ["0.0.0.0/0", "::/0", "10.0.0.0/33", "edge", "10.0.0.1,", "true"]) {
      expect(configError(devEnv({ TRUSTED_PROXIES: value })).keys).toEqual(["TRUSTED_PROXIES"]);
    }
  });

  it("reads the S3 storage driver", () => {
    const config = loadConfig(
      devEnv({
        STORAGE_DRIVER: "s3",
        STORAGE_FS_ROOT: undefined,
        S3_ENDPOINT: "http://minio:9000",
        S3_REGION: "ap-south-1",
        S3_BUCKET: "calc-fixture",
        S3_KEY: "fixture-access-key",
        S3_SECRET: "fixture-s3-secret-9911",
      }),
    );
    expect(config.storage.driver).toBe("s3");
    if (config.storage.driver !== "s3") throw new Error("unreachable");
    expect(config.storage.endpoint).toBe("http://minio:9000");
    expect(config.storage.region).toBe("ap-south-1");
    expect(config.storage.bucket).toBe("calc-fixture");
    expect(config.storage.accessKeyId).toBe("fixture-access-key");
    expect(config.storage.secretAccessKey.reveal()).toBe("fixture-s3-secret-9911");
  });

  it("the S3 endpoint is optional", () => {
    const config = loadConfig(
      devEnv({ STORAGE_DRIVER: "s3", S3_REGION: "ap-south-1", S3_BUCKET: "calc-fixture", S3_KEY: "fixture-access-key", S3_SECRET: "fixture-s3-secret-9911" }),
    );
    if (config.storage.driver !== "s3") throw new Error("unreachable");
    expect(config.storage.endpoint).toBeUndefined();
  });

  it("reads the notify provider credentials and ids", () => {
    const config = loadConfig(
      devEnv({
        OTP_DRIVER: "msg91",
        MSG91_AUTH_KEY: "fixture-msg91-key-5521",
        MSG91_DLT_ENTITY_ID: "1101000000000000001",
        MSG91_WABA_ID: "100000000000001",
        EMAIL_DRIVER: "smtp",
        SMTP_URL: "smtps://mailer:fixture-smtp-pw-88@mail.example.in:465",
      }),
    );
    if (config.notify.otp.driver !== "msg91" || config.notify.email.driver !== "smtp") throw new Error("unreachable");
    expect(config.notify.otp.authKey.reveal()).toBe("fixture-msg91-key-5521");
    expect(config.notify.otp.dltEntityId).toBe("1101000000000000001");
    expect(config.notify.otp.wabaId).toBe("100000000000001");
    expect(config.notify.email.url.reveal()).toBe("smtps://mailer:fixture-smtp-pw-88@mail.example.in:465");
  });

  it("reads the SES email driver", () => {
    const config = loadConfig(devEnv({ EMAIL_DRIVER: "ses", SES_REGION: "ap-south-1" }));
    expect(config.notify.email).toEqual({ driver: "ses", region: "ap-south-1" });
  });

  it("reads the Claude driver: the key is a secret and the model ids come from the environment", () => {
    const config = loadConfig(
      devEnv({ LLM_DRIVER: "claude", ANTHROPIC_API_KEY: "fixture-llm-key-3141", LLM_MODEL_FAST: "fixture-fast-model", LLM_MODEL_CAPABLE: "fixture-capable-model" }),
    );
    if (config.llm.driver !== "claude") throw new Error("unreachable");
    expect(config.llm.apiKey.reveal()).toBe("fixture-llm-key-3141");
    expect(config.llm.models).toEqual({ fast: "fixture-fast-model", capable: "fixture-capable-model" });
  });

  it("reads OAuth clients by provider name", () => {
    const config = loadConfig(
      devEnv({
        OAUTH_GOOGLE_CLIENT_ID: "fixture-google-client",
        OAUTH_GOOGLE_CLIENT_SECRET: "fixture-google-secret-2718",
        OAUTH_MICROSOFT_CLIENT_ID: "fixture-microsoft-client",
        OAUTH_MICROSOFT_CLIENT_SECRET: "fixture-microsoft-secret-1618",
      }),
    );
    expect(Object.keys(config.oauth).sort()).toEqual(["google", "microsoft"]);
    expect(config.oauth.google?.clientId).toBe("fixture-google-client");
    expect(config.oauth.google?.clientSecret.reveal()).toBe("fixture-google-secret-2718");
    expect(config.oauth.microsoft?.clientId).toBe("fixture-microsoft-client");
    expect(config.oauth.microsoft?.clientSecret.reveal()).toBe("fixture-microsoft-secret-1618");
  });

  it("reads the Web Push key pair, the private key a secret, and leaves it out when unset (OQ-82)", () => {
    expect(loadConfig(devEnv()).webPush).toBeUndefined();
    const config = loadConfig(devEnv(WEB_PUSH));
    expect(config.webPush?.publicKey).toBe(WEB_PUSH.WEB_PUSH_PUBLIC_KEY);
    expect(config.webPush?.privateKey.reveal()).toBe(WEB_PUSH.WEB_PUSH_PRIVATE_KEY);
    expect(config.webPush?.subject).toBe("mailto:push@example.com");
    expect(JSON.stringify(config)).not.toContain(WEB_PUSH.WEB_PUSH_PRIVATE_KEY);
  });

  it("ignores the keys of a driver that is not selected", () => {
    const config = loadConfig(devEnv({ S3_ENDPOINT: "not a url", SMTP_URL: "not a url", LLM_MODEL_FAST: "fixture-fast-model" }));
    expect(config.storage.driver).toBe("fs");
    expect(config.llm).toEqual({ driver: "off" });
  });

  it("does not change the environment it is given", () => {
    const env = devEnv();
    const before = { ...env };
    loadConfig(env);
    expect(env).toEqual(before);
  });
});

describe("loadConfig: missing or malformed keys", () => {
  it("lists every missing key of an empty environment at once", () => {
    const error = configError({});
    expect([...error.keys].sort()).toEqual(
      [
        "CRYPTO_PEPPER",
        "DATABASE_POOL_MAX",
        "DATABASE_READONLY_URL",
        "DATABASE_URL",
        "EMAIL_DRIVER",
        "HTTP_HOST",
        "HTTP_PORT",
        "KEY_ACTIVE_VERSION",
        "KEY_DRIVER",
        "KEY_REF",
        "NODE_ENV",
        "OTP_DRIVER",
        "PUBLIC_ORIGIN",
        "STORAGE_DRIVER",
      ].sort(),
    );
    for (const issue of error.issues) expect(issue.reason).toBe("missing");
    for (const key of error.keys) expect(error.message).toContain(key);
  });

  it("treats an empty value as missing", () => {
    const error = configError(devEnv({ HTTP_HOST: "", CRYPTO_PEPPER: "" }));
    expect([...error.keys].sort()).toEqual(["CRYPTO_PEPPER", "HTTP_HOST"]);
    expect(reasonOf(error, "HTTP_HOST")).toBe("missing");
    expect(reasonOf(error, "CRYPTO_PEPPER")).toBe("missing");
  });

  it("lists every malformed key at once, together with the missing ones", () => {
    const error = configError(
      devEnv({
        NODE_ENV: "prod",
        HTTP_PORT: "70000",
        PUBLIC_ORIGIN: "localhost:3000",
        DATABASE_URL: "mysql://calc_app@db/calc",
        DATABASE_READONLY_URL: undefined,
        DATABASE_POOL_MAX: "ten",
        KEY_DRIVER: "vault",
        KEY_ACTIVE_VERSION: "0",
        STORAGE_DRIVER: "ftp",
        OTP_DRIVER: "pigeon",
        EMAIL_DRIVER: "fax",
        LLM_DRIVER: "on",
        APP_DEBUG: "yes",
      }),
    );
    expect([...error.keys].sort()).toEqual(
      [
        "APP_DEBUG",
        "DATABASE_POOL_MAX",
        "DATABASE_READONLY_URL",
        "DATABASE_URL",
        "EMAIL_DRIVER",
        "HTTP_PORT",
        "KEY_ACTIVE_VERSION",
        "KEY_DRIVER",
        "LLM_DRIVER",
        "NODE_ENV",
        "OTP_DRIVER",
        "PUBLIC_ORIGIN",
        "STORAGE_DRIVER",
      ].sort(),
    );
    expect(reasonOf(error, "DATABASE_READONLY_URL")).toBe("missing");
    expect(reasonOf(error, "HTTP_PORT")).toBe("malformed");
    expect(reasonOf(error, "DATABASE_URL")).toBe("malformed");
    for (const key of error.keys) expect(error.message).toContain(key);
  });

  it.each([
    ["HTTP_PORT", "0"],
    ["HTTP_PORT", "65536"],
    ["HTTP_PORT", "3000.5"],
    ["HTTP_PORT", "-1"],
    ["HTTP_PORT", "3e3"],
    ["HTTP_PORT", " 3000"],
    ["DATABASE_POOL_MAX", "0"],
    ["DATABASE_POOL_MAX", "1.5"],
    ["KEY_ACTIVE_VERSION", "v1"],
    ["PUBLIC_ORIGIN", "https://calc.example.in/"],
    ["PUBLIC_ORIGIN", "https://calc.example.in/app"],
    ["PUBLIC_ORIGIN", "ftp://calc.example.in"],
    ["PUBLIC_ORIGIN", "calc.example.in"],
    ["DATABASE_URL", "db:5432/calc"],
    ["DATABASE_READONLY_URL", "https://db/calc"],
  ])("rejects %s=%j as malformed", (key, value) => {
    const error = configError(devEnv({ [key]: value }));
    expect(error.keys).toEqual([key]);
    expect(reasonOf(error, key)).toBe("malformed");
  });

  it("requires the keys of the selected storage driver", () => {
    expect(configError(devEnv({ STORAGE_FS_ROOT: undefined })).keys).toEqual(["STORAGE_FS_ROOT"]);
    const s3 = configError(devEnv({ STORAGE_DRIVER: "s3", S3_ENDPOINT: "minio:9000" }));
    expect([...s3.keys].sort()).toEqual(["S3_BUCKET", "S3_ENDPOINT", "S3_KEY", "S3_REGION", "S3_SECRET"]);
    expect(reasonOf(s3, "S3_ENDPOINT")).toBe("malformed");
    expect(reasonOf(s3, "S3_SECRET")).toBe("missing");
  });

  it("requires the keys of the selected notify drivers", () => {
    const error = configError(devEnv({ OTP_DRIVER: "msg91", EMAIL_DRIVER: "smtp" }));
    expect([...error.keys].sort()).toEqual(["MSG91_AUTH_KEY", "MSG91_DLT_ENTITY_ID", "MSG91_WABA_ID", "SMTP_URL"]);
    expect(configError(devEnv({ EMAIL_DRIVER: "ses" })).keys).toEqual(["SES_REGION"]);
    expect(configError(devEnv({ EMAIL_DRIVER: "smtp", SMTP_URL: "https://mail.example.in" })).keys).toEqual(["SMTP_URL"]);
  });

  it("requires the key and both model ids of the Claude driver", () => {
    const error = configError(devEnv({ LLM_DRIVER: "claude" }));
    expect([...error.keys].sort()).toEqual(["ANTHROPIC_API_KEY", "LLM_MODEL_CAPABLE", "LLM_MODEL_FAST"]);
  });

  it("rejects half an OAuth client", () => {
    const noSecret = configError(devEnv({ OAUTH_GOOGLE_CLIENT_ID: "fixture-google-client" }));
    expect(noSecret.keys).toEqual(["OAUTH_GOOGLE_CLIENT_SECRET"]);
    expect(reasonOf(noSecret, "OAUTH_GOOGLE_CLIENT_SECRET")).toBe("missing");
    const noId = configError(devEnv({ OAUTH_MICROSOFT_CLIENT_SECRET: "fixture-microsoft-secret-1618" }));
    expect(noId.keys).toEqual(["OAUTH_MICROSOFT_CLIENT_ID"]);
  });

  it("rejects part of the Web Push keys and a malformed one", () => {
    const half = configError(devEnv({ WEB_PUSH_PUBLIC_KEY: WEB_PUSH.WEB_PUSH_PUBLIC_KEY }));
    expect(half.keys).toEqual(["WEB_PUSH_PRIVATE_KEY", "WEB_PUSH_SUBJECT"]);
    expect(reasonOf(half, "WEB_PUSH_PRIVATE_KEY")).toBe("missing");
    const shortKey = configError(devEnv({ ...WEB_PUSH, WEB_PUSH_PUBLIC_KEY: Buffer.alloc(33, 2).toString("base64url") }));
    expect(shortKey.keys).toEqual(["WEB_PUSH_PUBLIC_KEY"]);
    const badSubject = configError(devEnv({ ...WEB_PUSH, WEB_PUSH_SUBJECT: "push@example.com" }));
    expect(badSubject.keys).toEqual(["WEB_PUSH_SUBJECT"]);
    expect(badSubject.message).not.toContain(WEB_PUSH.WEB_PUSH_PRIVATE_KEY);
  });

  it("is a ConfigError, an Error, with one issue per key", () => {
    const error = configError(devEnv({ HTTP_PORT: "x", HTTP_HOST: undefined }));
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ConfigError");
    expect(error.issues).toHaveLength(2);
    expect(error.keys).toHaveLength(2);
  });
});

describe("loadConfig: secrets are never shown", () => {
  it("a Secret prints as redacted in every form and gives its value only on reveal()", () => {
    const secret = new Secret("fixture-secret-value-4242");
    expect(secret.reveal()).toBe("fixture-secret-value-4242");
    for (const text of [String(secret), `${secret}`, JSON.stringify(secret), JSON.stringify({ secret }), inspect(secret), inspect({ nested: { secret } }, { depth: 10 })]) {
      expect(text).not.toContain("fixture-secret-value-4242");
      expect(text).toContain("[redacted]");
    }
    expect(Object.keys(secret)).toEqual([]);
  });

  it("the loaded config does not print the pepper or a provider secret", () => {
    const config = loadConfig(
      devEnv({
        STORAGE_DRIVER: "s3",
        S3_REGION: "ap-south-1",
        S3_BUCKET: "calc-fixture",
        S3_KEY: "fixture-access-key",
        S3_SECRET: "fixture-s3-secret-9911",
        OTP_DRIVER: "msg91",
        MSG91_AUTH_KEY: "fixture-msg91-key-5521",
        MSG91_DLT_ENTITY_ID: "1101000000000000001",
        MSG91_WABA_ID: "100000000000001",
        EMAIL_DRIVER: "smtp",
        SMTP_URL: "smtps://mailer:fixture-smtp-pw-88@mail.example.in:465",
        LLM_DRIVER: "claude",
        ANTHROPIC_API_KEY: "fixture-llm-key-3141",
        LLM_MODEL_FAST: "fixture-fast-model",
        LLM_MODEL_CAPABLE: "fixture-capable-model",
        OAUTH_GOOGLE_CLIENT_ID: "fixture-google-client",
        OAUTH_GOOGLE_CLIENT_SECRET: "fixture-google-secret-2718",
      }),
    );
    const printed = `${JSON.stringify(config)}\n${inspect(config, { depth: 10 })}`;
    for (const value of [
      PEPPER,
      APP_PASSWORD,
      READONLY_PASSWORD,
      "fixture-s3-secret-9911",
      "fixture-msg91-key-5521",
      "fixture-smtp-pw-88",
      "fixture-llm-key-3141",
      "fixture-google-secret-2718",
    ]) {
      expect(printed).not.toContain(value);
    }
  });

  it("the database URLs print as redacted, and are still readable by the unit that connects", () => {
    const config = loadConfig(
      devEnv({ DATABASE_URL: `postgresql://db:5432/calc?user=calc_app&password=${APP_PASSWORD}` }),
    );
    const forms = [
      JSON.stringify(config),
      JSON.stringify(config.db),
      JSON.stringify({ wrapped: [config.db] }),
      inspect(config, { depth: 10 }),
      inspect(config.db),
      inspect({ wrapped: [config.db] }, { depth: 10 }),
    ];
    for (const text of forms) {
      expect(text).not.toContain(APP_PASSWORD);
      expect(text).not.toContain(READONLY_PASSWORD);
      expect(text).toContain("[redacted]");
    }
    expect(JSON.parse(JSON.stringify(config.db))).toEqual({ appUrl: "[redacted]", readonlyUrl: "[redacted]", poolMax: 10 });
    expect(config.db.appUrl).toBe(`postgresql://db:5432/calc?user=calc_app&password=${APP_PASSWORD}`);
    expect(config.db.readonlyUrl).toBe(`postgresql://calc_readonly:${READONLY_PASSWORD}@db:5432/calc`);
    expect(Object.keys(config.db)).toEqual(["appUrl", "readonlyUrl", "poolMax"]);
  });

  it("a malformed secret-bearing value is named but never quoted in the error", () => {
    const error = configError(
      devEnv({
        DATABASE_URL: "calc_app:leaked-db-pw-0001@db/calc",
        DATABASE_READONLY_URL: "pg//calc_readonly:leaked-db-pw-0002@db/calc",
        EMAIL_DRIVER: "smtp",
        SMTP_URL: "mailer:leaked-smtp-pw-0003@mail.example.in",
        HTTP_PORT: "leaked-value-0004",
      }),
    );
    expect([...error.keys].sort()).toEqual(["DATABASE_READONLY_URL", "DATABASE_URL", "HTTP_PORT", "SMTP_URL"]);
    const text = renderings(error);
    for (const value of ["leaked-db-pw-0001", "leaked-db-pw-0002", "leaked-smtp-pw-0003", "leaked-value-0004"]) {
      expect(text).not.toContain(value);
    }
  });

  it("an error about other keys does not carry the valid secrets either", () => {
    const error = configError(
      devEnv({ HTTP_HOST: undefined, OAUTH_GOOGLE_CLIENT_SECRET: "fixture-google-secret-2718", ANTHROPIC_API_KEY: "fixture-llm-key-3141" }),
    );
    const text = renderings(error);
    for (const value of [PEPPER, APP_PASSWORD, READONLY_PASSWORD, "fixture-google-secret-2718", "fixture-llm-key-3141"]) {
      expect(text).not.toContain(value);
    }
  });

  it("a failed production check does not quote the database password", () => {
    const error = configError(prodEnv({ DATABASE_URL: "postgresql://calc_migrator:leaked-db-pw-0005@db:5432/calc" }));
    expect(error.keys).toEqual(["DATABASE_URL"]);
    expect(renderings(error)).not.toContain("leaked-db-pw-0005");
  });
});

describe("loadConfig: boot checks in production", () => {
  it("accepts a production environment that passes every check", () => {
    const config = loadConfig(prodEnv());
    expect(config.env).toBe("production");
    expect(config.http.publicOrigin).toBe("https://calc.example.in");
  });

  it("requires an HTTPS publicOrigin", () => {
    const error = configError(prodEnv({ PUBLIC_ORIGIN: "http://calc.example.in" }));
    expect(error.keys).toEqual(["PUBLIC_ORIGIN"]);
    expect(loadConfig(devEnv({ NODE_ENV: "staging", PUBLIC_ORIGIN: "http://calc.example.in" })).http.publicOrigin).toBe("http://calc.example.in");
  });

  it("requires debug to be off", () => {
    expect(configError(prodEnv({ APP_DEBUG: "true" })).keys).toEqual(["APP_DEBUG"]);
    expect(loadConfig(prodEnv({ APP_DEBUG: "false" })).env).toBe("production");
    expect(loadConfig(devEnv({ APP_DEBUG: "true" })).env).toBe("development");
  });

  it("requires the pepper and the key-encryption key", () => {
    expect(configError(prodEnv({ CRYPTO_PEPPER: undefined })).keys).toEqual(["CRYPTO_PEPPER"]);
    expect(configError(prodEnv({ KEY_REF: undefined })).keys).toEqual(["KEY_REF"]);
    expect(configError(prodEnv({ KEY_DRIVER: undefined })).keys).toEqual(["KEY_DRIVER"]);
    expect(configError(prodEnv({ KEY_ACTIVE_VERSION: undefined })).keys).toEqual(["KEY_ACTIVE_VERSION"]);
  });

  it("requires the app connection role to be calc_app", () => {
    expect(configError(prodEnv({ DATABASE_URL: `postgresql://calc_migrator:${APP_PASSWORD}@db:5432/calc` })).keys).toEqual(["DATABASE_URL"]);
    expect(configError(prodEnv({ DATABASE_URL: `postgresql://postgres:${APP_PASSWORD}@db:5432/calc` })).keys).toEqual(["DATABASE_URL"]);
    expect(configError(prodEnv({ DATABASE_URL: "postgresql://db:5432/calc" })).keys).toEqual(["DATABASE_URL"]);
    expect(configError(prodEnv({ DATABASE_URL: `postgresql://calc_app_admin:${APP_PASSWORD}@db:5432/calc` })).keys).toEqual(["DATABASE_URL"]);
    // An empty username is no role: the driver would fall back to PGUSER or the OS user.
    expect(configError(prodEnv({ DATABASE_URL: `postgresql://:${APP_PASSWORD}@db:5432/calc` })).keys).toEqual(["DATABASE_URL"]);
    // Outside production the role is not checked (the dev stack connects with its own user).
    expect(loadConfig(devEnv({ DATABASE_URL: `postgresql://calc_migrator:${APP_PASSWORD}@db:5432/calc` })).env).toBe("development");
  });

  it("reads the role the driver logs in as: a `user` query parameter overrides the URL username", () => {
    // node-postgres takes `user` from the query string before the username of the URL.
    for (const url of [
      `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc?user=calc_migrator`,
      `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc?sslmode=require&user=calc_migrator`,
      `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc?user=calc_app&user=calc_migrator`,
      `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc?user=calc%5Fmigrator`,
      `postgresql://db:5432/calc?user=calc_migrator&password=${APP_PASSWORD}`,
    ]) {
      const error = configError(prodEnv({ DATABASE_URL: url }));
      expect(error.keys).toEqual(["DATABASE_URL"]);
      expect(renderings(error)).not.toContain(APP_PASSWORD);
    }
    for (const url of [
      `postgresql://db:5432/calc?user=calc_app&password=${APP_PASSWORD}`,
      `postgresql://calc_migrator:${APP_PASSWORD}@db:5432/calc?user=calc_app`,
      `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc?user=calc_migrator&user=calc_app`,
      // An empty `user` parameter does not override the username.
      `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc?user=`,
      // Another parameter whose name only contains "user" is not the role.
      `postgresql://calc_app:${APP_PASSWORD}@db:5432/calc?application_name=user%3Dcalc_migrator`,
    ]) {
      expect(loadConfig(prodEnv({ DATABASE_URL: url })).db.appUrl).toBe(url);
    }
  });

  it("reports failed checks together with missing and malformed keys", () => {
    const error = configError(
      prodEnv({
        PUBLIC_ORIGIN: "http://calc.example.in",
        APP_DEBUG: "true",
        DATABASE_URL: `postgresql://calc_migrator:${APP_PASSWORD}@db:5432/calc`,
        CRYPTO_PEPPER: undefined,
        HTTP_PORT: "port",
      }),
    );
    expect([...error.keys].sort()).toEqual(["APP_DEBUG", "CRYPTO_PEPPER", "DATABASE_URL", "HTTP_PORT", "PUBLIC_ORIGIN"]);
    expect(reasonOf(error, "CRYPTO_PEPPER")).toBe("missing");
    expect(reasonOf(error, "HTTP_PORT")).toBe("malformed");
    for (const key of ["APP_DEBUG", "DATABASE_URL", "PUBLIC_ORIGIN"]) {
      expect(reasonOf(error, key)).not.toBe("missing");
      expect(reasonOf(error, key)).not.toBe("malformed");
    }
  });
});

describe("loadConfig: the object is frozen", () => {
  function fullConfig(): Config {
    return loadConfig(
      devEnv({
        STORAGE_DRIVER: "s3",
        S3_REGION: "ap-south-1",
        S3_BUCKET: "calc-fixture",
        S3_KEY: "fixture-access-key",
        S3_SECRET: "fixture-s3-secret-9911",
        LLM_DRIVER: "claude",
        ANTHROPIC_API_KEY: "fixture-llm-key-3141",
        LLM_MODEL_FAST: "fixture-fast-model",
        LLM_MODEL_CAPABLE: "fixture-capable-model",
        OAUTH_GOOGLE_CLIENT_ID: "fixture-google-client",
        OAUTH_GOOGLE_CLIENT_SECRET: "fixture-google-secret-2718",
      }),
    );
  }

  function assertDeepFrozen(value: unknown, path: string): void {
    if (typeof value !== "object" || value === null) return;
    expect(Object.isFrozen(value), `${path} is frozen`).toBe(true);
    for (const [key, child] of Object.entries(value)) assertDeepFrozen(child, `${path}.${key}`);
  }

  it("at every level", () => {
    const config = fullConfig();
    assertDeepFrozen(config, "config");
    expect(Object.isFrozen(config.crypto.pepper)).toBe(true);
    expect(Object.isFrozen(config.oauth)).toBe(true);
  });

  it("a write throws", () => {
    const config = fullConfig() as unknown as { env: string; http: { port: number }; oauth: Record<string, unknown> };
    expect(() => {
      config.env = "production";
    }).toThrow(TypeError);
    expect(() => {
      config.http.port = 1;
    }).toThrow(TypeError);
    expect(() => {
      config.oauth.other = {};
    }).toThrow(TypeError);
    expect(config.env).toBe("development");
    expect(config.http.port).toBe(3000);
  });
});

describe(".env.example", () => {
  const OAUTH_KEY = /^OAUTH_[A-Z0-9]+_CLIENT_(ID|SECRET)$/;
  const lines = readFileSync(new URL("../../../.env.example", import.meta.url), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

  it("holds keys only, no values", () => {
    for (const line of lines) expect(line).toMatch(/^[A-Z][A-Z0-9_]*=$/);
  });

  it("names every key the config reads, and no key it does not read", () => {
    const keys = lines.map((line) => line.slice(0, line.indexOf("=")));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((key) => !OAUTH_KEY.test(key)).sort()).toEqual([...ENV_KEYS].sort());
    expect(keys.filter((key) => OAUTH_KEY.test(key)).length).toBeGreaterThan(0);
  });
});

describe("Messages API destinations", () => {
  const settings = { LLM_MODEL_FAST: "fast", LLM_MODEL_CAPABLE: "capable", LLM_PROVIDER_KEY: "fixture" };
  it("keeps local inference on loopback with a separate provider credential", () => {
    const config = loadConfig(devEnv({ ...settings, LLM_DRIVER: "local", LLM_BASE_URL: "http://127.0.0.1:8899" }));
    expect(config.llm.driver).toBe("local");
    expect(() => loadConfig(devEnv({ ...settings, LLM_DRIVER: "local", LLM_BASE_URL: "https://external.example" }))).toThrow();
  });
  it("requires HTTPS for a hosted compatible service", () => {
    expect(() => loadConfig(devEnv({ ...settings, LLM_DRIVER: "compatible", LLM_BASE_URL: "http://external.example" }))).toThrow();
  });
});

describe("dedicated placement", () => {
  it("requires an explicit business outside development", () => {
    expect(configError(prodEnv({ TENANT_ID: undefined })).keys).toContain("TENANT_ID");
    expect(loadConfig(devEnv({ TENANT_ID: undefined })).placement.tenantId).toBeNull();
  });
  it.each([["DATABASE_DRIVER", "sqlite"], ["TENANCY_MODE", "pooled"], ["PLACEMENT_EPOCH", "0"], ["TENANT_ID", "partner"]])(
    "rejects unsupported or invalid %s", (key, value) => {
      expect(configError(devEnv({ [key]: value })).keys).toContain(key);
    },
  );
});
