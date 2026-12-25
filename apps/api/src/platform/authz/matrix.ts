// AP-18 authz, the route × role matrix (specs/16 "## AP-18", behaviour 2). Versioned code, not
// a table (doc 06 §8 `/users`). Source: doc 04 §8 and the Auth / Roles columns of doc 06
// §2–§8. Keys are `"<METHOD> <path>"` with the path relative to `/api/v1` in route syntax
// (`:id`). A unit declares a route with `access: accessFor("POST", "/policies")`, so a route
// missing here fails registration, and AP-00 checks that the registered routes equal these keys.
//
// Deny by default: a role not listed for a route gets 403. Data scoping (which rows) is RLS
// and the owning unit, not this table. Maker ≠ checker is the owning unit's and the database's
// (behaviour 6).
import type { RoleName } from "./principal.js";
import { ROLE_NAMES } from "./principal.js";

/**
 * - `roles`: who may call; deny by default.
 * - `own`: the scope of the route. `"partner"`: a caller acting as partner sees and writes
 *   only its own partner, taken from the session (S6); `"user"`: the caller's own rows
 *   (quotes), and the agent role wins over partner for the actor (behaviour 3).
 * - `secondFactor`: callable by a session that still owes its second factor (behaviour 4).
 * - `{ public: true }`: no session needed (sign-in, `/app-config`).
 */
export type AccessRule =
  | { roles: readonly RoleName[]; own?: "partner" | "user"; secondFactor?: boolean; public?: false }
  | { public: true };

export type StepUpActionName = "payout_approve" | "rule_approve" | "rate_card_publish" | "user_admin" | "factor_change";

const PUBLIC: AccessRule = { public: true };
/** "session" in doc 06: any signed-in user. */
const ANY: readonly RoleName[] = ROLE_NAMES;
const OPS: readonly RoleName[] = ["operations", "super_admin"];
const FIN: readonly RoleName[] = ["finance", "super_admin"];
const OPS_FIN: readonly RoleName[] = ["operations", "finance", "super_admin"];
const TARIFF: readonly RoleName[] = ["tariff_admin", "super_admin"];
const STAFF: readonly RoleName[] = ["operations", "finance", "tariff_admin", "super_admin"];
const ADMIN: readonly RoleName[] = ["super_admin"];

function session(roles: readonly RoleName[], extra: { own?: "partner" | "user"; secondFactor?: boolean } = {}): AccessRule {
  return { roles, ...extra };
}
/** Staff roles plus a partner limited to its own partner. */
function withOwnPartner(roles: readonly RoleName[]): AccessRule {
  return { roles: [...roles, "partner"], own: "partner" };
}

