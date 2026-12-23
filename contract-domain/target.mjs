// Build the proposed domain surface over the published bundle. Keep draft operations
// out of the released SDK until handlers, fixtures and generated types agree.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const file = name => new URL(name, import.meta.url);
const spec = JSON.parse(readFileSync(file("dist/openapi.json"), "utf8"));
const ref = name => ({ $ref: "#/components/schemas/" + name });
const string = { type: "string", minLength: 1 };
const bool = { type: "boolean" };
const record = { type: "object" };
const list = items => ({ type: "array", items });
const enumOf = (...values) => ({ type: "string", enum: values });
const media = (schema, mime = "application/json") => ({ [mime]: { schema } });
const param = (name, schema = string, required = false) => ({ name, in: "query", required, schema });
const roles = {
  PUBLIC: ["public"], OPS: ["operations"], FIN: ["finance"], OPS_FIN: ["operations", "finance"],
  STAFF: ["operations", "finance", "tariff_admin"], TARIFF: ["tariff_admin"], ADMIN: [],
  ANY: ["customer", "agent", "partner", "operations", "finance", "tariff_admin"],
};
const schemas = spec.components.schemas;
const fields = {
  roles: list(enumOf(...roles.ANY, "super_admin")), is_multi_factor_required: bool,
  primary_authentication_methods: list(string), recommended_authentication_methods: list(string),
  second_factor_methods: list(string), session_max_age_seconds: { type: "integer", minimum: 60 },
  session_idle_max_age_seconds: { type: "integer", minimum: 60 }, step_up_window_seconds: { type: "integer", minimum: 60 },
  assertion: record, attestation: record, attrs: record, changes: record,
  channel: enumOf("sms","whatsapp","email"), aadhaar_last_four_digits: { type: "string", pattern: "^[0-9]{4}$" },
  file: { type: "string", format: "binary" }, email: { type: "string", format: "email" },
  tax_kind: enumOf("tds","commission_gst"), gst_component: enumOf("cgst","sgst","igst","-"),
  is_catch_up_on_threshold: bool, rate_percent: ref("Percent"), amount: ref("Money"),
  period_from: ref("IsoDate"), period_to: ref("IsoDate"), valid_from: ref("IsoDate"),
  effective_on: ref("IsoDate"), payment_type: enumOf("online","cut_and_pay"),
};
const profile = "full_name? organisation_name? state_code? pin_code?";
const reason = "reason";
const bodies = {
  "/auth/otp/request": "mobile? email? channel purpose", "/auth/otp/verify": "challenge_id code",
  "/auth/magic-link/request": "email purpose", "/auth/magic-link/confirm": "token",
  "/auth/passkeys/authenticate/options": "identifier?", "/auth/passkeys/authenticate/verify": "assertion",
  "/auth/invite/accept": "token", "/auth/refresh": "refresh_token",
  "/auth/passkeys/register/verify": "attestation device_name", "/auth/totp/verify": "code",
  "/auth/recovery-codes/verify": "code", "/auth/step-up/request": "action method",
  "/auth/step-up/verify": "action method challenge_id? code? assertion?", "/me": profile,
  "/partners": "full_name mobile? email? partner_type", "/partners/{id}": "partner_type? parent_partner_id? full_name?",
  "/partners/{id}/status": "to reason", "/partners/{id}/documents": "file document_type",
  "/partners/{id}/documents/{doc}/verify": "status reason?",
  "/partners/{id}/kyc": "pan? aadhaar_last_four_digits? bank_account? ifsc? address? licence_number? licence_expires_on?",
  "/partners/{id}/tax-profile": "tax_category pan_status tds_section valid_from gstin?",
  "/policies": "partner_id? insurer_id insurer_policy_number policyholder_id line_of_business net_premium_amount policy_start_on policy_end_on payment_type",
  "/policies/{id}": "changes reason", "/policies/{id}/cancel": "effective_on reason",
  "/policies/{id}/endorse": "effective_on changes reason", "/policies/{id}/documents": "file document_type",
  "/policies/import": "file", "/extract/policy": "file",
  "/commission-rules": "rule_series_id? valid_from attrs", "/commission-rules/resolve": "policy_id? attrs?",
  "/commission-entries/adjustments": "partner_id amount reason", "/commission-entries/{id}/recompute": reason,
  "/payout-batches": "partner_id period_from period_to", "/payout-batches/{id}/reference": "reference paid_on",
  "/payout-batches/{id}/clear-reference": reason, "/payout-batches/{id}/cancel": reason,
  "/tax-rates": "tax_kind tax_section tax_category pan_status valid_from rate_percent gst_component is_catch_up_on_threshold annual_threshold_amount?",
  "/tax-rates/{id}/close": "valid_to", "/users": "full_name email? mobile? roles status?",
  "/users/{id}": profile + " mobile? email?", "/users/{id}/roles": "roles", "/users/{id}/disable": reason,
  "/auth-policies/{id}": "primary_authentication_methods? recommended_authentication_methods? is_multi_factor_required? second_factor_methods? session_max_age_seconds? session_idle_max_age_seconds? step_up_window_seconds?",
  "/insurers": "name slug", "/insurers/{id}": "name? slug?",
  "/insurers/{id}/logo": "file",
};
function requestBody(path) {
  if (path === "/settings") return { required: true, content: media(record) };
  if (!bodies[path]) return undefined;
  const properties = {}, required = [];
  for (const token of bodies[path].split(" ")) {
    const name = token.replace(/\?$/, "");
    if (name === token) required.push(name);
    properties[name] = fields[name] ?? (name.endsWith("_amount") ? ref("Money") :
      name.endsWith("_on") || name === "valid_to" ? ref("IsoDate") :
      name.endsWith("_id") ? ref("Uuid") : string);
  }
  const schema = { type: "object", properties };
  if (required.length) schema.required = required;
  if (path === "/auth/otp/request") schema.oneOf = [{ required: ["email"] }, { required: ["mobile"] }];
  if (path === "/commission-rules/resolve") schema.oneOf = [{ required: ["attrs"] }, { required: ["policy_id"] }];
  if (path === "/auth/step-up/verify") schema.oneOf = [{ required: ["assertion"] }, { required: ["code"] }];
  return { required: true, content: media(schema, properties.file ? "multipart/form-data" : "application/json") };
}

