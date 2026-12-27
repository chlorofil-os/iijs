// AP-01 config: the Config type, the environment keys and their Zod schemas (specs/16 "## AP-01").
// Driver names are those of doc 20 §4; what counts as a secret is doc 20 §6 and doc 08 §4.
//
// The specs give the shape of Config but neither the environment key names (except NODE_ENV,
// DATABASE_READONLY_URL and the *_DRIVER pattern of doc 20, and DATABASE_URL, S3_* and
// ANTHROPIC_API_KEY which the dev stack already injects) nor the fields of Secret, KekConfig,
// StorageConfig, NotifyConfig, LlmConfig and OAuthClientConfig. Each such choice below is the
// smallest one that the units using it can work with and is marked (confirm).
import { isIP } from "node:net";
import { inspect } from "node:util";
import { z } from "zod";

const REDACTED = "[redacted]";

/**
 * A secret value. It prints as "[redacted]" in string, JSON and inspect output, so a config
 * object can be logged; the value leaves only through reveal(). (confirm: the LLD names the
 * type `Secret` without defining it.)
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
    Object.freeze(this);
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}

/**
 * Key-encryption key of AP-06. `keyRef` is the path of the key file (`file`) or the key id in
 * the KMS (`kms`, `kms-public-key`). (confirm: one reference per driver)
 */
export interface KekConfig {
  driver: "file" | "kms" | "kms-public-key";
  keyRef: string;
}

/** Object storage of AP-09. (confirm: fields per driver) */
export type StorageConfig =
  | { driver: "fs"; root: string }
  | { driver: "s3"; endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: Secret };

/**
 * Credentials and registration ids of AP-13; the provider choice of a message and the template
 * ids are business settings (AP-11), not config. (confirm: fields per driver)
 */
export interface NotifyConfig {
  otp: { driver: "console" } | { driver: "msg91"; authKey: Secret; dltEntityId: string; wabaId: string };
  email: { driver: "console" } | { driver: "smtp"; url: Secret } | { driver: "ses"; region: string };
}

/**
 * Claude API access of AP-19. The model id of each tier is configuration; none is written in
 * code. The per-call limits are not given by the specs and are not here. (confirm: fields)
 */
export type LlmConfig = { driver: "off" } | ({ apiKey: Secret; models: { fast: string; capable: string } } &
  ({ driver: "claude" } | { driver: "local" | "compatible"; baseURL: string }));

/**
 * HTML to PDF rendering of AP-14 (headless Chromium through Playwright, doc 13 C-13).
 * `chromiumPath` is the browser executable; unset, Playwright looks for its own installed browser.
 * (confirm: key name; the image installs Chromium, the app never downloads it)
 */
export interface PdfConfig {
  chromiumPath: string | undefined;
}

/** One OAuth/OIDC client of IAM-07. (confirm: fields) */
export interface OAuthClientConfig {
  clientId: string;
  clientSecret: Secret;
}

/**
 * The VAPID application server key of WS-05 Web Push (RFC 8292): the uncompressed P-256 public
 * point and the private scalar, base64url, and the contact URI. Optional: without it Web Push is
 * not offered (OQ-82). (confirm: key names)
 */
export interface WebPushConfig {
  publicKey: string;
  privateKey: Secret;
  subject: string;
}

export interface Config {
  env: "development" | "staging" | "production";
  /** The virus scanner of AP-10. */
  clamd?: { host: string; port: number };
  /** The `pdfprep` sidecar that reads the text of a policy file for POL-04 (doc 20 §4); unset, AI-1 stays off. */
  pdfprep?: { host: string; port: number };
  http: { host: string; port: number; publicOrigin: string; trustedProxies?: string[]; webRoot?: string };
  placement: { tenantId: string | null; epoch: number; driver: "postgres"; mode: "dedicated" };
  db: { appUrl: string; readonlyUrl: string; poolMax: number };
  /**
   * The calc_app connection AP-02 LISTENs on (TAR-04 behaviour 6). Set where DATABASE_URL goes through PgBouncer in
   * transaction mode (M, L: doc 20 §4), which does not deliver NOTIFY: it then reaches the primary directly, like the
   * migrator. Unset, AP-02 listens on DATABASE_URL.
   */
  dbListen?: { url: Secret };
  crypto: { pepper: Secret; kek: KekConfig; activeKeyVersion: number };
  storage: StorageConfig;
  notify: NotifyConfig;
  llm: LlmConfig;
  pdf: PdfConfig;
  oauth: Record<string, OAuthClientConfig>;
  /** WS-05 Web Push; absent when none of its three keys is set. */
  webPush?: WebPushConfig;
  /**
   * The development sign-in (doc 14 §8): a fixed seeded user, selected by DEV_SIGN_IN_EMAIL, that
   * signs in without a challenge. Absent when the key is unset; a production boot refuses the key.
   * `roles` are role names, checked by the IAM unit that seeds the user (this unit knows none).
   * (confirm: key names, the role list key and its default `super_admin`)
   */
  devSignIn?: { email: string; roles: string[] };
}

