// AP-07 audit: public interface (specs/16 "## AP-07"). The only writer of platform.audit_log:
// `audit(trx, entry)` in the caller's transaction, and the route `GET /audit-log` (super_admin).
export { audit, wasAudited } from "./audit.js";
export type { AuditEntry, FieldChange } from "./audit.js";
export { currentAuditContext, setAuditRole, withAuditContext } from "./context.js";
export type { AuditContext, AuditRoleName } from "./context.js";
export { isPiiField, PII_FIELDS_BY_TABLE } from "./pii-fields.js";
export { auditLogQuerySchema, auditLogRoute, listAuditLog } from "./routes.js";
export type { AuditLogPage, AuditLogQuery, AuditLogRoute, AuditLogRow } from "./routes.js";