function success(method, path) {
  if (path.endsWith("/start")) return { 302: { description: "Provider redirect", headers: { Location: { schema: string } } } };
  if (method === "DELETE" || path === "/auth/logout") return { 204: { description: "Completed" } };
  if (path.endsWith("/export")) return { 200: { description: "Scoped download", content: {
    ...media(fields.file, "text/csv"), ...media(fields.file, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
  } } };
  const queued = ["/policies/import","/extract/policy"].includes(path);
  const accepted = queued || path.endsWith("/request");
  const status = accepted ? 202 : method === "POST" && path === "/users" ? 201 : 200;
  const schema = queued ? { type: "object", required: ["job_id"], properties: { job_id: ref("Uuid") } } :
    path === "/auth/refresh" ? { type: "object", required: ["access_token","refresh_token","expires_in"],
      properties: { access_token: string, refresh_token: string, expires_in: { type: "integer" } } } :
    path === "/auth/sessions" ? { type: "object", required: ["data"], properties: { data: list(record) } } : record;
  return { [status]: { description: accepted ? "Accepted" : "Success", content: media(schema) } };
}

const routes = readFileSync(file("target-routes.txt"), "utf8").trim().split("\n").filter(row => !row.startsWith("#"));
const ids = new Set(Object.values(spec.paths).flatMap(item => Object.values(item).map(o => o.operationId)));
for (const row of routes) {
  const [verb, path, group, scope, action] = row.split(" ");
  const method = verb.toLowerCase();
  const tag = /^\/(auth\/|me$)/.test(path) ? "auth" : path.startsWith("/partners") ? "partners" :
    /^\/(policies|policyholders|import-jobs|extract)/.test(path) ? "policies" :
    /^\/(commission-|payout-|tax-rates|reports)/.test(path) ? "finance" : "admin";
  const title = part => part[0].toUpperCase() + part.slice(1);
  const name = path.replace(/\{(\w+)\}/g, "by-$1").split(/[/-]/).filter(Boolean).map(title).join("");
  const operationId = tag + title(method) + name;
  const item = spec.paths[path] ??= {};
  assert.ok(!item[method] && !ids.has(operationId), row);
  ids.add(operationId);
  const op = item[method] = {
    operationId, tags: [tag], summary: verb + " " + path,
    "x-roles": [...roles[group]], "x-stage": "draft", responses: success(verb, path),
  };
  if (group === "PUBLIC") op.security = [];
  else op["x-roles"].push("super_admin");
  if (scope === "own") { op["x-roles"].push("partner"); op["x-own"] = "partner"; }
  if (scope === "partial") op["x-second-factor-session"] = true;
  if (action !== "-") op["x-step-up"] = action;
  const params = [...path.matchAll(/\{(\w+)\}/g)].map(([,name]) => ({
    name, in: "path", required: true, schema: ["id","doc"].includes(name) ? ref("Uuid") : string,
  }));
  if (path.endsWith("/callback")) params.push(param("code", string, true), param("state", string, true));
  if (path.endsWith("/diff")) params.push(param("against", ref("Uuid"), true));
  if (path.endsWith("/published")) params.push(param("on", ref("IsoDate")));
  if (path.endsWith("/export")) params.push(param("format", path.startsWith("/policies") ? enumOf("csv","xlsx") : enumOf("csv","xlsx","bankfile")));
  if (path.endsWith("/statement")) params.push(param("from",ref("IsoDate")),param("to",ref("IsoDate")),param("format",enumOf("json","pdf","xlsx")));
  if (path === "/auth/logout") params.push(param("all", bool));
  if (method !== "get" && group !== "PUBLIC") params.push({ $ref: "#/components/parameters/CsrfToken" });
  if (params.length) op.parameters = params;
  if (["post","patch","put"].includes(method)) op.requestBody = requestBody(path);
  for (const [status, key] of Object.entries({400:"BadRequest",401:"Unauthorized",403:"Forbidden",404:"NotFound",409:"Conflict",422:"UnprocessableContent",429:"TooManyRequests"})) {
    op.responses[status] = { $ref: "#/components/responses/" + key };
  }
}
spec.info.title += " (design preview)";
spec.info.description = "Draft extension of the published domain API. Open record responses await unit schema verification.";
function checkRefs(node) {
  if (!node || typeof node !== "object") return;
  if (node.$ref?.startsWith("#/")) {
    assert.ok(node.$ref.slice(2).split("/").reduce((obj,key) => obj?.[key], spec), node.$ref);
  }
  Object.values(node).forEach(checkRefs);
}
checkRefs(spec);
writeFileSync(file("dist/target.json"), JSON.stringify(spec, null, 2) + "\n");
