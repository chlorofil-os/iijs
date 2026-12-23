// WEB-01 host (specs/19 "## WEB-01" behaviour 7): the runtime configuration. `config.json` is
// fetched when the app starts, not read at build time, so one image serves every environment
// (OPS-05). It holds no secret (doc 20 §6).

/** What `config.json` holds. */
export interface RuntimeConfig {
  /** Base URL of the domain API (`/api/v1`). */
  readonly apiBase: string;
  /** Base URL of the ChloroFilOS contract surface. */
  readonly contractBase: string;
  /** An assistant endpoint other than the contract surface's own. */
  readonly assistant?: { readonly endpoint: string };
  /**
   * More than one workspace per user (the framework's `workspaces` mount option). Always true:
   * calc-v2 saves a quote against the active workspace of the directory, and without one the
   * contract surface has no workspace to name, so `parseConfig` refuses any other value.
   */
  readonly workspaces: true;
}

/** `config.json` is missing, unreadable or invalid: the app cannot start. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The non-empty string under `key`, or a ConfigError. */
function textOf(source: Readonly<Record<string, unknown>>, key: string, where: string): string {
  const value = source[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`config.json: ${where}${key} must be a non-empty string`);
  }
  return value;
}

/**
 * `value` as a RuntimeConfig, or a ConfigError naming the first member that is wrong.
 * A member this version does not know is ignored, so one file serves an older and a newer client.
 */
export function parseConfig(value: unknown): RuntimeConfig {
  if (!isRecord(value)) throw new ConfigError("config.json: not a JSON object");
  const apiBase = textOf(value, "apiBase", "");
  const contractBase = textOf(value, "contractBase", "");
  if (value["workspaces"] !== true) {
    throw new ConfigError(
      "config.json: workspaces must be true (calc-v2 needs the workspace directory; quotes are saved against the active workspace)",
    );
  }
  const workspaces = true;
  const assistant = value["assistant"];
  if (assistant === undefined) return { apiBase, contractBase, workspaces };
  if (!isRecord(assistant)) throw new ConfigError("config.json: assistant must be an object");
  return { apiBase, contractBase, workspaces, assistant: { endpoint: textOf(assistant, "endpoint", "assistant.") } };
}

let current: RuntimeConfig | undefined;

/** Makes `config` the one `getConfig` returns. */
export function useConfig(config: RuntimeConfig): void {
  current = config;
}

/**
 * Fetches and checks `config.json` (beside index.html unless `url` says otherwise), never from the
 * HTTP cache, and keeps it for `getConfig`. Rejects with a ConfigError when the file is missing,
 * is not JSON or is invalid.
 */
export async function loadConfig(url = `${import.meta.env.BASE_URL}config.json`): Promise<RuntimeConfig> {
  let body: unknown;
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new ConfigError(`config.json: HTTP ${String(response.status)}`);
    body = await response.json();
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError("config.json: could not be read", { cause: error });
  }
  const config = parseConfig(body);
  current = config;
  return config;
}

/** The runtime configuration. Throws a ConfigError before one has been loaded. */
export function getConfig(): RuntimeConfig {
  if (current === undefined) throw new ConfigError("config.json: not loaded yet");
  return current;
}
