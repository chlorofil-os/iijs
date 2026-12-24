// AP-11 settings, the routes (specs/16 "## AP-11"; doc 06 §2 `GET /app-config`, §8 `GET/PATCH
// /settings`): `GET /app-config` (public), dynamic `manifest.webmanifest` (public), `GET /settings`
// and `PATCH /settings` (super_admin).
//
// HTTP-agnostic: AP-05 mounts these objects, enforces `roles` and `stepUp` through AP-18/IAM-09,
// and maps SettingValidationError to `validation_failed` (`errors{field:[msg]}`).
// (confirm: the route object shape, to be aligned with AP-05 when it lands)
import type { Actor, Database } from "../db/index.js";
import { appConfig, emailOtpEnabled, landingConfig, localeConfig, settingDef, SETTINGS } from "./keys.js";
import type { AppConfigSettings } from "./keys.js";
import { SettingValidationError, validateSetting } from "./service.js";
import type { Settings, StoredSetting } from "./service.js";

/** The body of `GET /app-config`: public keys only (behaviour 4); never a tax rate or a secret. */
export interface AppConfigBody extends AppConfigSettings {
  /** Locales the client offers (i18n.locale_config). (confirm: not in the doc 06 field list) */
  default_locale: string;
  active_locales: string[];
  /** Optional landing page (branding.landing_config). (confirm: not in the doc 06 field list) */
  landing: { enabled: boolean; url: string | null };
  /** Whether a code may be e-mailed for sign-in (notifications.email_otp_enabled), so the sign-in page offers it. */
  email_otp_enabled: boolean;
}

export async function buildAppConfig(settings: Settings): Promise<AppConfigBody> {
  // Only definitions flagged public are read here; the assertion keeps it that way.
  for (const def of [appConfig, localeConfig, landingConfig, emailOtpEnabled]) {
    if (!def.public) throw new Error(`setting ${def.key} is not public`);
  }
  const [branding, locales, landing, emailOtp] = await Promise.all([
    settings.getSetting(appConfig),
    settings.getSetting(localeConfig),
    settings.getSetting(landingConfig),
    settings.getSetting(emailOtpEnabled),
  ]);
  return {
    ...branding,
    default_locale: locales.default_locale,
    active_locales: [...locales.active_locales],
    landing: { enabled: landing.enabled, url: landing.url },
    email_otp_enabled: emailOtp,
  };
}

/** The Web App Manifest rendered from the same settings (behaviour 5). */
export async function buildManifest(settings: Settings): Promise<Record<string, unknown>> {
  const branding = await settings.getSetting(appConfig);
  const locales = await settings.getSetting(localeConfig);
  return {
    name: branding.site_name,
    short_name: branding.site_name.slice(0, 12),
    lang: locales.default_locale,
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: branding.theme_color,
    background_color: branding.background_color,
    // (confirm: icon sizes and type; the setting holds URLs only)
    icons: branding.icon_urls.map((src) => ({ src, sizes: "any", purpose: "any" })),
  };
}

export interface SettingsResponse {
  status: 200;
  headers: Record<string, string>;
  body: unknown;
}

export interface SettingsRoute {
  method: "GET" | "PATCH";
  path: "/app-config" | "/manifest.webmanifest" | "/settings";
  /** "public" = no session; otherwise the roles of the route × role matrix (AP-18). */
  access: "public" | { roles: readonly ["super_admin"] };
  /** Step-up required (IAM-09). (confirm: behaviour 3 leaves step-up for settings open) */
  stepUp: boolean;
  handler(input: { actor: Actor | null; body?: unknown }): Promise<SettingsResponse>;
}

function requireActor(actor: Actor | null): Actor {
  // AP-05/AP-18 reject the request before the handler when the role does not match; this is the
  // last line of defence for a route mounted without its guard.
  if (actor === null || actor.kind !== "staff") throw new Error("settings route reached without a staff actor");
  return actor;
}

/**
 * Applies a PATCH body `{ "<setting_key>": <value>, … }`: every key must be registered and every
 * value valid, else nothing is written and all problems are reported at once. All keys are
 * written in one transaction as the actor; each write is audited.
 */
export async function patchSettings(db: Database, settings: Settings, actor: Actor, body: unknown): Promise<void> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new SettingValidationError({ "": ["body must be a JSON object of setting keys"] });
  }
  const entries = Object.entries(body as Record<string, unknown>);
  if (entries.length === 0) throw new SettingValidationError({ "": ["no setting given"] });
  const errors: Record<string, string[]> = {};
  const writes: { def: NonNullable<ReturnType<typeof settingDef>>; value: unknown }[] = [];
  for (const [key, value] of entries) {
    const def = settingDef(key);
    if (def === undefined) {
      errors[key] = ["unknown setting"];
      continue;
    }
    try {
      writes.push({ def, value: validateSetting(def, value) });
    } catch (error) {
      if (!(error instanceof SettingValidationError)) throw error;
      Object.assign(errors, error.errors);
    }
  }
  if (Object.keys(errors).length > 0) throw new SettingValidationError(errors);
  await db.withTransaction(actor, async (trx) => {
    for (const { def, value } of writes) await settings.setSetting(trx, def, value);
  });
}

export function settingsRoutes(db: Database, settings: Settings): SettingsRoute[] {
  const list = async (): Promise<{ data: StoredSetting[] }> => ({ data: await settings.listSettings() });
  return [
    {
      method: "GET",
      path: "/app-config",
      access: "public",
      stepUp: false,
      // (confirm: no-cache so a force_reload reaches the client on its next start)
      handler: async () => ({ status: 200, headers: { "cache-control": "no-cache" }, body: await buildAppConfig(settings) }),
    },
    {
      method: "GET",
      path: "/manifest.webmanifest",
      access: "public",
      stepUp: false,
      handler: async () => ({
        status: 200,
        headers: { "content-type": "application/manifest+json", "cache-control": "no-cache" },
        body: await buildManifest(settings),
      }),
    },
    {
      method: "GET",
      path: "/settings",
      access: { roles: ["super_admin"] },
      stepUp: false,
      handler: async ({ actor }) => {
        requireActor(actor);
        return { status: 200, headers: {}, body: await list() };
      },
    },
    {
      method: "PATCH",
      path: "/settings",
      access: { roles: ["super_admin"] },
      stepUp: true,
      handler: async ({ actor, body }) => {
        await patchSettings(db, settings, requireActor(actor), body);
        settings.clearCache();
        return { status: 200, headers: {}, body: await list() };
      },
    },
  ];
}

/** Keys `/app-config` may expose; used by the test that no non-public key leaks. */
export const PUBLIC_SETTING_KEYS: readonly string[] = Object.freeze(SETTINGS.filter((def) => def.public).map((def) => def.key));
