// AP-11 settings: public interface (specs/16 "## AP-11"). Runtime business configuration as
// audited data in platform.settings: `getSetting(def)`, `setSetting(trx, def, value)` on the
// Settings instance the composition root builds with createSettings(db), the typed key registry,
// and the routes `GET /app-config`, `manifest.webmanifest`, `GET/PATCH /settings`.
export * from "./keys.js";
export { createSettings, SettingValidationError, validateSetting } from "./service.js";
export type { Settings, StoredSetting } from "./service.js";
export { buildAppConfig, buildManifest, patchSettings, PUBLIC_SETTING_KEYS, settingsRoutes } from "./routes.js";
export type { AppConfigBody, SettingsResponse, SettingsRoute } from "./routes.js";