/**
 * The `db` part of Config. Both URLs carry a database password (doc 20 §6), so the object prints
 * them as "[redacted]" in JSON and inspect output: a config object can be logged whole, and that
 * print is the redacted summary of doc 20 §6. The two print hooks are not enumerable, so the
 * object still has exactly the three fields of the LLD.
 * (confirm: the LLD types the URLs as `string`, not `Secret`. The type is kept, so a unit that
 * prints `db.appUrl` itself, or a copy of `db` made with a spread, is not protected. Only AP-02
 * should read the two URLs.)
 */
function dbConfig(appUrl: string, readonlyUrl: string, poolMax: number): Config["db"] {
  const db: Config["db"] = { appUrl, readonlyUrl, poolMax };
  const printed = Object.freeze(() => ({ appUrl: REDACTED, readonlyUrl: REDACTED, poolMax }));
  Object.defineProperty(db, "toJSON", { value: printed, enumerable: false });
  Object.defineProperty(db, inspect.custom, { value: printed, enumerable: false });
  return db;
}

/** One rejected key. `reason` is a fixed text; it never holds the value of the key. */
export interface ConfigIssue {
  key: string;
  reason: string;
}

/** Thrown by loadConfig at start-up only. It names every bad key and never a value. */
export class ConfigError extends Error {
  readonly issues: readonly ConfigIssue[];
  readonly keys: readonly string[];

  constructor(issues: readonly ConfigIssue[]) {
    super(`Invalid configuration: ${issues.map((issue) => `${issue.key} (${issue.reason})`).join(", ")}`);
    this.name = "ConfigError";
    this.issues = Object.freeze(issues.map((issue) => Object.freeze({ key: issue.key, reason: issue.reason })));
    this.keys = Object.freeze([...new Set(issues.map((issue) => issue.key))]);
  }
}

/**
 * Every fixed environment key the config reads. OAuth clients are read by pattern in addition:
 * OAUTH_<PROVIDER>_CLIENT_ID and OAUTH_<PROVIDER>_CLIENT_SECRET. `.env.example` lists the same
 * keys (tested).
 */
