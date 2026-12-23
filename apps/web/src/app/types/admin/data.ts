// WEB-10 admin (specs/19 "## WEB-10"; doc 13 §5): the `admin` card's id, views and data. Pure: the
// views import this file; the definition imports the views lazily.
import { isPlainObject } from "@chlorofil-os/core";

export const ADMIN_TYPE = "admin";

/** specs/19 WEB-10 LLD. */
export type AdminView = "users" | "auth-policies" | "settings" | "insurers" | "audit-log" | "dashboards" | "reports";

export const ADMIN_VIEWS: readonly AdminView[] = ["users", "auth-policies", "settings", "insurers", "audit-log", "dashboards", "reports"];

/**
 * The card holds no domain data (doc 13 §5); only the view last open, a display preference.
 * (confirm: storing the open view in the card; it could be device state instead.)
 */
export interface AdminData {
  readonly view?: AdminView;
}

export function isAdminData(data: unknown): data is AdminData {
  if (!isPlainObject(data)) return false;
  const view = (data as Record<string, unknown>)["view"];
  return view === undefined || (typeof view === "string" && (ADMIN_VIEWS as readonly string[]).includes(view));
}

/**
 * The roles that see each view in the UI (doc 06 §8, doc 07 §6); the server authorises every call
 * and a `403` hides the view as well. (confirm: doc 06 says "role-scoped" for dashboards and
 * reports without the roles; operations, finance and super_admin are assumed.)
 */
export const VIEW_ROLES: Readonly<Record<AdminView, readonly string[]>> = {
  users: ["super_admin"],
  "auth-policies": ["super_admin"],
  settings: ["super_admin"],
  insurers: ["super_admin", "tariff_admin"],
  "audit-log": ["super_admin"],
  dashboards: ["operations", "finance", "super_admin"],
  reports: ["operations", "finance", "super_admin"],
};

/** The views `roles` may see, in menu order. */
export function viewsFor(roles: readonly string[]): readonly AdminView[] {
  return ADMIN_VIEWS.filter((view) => VIEW_ROLES[view].some((role) => roles.includes(role)));
}
