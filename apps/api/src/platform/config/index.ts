// AP-01 config: one typed, validated, immutable config object (specs/16 "## AP-01").
// This is the only place that reads the process environment; every other unit receives Config.
// Business settings (branding, toggles, legal details) are platform.settings (AP-11), not here.
import { driverIssues } from "./drivers.js";
import { ConfigError, parseEnv } from "./schema.js";
import type { Config, ConfigIssue, ParsedEnv } from "./schema.js";

export { ConfigError, Secret } from "./schema.js";
export type { Config, ConfigIssue, KekConfig, LlmConfig, NotifyConfig, OAuthClientConfig, PdfConfig, StorageConfig, WebPushConfig } from "./schema.js";

/** The role the server connects as (doc 05 §11.2); calc_migrator is never used by the server. */
const APP_ROLE = "calc_app";

/**
 * The role a pool built from this URL logs in as. node-postgres (pg-connection-string) copies the
 * query parameters into the connection settings first and takes the URL username only when no
 * `user` parameter is set; of a repeated parameter the last one counts. With neither, the driver
 * falls back to PGUSER or the OS user, which cannot be checked here: undefined.
 * (confirm: follows the driver's rule as read from its source; to be re-checked when the `pg`
 * version changes. AP-02 must hand this URL to the driver unchanged.)
 */
function connectionRole(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const fromQuery = parsed.searchParams.getAll("user").at(-1);
    const role = fromQuery !== undefined && fromQuery !== "" ? fromQuery : decodeURIComponent(parsed.username);
    return role === "" ? undefined : role;
  } catch {
    return undefined;
  }
}

/**
 * Boot checks in production (LLD behaviour 2). "Pepper and key-encryption key present" needs no
 * check here: CRYPTO_PEPPER, KEY_DRIVER, KEY_REF and KEY_ACTIVE_VERSION are required in every
 * environment. A value that was already rejected as missing or malformed is not reported twice.
 */
function productionIssues(parsed: ParsedEnv): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (parsed.publicOrigin !== undefined && !parsed.publicOrigin.startsWith("https://")) {
    issues.push({ key: "PUBLIC_ORIGIN", reason: "must be https in production" });
  }
  if (parsed.debug === true) {
    issues.push({ key: "APP_DEBUG", reason: "must be off in production" });
  }
  if (parsed.appUrl !== undefined && connectionRole(parsed.appUrl) !== APP_ROLE) {
    issues.push({ key: "DATABASE_URL", reason: `must connect as ${APP_ROLE} in production` });
  }
  if (parsed.listenUrl !== undefined && connectionRole(parsed.listenUrl) !== APP_ROLE) {
    issues.push({ key: "DATABASE_LISTEN_URL", reason: `must connect as ${APP_ROLE} in production` });
  }
  // doc 14 §8: the development sign-in is refused at boot in production.
  if (parsed.devSignIn === true) {
    issues.push({ key: "DEV_SIGN_IN_EMAIL", reason: "must be unset in production" });
  }
  return issues;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/**
 * Builds the config from the given environment. Throws a ConfigError that lists every bad key
 * (missing, malformed, failing a production check or an unsafe driver combination of
 * drivers.ts) and never a value.
 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = parseEnv(env);
  const issues = [
    ...parsed.issues,
    ...(parsed.env === "production" ? productionIssues(parsed) : []),
    ...driverIssues(parsed),
  ];
  if (issues.length > 0 || parsed.config === undefined) throw new ConfigError(issues);
  return deepFreeze(parsed.config);
}

// The deploy profile examples as test input (OPS-07): the composition-root test boots each one.
export { PROFILES, profileEnv, type Profile } from "./profiles.fixture.js";