export const ENV_KEYS = [
  "NODE_ENV", // doc 20 §4
  "APP_DEBUG", // (confirm: name) "true" | "false", off when unset; must be off in production (S7)
  "HTTP_HOST", // (confirm: name)
  "HTTP_PORT", // (confirm: name)
  "PUBLIC_ORIGIN", // (confirm: name) scheme://host[:port], nothing after it
  "TRUSTED_PROXIES", // doc 20 §7, optional: addresses or CIDR ranges whose X-Forwarded-For is believed
  "WEB_ROOT", // doc 20 §9, optional: the folder of the built PWA; unset, something else serves it
  "CLAMD_ADDRESS", // doc 20 §4, optional: host:port of the virus scanner; unset, uploads stay unscanned outside development
  "PDFPREP_ADDRESS", // doc 20 §4, optional: host:port of the pdfprep sidecar (POL-04); unset, policy extraction is off
  "TENANT_ID", "PLACEMENT_EPOCH", "DATABASE_DRIVER", "TENANCY_MODE",
  "DATABASE_URL", // the calc_app connection
  "DATABASE_READONLY_URL", // doc 20 §4: the calc_readonly connection (primary or replica)
  "DATABASE_LISTEN_URL", // optional: the calc_app connection that LISTENs, the primary directly behind PgBouncer; unset, DATABASE_URL
  "DATABASE_POOL_MAX", // (confirm: name) per profile, never a default in code (doc 20 §5)
  "CRYPTO_PEPPER", // (confirm: name)
  "KEY_DRIVER", // doc 20 §4
  "KEY_REF", // (confirm: name)
  "KEY_ACTIVE_VERSION", // (confirm: name) whole number from 1
  "STORAGE_DRIVER", // doc 20 §4
  "STORAGE_FS_ROOT", // (confirm: name) driver fs
  "S3_ENDPOINT", // driver s3, optional
  "S3_REGION", // (confirm: name) driver s3
  "S3_BUCKET", // driver s3
  "S3_KEY", // driver s3
  "S3_SECRET", // driver s3
  "OTP_DRIVER", // (confirm: name) doc 20 §4 "SMS / WhatsApp OTP"
  "MSG91_AUTH_KEY", // (confirm: name) driver msg91
  "MSG91_DLT_ENTITY_ID", // (confirm: name) driver msg91
  "MSG91_WABA_ID", // (confirm: name) driver msg91
  "EMAIL_DRIVER", // (confirm: name) doc 20 §4 "Email"
  "SMTP_URL", // (confirm: name) driver smtp; smtp:// or smtps://, may hold a password
  "SES_REGION", // (confirm: name) driver ses
  "LLM_DRIVER", // (confirm: name) doc 20 §4: off when unset
  "LLM_BASE_URL",
  "LLM_PROVIDER_KEY",
  "ANTHROPIC_API_KEY", // driver claude
  "LLM_MODEL_FAST", // all enabled Messages providers
  "LLM_MODEL_CAPABLE", // all enabled Messages providers
  "DEV_SIGN_IN_EMAIL", // (confirm: name) development sign-in user (doc 14 §8); refused in production
  "DEV_SIGN_IN_ROLES", // (confirm: name) comma-separated roles of that user; default super_admin
  "PDF_CHROMIUM_PATH", // (confirm: name) AP-14, optional: the Chromium executable
  "WEB_PUSH_PUBLIC_KEY", // (confirm: name) WS-05 Web Push, optional: VAPID public key, base64url P-256 point
  "WEB_PUSH_PRIVATE_KEY", // (confirm: name) secret: VAPID private key, base64url scalar
  "WEB_PUSH_SUBJECT", // (confirm: name) mailto: or https: contact of the push services
] as const;

export type EnvKey = (typeof ENV_KEYS)[number];

const OAUTH_KEY = /^OAUTH_([A-Z0-9]+)_CLIENT_(?:ID|SECRET)$/;

// --- Zod schemas of single values. Each takes the raw string of one key. ---

function protocolOf(value: string): string | undefined {
  try {
    return new URL(value).protocol;
  } catch {
    return undefined;
  }
}

function urlWith(protocols: readonly string[]) {
  return z.string().refine((value) => {
    const protocol = protocolOf(value);
    return protocol !== undefined && protocols.includes(protocol);
  });
}

const hostAndPort = z.string().regex(/^[A-Za-z0-9.-]+:[0-9]{1,5}$/).transform((value) => {
  const at = value.lastIndexOf(":");
  return { host: value.slice(0, at), port: Number(value.slice(at + 1)) };
}).refine(({ port }) => port > 0 && port < 65_536);

function wholeNumber(min: number, max: number) {
  return z
    .string()
    .regex(/^[0-9]{1,9}$/)
    .transform((value) => Number(value))
    .refine((value) => value >= min && value <= max);
}

