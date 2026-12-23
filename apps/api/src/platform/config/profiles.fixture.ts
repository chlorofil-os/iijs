// OPS-07 test fixture: a profile example of deploy/profiles as an installation runs it (doc 20 §2,
// §6). Used by the AP-01 profile tests and the AP-00 boot test; not part of the bundle (the build
// bundles from src/main.ts). Every value below is a made-up fixture.
import { readFileSync } from "node:fs";

const ROOT = new URL("../../../../../", import.meta.url);

export const PROFILES = ["s", "m", "l"] as const;
export type Profile = (typeof PROFILES)[number];

/** The values an installation puts into the empty keys of a profile (doc 20 §6). */
export const INSTALLATION: Readonly<Record<string, string>> = {
  PUBLIC_ORIGIN: "https://calc.example.in",
  TRUSTED_PROXIES: "10.20.0.10",
  TENANT_ID: "0193a1b2-c3d4-7e5f-8a6b-0123456789ab",
  DATABASE_URL: "postgresql://calc_app:app-pw-fixture@pooler:6432/calc",
  DATABASE_READONLY_URL: "postgresql://calc_readonly:ro-pw-fixture@replica:6432/calc",
  CRYPTO_PEPPER: "pepper-fixture-0a1b2c3d4e5f",
  KEY_REF: "kms-key-fixture-01",
  S3_ENDPOINT: "https://objects.example.in",
  S3_REGION: "ap-south-1",
  S3_BUCKET: "calc-objects-fixture",
  S3_KEY: "s3-key-fixture",
  S3_SECRET: "s3-secret-fixture",
  MSG91_AUTH_KEY: "msg91-key-fixture",
  MSG91_DLT_ENTITY_ID: "1101000000000000000",
  MSG91_WABA_ID: "100000000000000",
  SMTP_URL: "smtps://mailer:mail-pw-fixture@smtp.example.in:465",
};

/** The key and value lines of a profile example, comments and blank lines left out. */
export function readProfile(name: Profile): [string, string][] {
  return readFileSync(new URL(`deploy/profiles/${name}.env.example`, ROOT), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line): [string, string] => {
      const at = line.indexOf("=");
      return at < 0 ? [line, ""] : [line.slice(0, at), line.slice(at + 1)];
    });
}

/** The environment the image sets (the first ENV line of the Dockerfile, stage `api`). */
export function imageEnv(): Record<string, string> {
  const line = readFileSync(new URL("Dockerfile", ROOT), "utf8").split("\n").find((l) => l.startsWith("ENV NODE_ENV="));
  if (line === undefined) throw new Error("the Dockerfile sets no NODE_ENV");
  return Object.fromEntries(line.slice("ENV ".length).trim().split(/\s+/).map((pair) => pair.split("=") as [string, string]));
}

/** A profile as an installation runs it: image environment, profile choices, installation values. */
export function profileEnv(name: Profile, overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...imageEnv() };
  for (const [key, value] of readProfile(name)) env[key] = value === "" ? INSTALLATION[key] : value;
  return { ...env, ...overrides };
}