const rules: Record<string, AccessRule> = {
  // --- §2 Sign-in (Auth "none", "token", "refresh") ---
  "POST /auth/otp/request": PUBLIC,
  "POST /auth/otp/verify": PUBLIC,
  // `purpose=link_email` needs a session: checked by IAM-05 on the optional principal.
  "POST /auth/magic-link/request": PUBLIC,
  "POST /auth/magic-link/confirm": PUBLIC,
  "POST /auth/passkeys/authenticate/options": PUBLIC,
  "POST /auth/passkeys/authenticate/verify": PUBLIC,
  "GET /auth/oauth/providers": PUBLIC,
  "GET /auth/dev/oidc/authorize": PUBLIC,
  "GET /auth/oauth/:provider/start": PUBLIC,
  "GET /auth/oauth/:provider/callback": PUBLIC,
  "POST /auth/invite/accept": PUBLIC,
  // The refresh token is the credential; IAM-04 validates it, not a session.
  "POST /auth/refresh": PUBLIC,
  // (confirm: logout allowed before the second factor)
  "POST /auth/logout": session(ANY, { secondFactor: true }),
  // Development sign-in (doc 14 §8): served only outside production when DEV_SIGN_IN_EMAIL is
  // set; the module is never loaded otherwise. (confirm: path)
  "POST /auth/dev/sign-in": PUBLIC,

  // --- §2 Factors and recovery ---
  // (confirm: enrolment of a first second factor is allowed at level 1, otherwise a staff user
  // with MFA required and no factor yet could never lift the session)
  "POST /auth/passkeys/register/options": session(ANY, { secondFactor: true }),
  "POST /auth/passkeys/register/verify": session(ANY, { secondFactor: true }),
  "GET /auth/passkeys": session(ANY),
  "DELETE /auth/passkeys/:id": session(ANY),
  "PATCH /auth/passkeys/:id": session(ANY),
  "POST /auth/oauth/:provider/link": session(ANY),
  "DELETE /auth/oauth/:provider": session(ANY),
  "POST /auth/totp/enrol": session(ANY, { secondFactor: true }),
  "POST /auth/totp/verify": session(ANY, { secondFactor: true }),
  "DELETE /auth/totp": session(ANY),
  "POST /auth/recovery-codes": session(ANY),
  "POST /auth/recovery-codes/verify": session(ANY, { secondFactor: true }),

  // --- §2 Sessions and step-up ---
  "GET /auth/sessions": session(ANY),
  "DELETE /auth/sessions/:id": session(ANY),
  // IAM-09 behaviour 4: the same paths raise the level after a primary sign-in.
  "POST /auth/step-up/request": session(ANY, { secondFactor: true }),
  "POST /auth/step-up/verify": session(ANY, { secondFactor: true }),

  // --- §2 Profile ---
  // (confirm: `/me` readable at level 1, so the client can show which factor is owed)
  "GET /me": session(ANY, { secondFactor: true }),
  "PATCH /me": session(ANY),
  "DELETE /me": session(ANY),
  // IAM-10 (doc 08 §4 data principal rights): the caller's own data export and consent withdrawal.
  // (confirm: neither route is in doc 06; the HLD names `exportUserData` and `withdrawConsent` only)
  "GET /me/export": session(ANY),
  "DELETE /me/consents/:purpose": session(ANY),
  "GET /app-config": PUBLIC,

  // --- §3 Catalog and tariff metadata ---
  // (confirm: catalog reads need a session; doc 06 §3 has no Auth column)
  "GET /insurers": session(ANY),
  "GET /vehicle-classes": session(ANY),
  "GET /vehicle-classes/:slug/schema": session(ANY),
  "GET /lookups/:set": session(ANY),
  "GET /rate-cards": session(STAFF),
  "GET /rate-cards/published": session(STAFF),
  "GET /rate-cards/:id": session(STAFF),
  "GET /tariff/bundle": session(ANY),

  // --- §4 Calculation and quotes ---
  "POST /quotes/calculate": session(ANY, { own: "user" }),
  "POST /quotes": session(ANY, { own: "user" }),
  "GET /quotes": session(ANY, { own: "user" }),
  // OQ-33: optional, gated by `platform.settings` in the handler.
  "GET /quotes/verify": PUBLIC,
  "POST /quotes/shared/open": PUBLIC,
  "GET /quotes/:id/shares": session(ANY, { own: "user" }),
  "DELETE /quotes/:id/shares/:share": session(ANY, { own: "user" }),
  "GET /quotes/:id": session(ANY, { own: "user" }),
  "GET /quotes/:id/pdf": session(ANY, { own: "user" }),
  "POST /quotes/:id/share": session(ANY, { own: "user" }),
  "POST /quotes/:id/convert": withOwnPartner(OPS),
  "DELETE /quotes/:id": session(ANY, { own: "user" }),
  "POST /comparisons/calculate": session(ANY, { own: "user" }),

  // --- §5 Partners (doc 04 §8: finance views partners and KYC) ---
  "GET /partners": session(OPS_FIN),
  "POST /partners": session(OPS),
  "GET /partners/:id": withOwnPartner(OPS_FIN),
  // Partner self: allowed fields only, enforced by PRT-01.
  "PATCH /partners/:id": withOwnPartner(OPS),
  "POST /partners/:id/status": session(OPS),
  "GET /partners/:id/documents": withOwnPartner(OPS_FIN),
  "POST /partners/:id/documents": withOwnPartner(OPS),
  "POST /partners/:id/documents/:doc/verify": session(OPS),
  "GET /partners/:id/kyc": session(OPS_FIN),
  "PUT /partners/:id/kyc": session(OPS),
  "GET /partners/:id/tax-profile": session(FIN),
  "PUT /partners/:id/tax-profile": session(FIN),
  "POST /partners/:id/invite": session(OPS),
  // doc 04 §8: operations view all statements.
  "GET /partners/:id/statement": withOwnPartner(OPS_FIN),

  // --- §6 Policies ---
  "GET /renewals": withOwnPartner(OPS_FIN),
  "GET /renewals/totals": withOwnPartner(OPS_FIN),
  "GET /renewals/:id": withOwnPartner(OPS_FIN),
  "POST /renewals/:id/quote": withOwnPartner(OPS),
  "POST /renewals/:id/lost": withOwnPartner(OPS),
  "POST /renewals/:id/reopen": withOwnPartner(OPS),
  "GET /policies": withOwnPartner(OPS_FIN),
  // Partner booking only "if enabled globally and per partner" (OQ-27): checked by POL-01.
  "POST /policies": withOwnPartner(OPS),
  "GET /policies/export": withOwnPartner(OPS_FIN),
  "POST /policies/import": session(OPS),
  "GET /policies/import": session(OPS),
  "GET /policies/:id": withOwnPartner(OPS_FIN),
  "PATCH /policies/:id": session(OPS),
  "POST /policies/:id/cancel": session(OPS),
  "POST /policies/:id/endorse": session(OPS),
  "GET /policies/:id/documents": withOwnPartner(OPS_FIN),
  "POST /policies/:id/documents": withOwnPartner(OPS),
  "GET /import-jobs/:id": withOwnPartner(OPS),
  "POST /extract/policy": withOwnPartner(OPS),
  // POL-04: the draft, for the user who asked (doc 06 reads it from /import-jobs/{id}, POL-03's). (confirm, OQ-94)
  "GET /extract/policy/:id": withOwnPartner(OPS),
  "GET /policyholders": withOwnPartner(OPS_FIN),
  "GET /policyholders/:id": withOwnPartner(OPS_FIN),

  // --- §7 Finance (doc 04 §8: operations propose rules, finance approves) ---
  "GET /commission-rules": session(OPS_FIN),
  "POST /commission-rules": session(OPS_FIN),
  "POST /commission-rules/resolve": session(OPS),
  "POST /commission-rules/:id/approve": session(FIN),
  "GET /commission-entries": withOwnPartner(FIN),
  "POST /commission-entries/adjustments": session(FIN),
  "POST /commission-entries/:id/recompute": session(FIN),
  // COM-04 cut and pay (confirm: doc 06 §7 lists no route for what cut and pay leaves owing)
  "GET /commission-recoverables": withOwnPartner(FIN),
  "POST /commission-recoverables/:id/settle": session(FIN),
  "GET /payout-batches": session(OPS_FIN),
  // (confirm: doc 06 §7 lists the collection only; the checker has to see what is approved)
  "GET /payout-batches/:id": session(OPS_FIN),
  // (confirm: doc 04 §8 lets operations create payouts, doc 06 §7 lists finance only; both allowed)
  "POST /payout-batches": session(OPS_FIN),
  "POST /payout-batches/:id/approve": session(FIN),
  "POST /payout-batches/:id/reference": session(FIN),
  "POST /payout-batches/:id/clear-reference": session(FIN),
  "POST /payout-batches/:id/cancel": session(FIN),
  "GET /payout-batches/:id/export": session(FIN),
  "GET /payout-batches/:id/invoice": withOwnPartner(FIN),
  "GET /tax-rates": session(FIN),
  "POST /tax-rates": session(FIN),
  // (confirm: the path of "close an open row"; doc 06 §7 names the action, not the route)
  "POST /tax-rates/:id/close": session(FIN),
  // "role-scoped": staff all, partner own; agents and customers have no reports.
  "GET /reports/:name": withOwnPartner(STAFF),

  // --- §8 Admin ---
  "GET /users": session(ADMIN),
  "POST /users": session(ADMIN),
  "GET /users/:id": session(ADMIN),
  "PATCH /users/:id": session(ADMIN),
  "GET /users/:id/roles": session(ADMIN),
  "POST /users/:id/roles": session(ADMIN),
  "PATCH /users/:id/roles": session(ADMIN),
  "POST /users/:id/disable": session(ADMIN),
  "GET /auth-policies": session(ADMIN),
  "PATCH /auth-policies/:id": session(ADMIN),
  "POST /rate-cards": session(TARIFF),
  "POST /rate-cards/:id/import": session(TARIFF),
  "POST /rate-cards/:id/validate": session(TARIFF),
  "GET /rate-cards/:id/diff": session(TARIFF),
  "POST /rate-cards/:id/publish": session(TARIFF),
  "GET /tariff/guidelines": session(TARIFF),
  "POST /tariff/guidelines": session(TARIFF),
  "GET /tariff/guidelines/:id": session(TARIFF),
  "PUT /tariff/guidelines/:id/rules": session(TARIFF),
  "POST /tariff/guidelines/:id/validate": session(TARIFF),
  "POST /tariff/guidelines/:id/publish": session(TARIFF),
  "GET /tariff/insurer-overrides": session(TARIFF),
  "POST /tariff/insurer-overrides": session(TARIFF),
  "GET /tariff/insurer-overrides/:id": session(TARIFF),
  "PUT /tariff/insurer-overrides/:id/rows": session(TARIFF),
  "POST /tariff/insurer-overrides/:id/validate": session(TARIFF),
  "POST /tariff/insurer-overrides/:id/publish": session(TARIFF),
  // `GET /insurers` (§3) serves the admin list incl. inactive to these roles.
  "POST /insurers": session(TARIFF),
  "GET /insurers/:id": session(TARIFF),
  "PATCH /insurers/:id": session(TARIFF),
  // (confirm: method of the logo upload)
  "POST /insurers/:id/logo": session(TARIFF),
  "GET /me/capabilities": session(ANY),
  "GET /settings/modules": session(ADMIN),
  "PATCH /settings/modules": session(ADMIN),
  "GET /settings": session(ADMIN),
  "PATCH /settings": session(ADMIN),
  "GET /audit-log": session(ADMIN),

  // --- AP-10 documents: download by id (specs/16 AP-10 behaviour 5). Not listed in doc 06;
  // the owning module decides through `DocumentOwnerPolicy`, RLS scopes the row.
  // (confirm: path and the signed-URL answer `{url, expires_at}` as for `/quotes/:id/pdf`)
  "GET /documents/:id": session(ANY),
  // (confirm: the KPI endpoint names; doc 06 §8 writes `/dashboard/*`)
  "GET /dashboard/:name": withOwnPartner(STAFF),
};