function isOrigin(value: string): boolean {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

const text = z.string().min(1);
const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const environment = z.enum(["development", "staging", "production"]);
const port = wholeNumber(1, 65535);
const positive = wholeNumber(1, 999_999_999);
const origin = urlWith(["http:", "https:"]).refine(isOrigin);
const httpUrl = urlWith(["http:", "https:"]);
const postgresUrl = urlWith(["postgres:", "postgresql:"]);
const smtpUrl = urlWith(["smtp:", "smtps:"]);
const keyDriver = z.enum(["file", "kms", "kms-public-key"]);
const storageDriver = z.enum(["fs", "s3"]);
const otpDriver = z.enum(["console", "msg91"]);
const emailDriver = z.enum(["console", "smtp", "ses"]);
const llmDriver = z.enum(["off", "claude", "local", "compatible"]);
const email = z.string().regex(/^[^@\s]+@[^@\s]+$/).transform((value) => value.toLowerCase());

/** An address or a CIDR range; a range wider than /8 (IPv4) or /16 (IPv6) would believe strangers. */
function isProxyRange(value: string): boolean {
  const [address = "", bits, extra] = value.split("/");
  const family = isIP(address);
  if (family === 0 || extra !== undefined) return false;
  return bits === undefined || (/^[0-9]{1,3}$/.test(bits) && Number(bits) >= (family === 4 ? 8 : 16) && Number(bits) <= (family === 4 ? 32 : 128));
}

const proxyList = z
  .string()
  .transform((value) => value.split(","))
  .refine((list) => list.every(isProxyRange));
const roleList = z
  .string()
  .regex(/^[a-z_]+(,[a-z_]+)*$/)
  .transform((value) => [...new Set(value.split(","))]);

/** base64url of exactly `bytes` bytes; `first` is the value of the first byte, if given. */
function base64url(bytes: number, first?: number) {
  return z.string().regex(/^[A-Za-z0-9_-]+$/).refine((value) => {
    const decoded = Buffer.from(value, "base64url");
    return decoded.length === bytes && (first === undefined || decoded[0] === first);
  });
}
const vapidSubject = z.string().regex(/^(mailto:[^@\s]+@[^@\s]+|https:\/\/[^\s]+)$/);

// --- Reading ---

function present(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

interface Reader {
  /** The parsed value; undefined (and an issue) when the key is missing or malformed. */
  required<S extends z.ZodTypeAny>(key: EnvKey, schema: S): z.infer<S> | undefined;
  /** As required, but an unset key gives `fallback` and no issue. */
  optional<S extends z.ZodTypeAny, F>(key: EnvKey, schema: S, fallback: F): z.infer<S> | F | undefined;
}

function reader(env: NodeJS.ProcessEnv, issues: ConfigIssue[]): Reader {
  // Only the key name and a fixed reason are recorded: Zod's own messages can quote the input.
  function parse<S extends z.ZodTypeAny>(key: EnvKey, schema: S, raw: string): z.infer<S> | undefined {
    const result = schema.safeParse(raw);
    if (result.success) return result.data as z.infer<S>;
    issues.push({ key, reason: "malformed" });
    return undefined;
  }
  return {
    required(key, schema) {
      const raw = present(env[key]);
      if (raw === undefined) {
        issues.push({ key, reason: "missing" });
        return undefined;
      }
      return parse(key, schema, raw);
    },
    optional(key, schema, fallback) {
      const raw = present(env[key]);
      return raw === undefined ? fallback : parse(key, schema, raw);
    },
  };
}

function readKek(read: Reader): KekConfig | undefined {
  const driver = read.required("KEY_DRIVER", keyDriver);
  const keyRef = read.required("KEY_REF", text);
  return driver === undefined || keyRef === undefined ? undefined : { driver, keyRef };
}

function readStorage(read: Reader): StorageConfig | undefined {
  const driver = read.required("STORAGE_DRIVER", storageDriver);
  if (driver === undefined) return undefined;
  if (driver === "fs") {
    const root = read.required("STORAGE_FS_ROOT", text);
    return root === undefined ? undefined : { driver, root };
  }
  const endpoint = read.optional("S3_ENDPOINT", httpUrl, null);
  const region = read.required("S3_REGION", text);
  const bucket = read.required("S3_BUCKET", text);
  const accessKeyId = read.required("S3_KEY", text);
  const secret = read.required("S3_SECRET", text);
  if (region === undefined || bucket === undefined || accessKeyId === undefined || secret === undefined) return undefined;
  const s3: Extract<StorageConfig, { driver: "s3" }> = { driver, region, bucket, accessKeyId, secretAccessKey: new Secret(secret) };
  // A malformed endpoint (undefined) has raised an issue, so the result is discarded anyway.
  return typeof endpoint === "string" ? { ...s3, endpoint } : s3;
}

function readOtp(read: Reader): NotifyConfig["otp"] | undefined {
  const driver = read.required("OTP_DRIVER", otpDriver);
  if (driver === undefined) return undefined;
  if (driver === "console") return { driver };
  const authKey = read.required("MSG91_AUTH_KEY", text);
  const dltEntityId = read.required("MSG91_DLT_ENTITY_ID", text);
  const wabaId = read.required("MSG91_WABA_ID", text);
  if (authKey === undefined || dltEntityId === undefined || wabaId === undefined) return undefined;
  return { driver, authKey: new Secret(authKey), dltEntityId, wabaId };
}

function readEmail(read: Reader): NotifyConfig["email"] | undefined {
  const driver = read.required("EMAIL_DRIVER", emailDriver);
  if (driver === undefined) return undefined;
  if (driver === "console") return { driver };
  if (driver === "smtp") {
    const url = read.required("SMTP_URL", smtpUrl);
    return url === undefined ? undefined : { driver, url: new Secret(url) };
  }
  const region = read.required("SES_REGION", text);
  return region === undefined ? undefined : { driver, region };
}

function readLlm(read: Reader): LlmConfig | undefined {
  const driver = read.optional("LLM_DRIVER", llmDriver, "off" as const);
  if (driver === undefined) return undefined;
  if (driver === "off") return { driver };
  const apiKey = read.required(driver === "claude" ? "ANTHROPIC_API_KEY" : "LLM_PROVIDER_KEY", text);
  const baseURL = driver === "claude" ? undefined : read.required("LLM_BASE_URL", origin.refine((value) => {
    if (!isOrigin(value)) return false;
    const url = new URL(value);
    if (driver === "local") return ["127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:";
  }));
  const fast = read.required("LLM_MODEL_FAST", text);
  const capable = read.required("LLM_MODEL_CAPABLE", text);
  if (apiKey === undefined || fast === undefined || capable === undefined) return undefined;
  const common = { apiKey: new Secret(apiKey), models: { fast, capable } };
  if (driver === "claude") return { driver, ...common };
  return baseURL === undefined ? undefined : { driver, baseURL, ...common };
}

function readDevSignIn(read: Reader): Config["devSignIn"] | null | undefined {
  const address = read.optional("DEV_SIGN_IN_EMAIL", email, null);
  const roles = read.optional("DEV_SIGN_IN_ROLES", roleList, ["super_admin"]);
  if (address === undefined || roles === undefined) return undefined;
  if (address === null) return null;
  return { email: address, roles };
}

/** All three keys or none: a partial Web Push key is an error, not a silent "no push". */
function readWebPush(env: NodeJS.ProcessEnv, read: Reader): WebPushConfig | null | undefined {
  const keys = ["WEB_PUSH_PUBLIC_KEY", "WEB_PUSH_PRIVATE_KEY", "WEB_PUSH_SUBJECT"] as const;
  if (keys.every((key) => present(env[key]) === undefined)) return null;
  const publicKey = read.required("WEB_PUSH_PUBLIC_KEY", base64url(65, 4));
  const privateKey = read.required("WEB_PUSH_PRIVATE_KEY", base64url(32));
  const subject = read.required("WEB_PUSH_SUBJECT", vapidSubject);
  if (publicKey === undefined || privateKey === undefined || subject === undefined) return undefined;
  return { publicKey, privateKey: new Secret(privateKey), subject };
}

function readOAuth(env: NodeJS.ProcessEnv, issues: ConfigIssue[]): Record<string, OAuthClientConfig> {
  const providers = new Set<string>();
  for (const key of Object.keys(env)) {
    const provider = OAUTH_KEY.exec(key)?.[1];
    if (provider !== undefined && present(env[key]) !== undefined) providers.add(provider);
  }
  const clients: Record<string, OAuthClientConfig> = {};
  for (const provider of [...providers].sort()) {
    const idKey = `OAUTH_${provider}_CLIENT_ID`;
    const secretKey = `OAUTH_${provider}_CLIENT_SECRET`;
    const clientId = present(env[idKey]);
    const clientSecret = present(env[secretKey]);
    if (clientId === undefined) issues.push({ key: idKey, reason: "missing" });
    if (clientSecret === undefined) issues.push({ key: secretKey, reason: "missing" });
    if (clientId !== undefined && clientSecret !== undefined) {
      clients[provider.toLowerCase()] = { clientId, clientSecret: new Secret(clientSecret) };
    }
  }
  return clients;
}

/** What parseEnv found. `config` is set only when `issues` is empty. */
export interface ParsedEnv {
  issues: ConfigIssue[];
  config?: Config;
  /** Inputs of the production boot checks; undefined when the key itself was rejected. */
  env?: Config["env"];
  debug?: boolean;
  publicOrigin?: string;
  appUrl?: string;
  listenUrl?: string;
  /** DEV_SIGN_IN_EMAIL is set (refused in production). */
  devSignIn?: boolean;
  /** Inputs of the driver combination table (OPS-07, drivers.ts). */
  kek?: KekConfig;
  /** CLAMD_ADDRESS is set; a malformed one is reported as malformed, not as missing. */
  scanner?: boolean;
}

/** Parses every key and collects every issue; it does not stop at the first bad key. */
export function parseEnv(env: NodeJS.ProcessEnv): ParsedEnv {
  const issues: ConfigIssue[] = [];
  const read = reader(env, issues);

  const nodeEnv = read.required("NODE_ENV", environment);
  const debug = read.optional("APP_DEBUG", flag, false);
  const host = read.required("HTTP_HOST", text);
  const httpPort = read.required("HTTP_PORT", port);
  const publicOrigin = read.required("PUBLIC_ORIGIN", origin);
  const trustedProxies = read.optional("TRUSTED_PROXIES", proxyList, undefined);
  // This server has only the dedicated PostgreSQL adapter. Never silently fall back.
  const driver = read.optional("DATABASE_DRIVER", z.literal("postgres"), "postgres" as const);
  const mode = read.optional("TENANCY_MODE", z.literal("dedicated"), "dedicated" as const);
  const tenant = z.string().uuid().transform((id) => id.toLowerCase());
  const tenantId = nodeEnv === "production" || nodeEnv === "staging"
    ? read.required("TENANT_ID", tenant) : read.optional("TENANT_ID", tenant, null);
  const epoch = read.optional("PLACEMENT_EPOCH", positive, 1);
  const appUrl = read.required("DATABASE_URL", postgresUrl);
  const readonlyUrl = read.required("DATABASE_READONLY_URL", postgresUrl);
  const listenUrl = read.optional("DATABASE_LISTEN_URL", postgresUrl, undefined);
  const poolMax = read.required("DATABASE_POOL_MAX", positive);
  const pepper = read.required("CRYPTO_PEPPER", text);
  const kek = readKek(read);
  const activeKeyVersion = read.required("KEY_ACTIVE_VERSION", positive);
  const storage = readStorage(read);
  const otp = readOtp(read);
  const email = readEmail(read);
  const llm = readLlm(read);
  const webRoot = read.optional("WEB_ROOT", text, undefined);
  const clamd = read.optional("CLAMD_ADDRESS", hostAndPort, undefined);
  const pdfprep = read.optional("PDFPREP_ADDRESS", hostAndPort, undefined);
  const chromiumPath = read.optional("PDF_CHROMIUM_PATH", text, undefined);
  const oauth = readOAuth(env, issues);
  const devSignIn = readDevSignIn(read);
  const webPush = readWebPush(env, read);

  const parsed: ParsedEnv = {
    issues, env: nodeEnv, debug, publicOrigin, appUrl, listenUrl, devSignIn: present(env.DEV_SIGN_IN_EMAIL) !== undefined,
    scanner: present(env.CLAMD_ADDRESS) !== undefined,
    ...(kek === undefined ? {} : { kek }),
  };
  if (
    issues.length > 0 ||
    nodeEnv === undefined ||
    driver === undefined || mode === undefined || tenantId === undefined || epoch === undefined ||
    host === undefined ||
    httpPort === undefined ||
    publicOrigin === undefined ||
    appUrl === undefined ||
    readonlyUrl === undefined ||
    poolMax === undefined ||
    pepper === undefined ||
    kek === undefined ||
    activeKeyVersion === undefined ||
    storage === undefined ||
    otp === undefined ||
    email === undefined ||
    llm === undefined ||
    devSignIn === undefined ||
    webPush === undefined
  ) {
    return parsed;
  }
  parsed.config = {
    env: nodeEnv,
    http: { host, port: httpPort, publicOrigin, ...(trustedProxies === undefined ? {} : { trustedProxies }), ...(webRoot === undefined ? {} : { webRoot }) },
    placement: { tenantId, epoch, driver, mode },
    db: dbConfig(appUrl, readonlyUrl, poolMax),
    ...(listenUrl === undefined ? {} : { dbListen: { url: new Secret(listenUrl) } }),
    crypto: { pepper: new Secret(pepper), kek, activeKeyVersion },
    storage,
    notify: { otp, email },
    llm,
    pdf: { chromiumPath },
    ...(clamd === undefined ? {} : { clamd }),
    ...(pdfprep === undefined ? {} : { pdfprep }),
    oauth,
  };
  if (devSignIn !== null) parsed.config.devSignIn = devSignIn;
  if (webPush !== null) parsed.config.webPush = webPush;
  return parsed;
}
