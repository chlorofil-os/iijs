// AP-11 settings, read and write (specs/16 "## AP-11"). platform.settings is reachable by the staff
// and system actors only (row level security, migration 0010), so reads made outside a caller's
// transaction run as `system`.
import { sql } from "kysely";
import type { Database, Db } from "../db/index.js";
import { audit } from "../audit/index.js";
import { logger } from "../observability/index.js";
import { SETTINGS } from "./keys.js";
import type { SettingDef } from "./keys.js";

/** Process cache lifetime of a read (behaviour: "cached per process, short TTL"). (confirm: 30 s) */
const CACHE_TTL_MS = 30_000;

/** A write of a key outside the registry, or of a value its schema refuses (problem `validation_failed`). */
export class SettingValidationError extends Error {
  readonly errors: Record<string, string[]>;

  constructor(errors: Record<string, string[]>) {
    super(`invalid settings: ${Object.keys(errors).join(", ")}`);
    this.name = "SettingValidationError";
    this.errors = errors;
  }
}

export interface StoredSetting {
  key: string;
  value: unknown;
  /** True while no row exists and the registry default applies. */
  is_default: boolean;
  updated_at: string | null;
}

export interface Settings {
  /** The value of one key: the stored value, or the registry default while no row exists. */
  getSetting<V, D extends V | null>(def: SettingDef<V, D>): Promise<V | D>;
  /** Writes one key in the caller's transaction and audits it (non-PII before/after). */
  setSetting<V, D extends V | null>(trx: Db, def: SettingDef<V, D>, value: V): Promise<void>;
  /** Every registered key with its current value (for `GET /settings`). */
  listSettings(): Promise<StoredSetting[]>;
  /** Drops the process cache (tests, and after a write in another transaction committed). */
  clearCache(): void;
}

/** Validates `value` against the key's schema; throws SettingValidationError naming the key. */
export function validateSetting<V, D extends V | null>(def: SettingDef<V, D>, value: unknown): V {
  const parsed = def.schema.safeParse(value);
  if (!parsed.success) {
    throw new SettingValidationError({
      [def.key]: parsed.error.issues.map((issue) =>
        issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`,
      ),
    });
  }
  return parsed.data;
}

export function createSettings(db: Database): Settings {
  const cache = new Map<string, { value: unknown; expiresAt: number }>();

  /**
   * A stored value its schema no longer accepts (a registry change after the row was written)
   * falls back to the default and is logged by key, never by value. (confirm: fallback rather
   * than failing the read)
   */
  function decode<V, D extends V | null>(def: SettingDef<V, D>, stored: unknown): V | D {
    const parsed = def.schema.safeParse(stored);
    if (parsed.success) return parsed.data;
    logger.warn("stored setting does not match its schema; default used", { setting_key: def.key });
    return def.fallback;
  }

  async function getSetting<V, D extends V | null>(def: SettingDef<V, D>): Promise<V | D> {
    const now = Date.now();
    const hit = cache.get(def.key);
    if (hit !== undefined && hit.expiresAt > now) return hit.value as V | D;
    const row = await db.withTransaction({ kind: "system" }, (trx) =>
      trx.selectFrom("platform.settings").select("setting_value").where("setting_key", "=", def.key).executeTakeFirst(),
    );
    const value = row === undefined ? def.fallback : decode(def, row.setting_value);
    cache.set(def.key, { value, expiresAt: now + CACHE_TTL_MS });
    return value;
  }

  async function setSetting<V, D extends V | null>(trx: Db, def: SettingDef<V, D>, value: V): Promise<void> {
    // The registry is the only way in (behaviour 2): a definition not in it is refused even when
    // the caller built one with a registered key name.
    if (!SETTINGS.includes(def)) throw new SettingValidationError({ [def.key]: ["unknown setting"] });
    const checked = validateSetting(def, value);
    const before = await trx
      .selectFrom("platform.settings")
      .select("setting_value")
      .where("setting_key", "=", def.key)
      .forUpdate()
      .executeTakeFirst();
    const json = JSON.stringify(checked);
    await trx
      .insertInto("platform.settings")
      .values({
        setting_key: def.key,
        setting_value: json,
        updated_by_user_id: sql<string | null>`platform.actor_user_id()`,
      })
      .onConflict((conflict) =>
        conflict.column("setting_key").doUpdateSet({
          setting_value: json,
          updated_by_user_id: sql<string | null>`platform.actor_user_id()`,
        }),
      )
      .execute();
    // Settings hold no PII; before/after are recorded (behaviour 3). Absent row: before is the default.
    await audit(trx, {
      action: "settings.updated",
      entityType: "setting",
      entityId: def.key,
      fieldChanges: {
        setting_value: { before: before === undefined ? def.fallback : before.setting_value, after: checked },
      },
      metadata: before === undefined ? { reason: "first_write" } : undefined,
    });
    // A rolled-back write leaves the cache empty for this key, so the next read refetches the old value.
    cache.delete(def.key);
  }

  async function listSettings(): Promise<StoredSetting[]> {
    const rows = await db.withTransaction({ kind: "system" }, (trx) =>
      trx.selectFrom("platform.settings").select(["setting_key", "setting_value", "updated_at"]).execute(),
    );
    const byKey = new Map(rows.map((row) => [row.setting_key, row]));
    return SETTINGS.map((def) => {
      const row = byKey.get(def.key);
      return row === undefined
        ? { key: def.key, value: def.fallback, is_default: true, updated_at: null }
        : { key: def.key, value: decode(def, row.setting_value), is_default: false, updated_at: row.updated_at };
    });
  }

  return { getSetting, setSetting, listSettings, clearCache: () => cache.clear() };
}