/** The route × role matrix. Frozen: changed only by a code change. */
export const matrix: Readonly<Record<string, AccessRule>> = Object.freeze(rules);

/**
 * The step-up action each route needs (doc 06 §2 "Sessions and step-up", §7, §8). The route
 * declares it with `stepUp: stepUpFor(method, path)`; IAM-09 refuses an unregistered action.
 * (confirm: the reference shares `payout_approve`, IAM-09 behaviour 6; tax-rate create uses
 * `rule_approve` as doc 06 §7 says; `DELETE /auth/totp` and `POST /auth/recovery-codes` say
 * "step-up" with no action: `factor_change` covers a user's own factors)
 */
export const stepUpActions: Readonly<Record<string, StepUpActionName>> = Object.freeze({
  "PATCH /settings/modules": "user_admin",
  "DELETE /auth/totp": "factor_change",
  "POST /auth/recovery-codes": "factor_change",
  "POST /commission-rules/:id/approve": "rule_approve",
  "POST /payout-batches/:id/approve": "payout_approve",
  "POST /payout-batches/:id/reference": "payout_approve",
  "POST /payout-batches/:id/clear-reference": "payout_approve",
  "POST /tax-rates": "rule_approve",
  "POST /rate-cards/:id/publish": "rate_card_publish",
  "POST /tariff/guidelines/:id/publish": "rate_card_publish",
  "POST /tariff/insurer-overrides/:id/publish": "rate_card_publish",
  "POST /users": "user_admin",
  "PATCH /users/:id": "user_admin",
  "POST /users/:id/roles": "user_admin",
  "PATCH /users/:id/roles": "user_admin",
  "POST /users/:id/disable": "user_admin",
  "PATCH /auth-policies/:id": "user_admin",
} satisfies Record<string, StepUpActionName>);

export function routeKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`;
}

/** The access rule of a route; throws when the matrix has none (no unguarded route). */
export function accessFor(method: string, path: string): AccessRule {
  const key = routeKey(method, path);
  const rule = matrix[key];
  if (rule === undefined) throw new TypeError(`authz: route ${key} is not in the AP-18 matrix`);
  return rule;
}

/** The step-up action of a route, or undefined when it needs none. */
export function stepUpFor(method: string, path: string): StepUpActionName | undefined {
  return stepUpActions[routeKey(method, path)];
}
