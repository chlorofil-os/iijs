// AP-07 audit, the PII field list (specs/16 "## AP-07", behaviour 2; doc 05 §12: PII is confined
// to iam.users, partners.kyc, policies.policyholders and quotes.subjects).
//
// For a field on this list the audit row records only the field name ({"changed": true}), never
// a value. The list is code, not configuration: a test holds it against doc 05 §12 and the
// generated table types.
//
// The check is by field name, whatever the entity type: a field named like a PII column of any
// of the four tables is treated as PII on every entity. This is stricter than per-table matching
// and cannot miss a PII value carried under another entity type (a policy edit that touches the
// policyholder's mobile, for example). (confirm: name-based rather than per-entity matching)

/** PII columns of the four tables of doc 05 §12, by table. */
export const PII_FIELDS_BY_TABLE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "iam.users": [
    "full_name",
    "mobile_number",
    "email_address",
    "organisation_name",
    "state_code",
    "pin_code",
    "webauthn_handle",
    "encryption_public_key",
  ],
  "partners.kyc": [
    "pan_encrypted",
    "pan_hash",
    "aadhaar_last_four_digits",
    "bank_account_encrypted",
    "ifsc_code",
    "bank_name",
    "account_holder_name",
    "address_line_1",
    "address_line_2",
    "city",
    "state_code",
    "pin_code",
    "licence_number",
    "licence_expires_on",
    "held_licence_expires_on",
  ],
  "policies.policyholders": ["full_name", "mobile_number", "email_address", "postal_address"],
  "quotes.subjects": ["insured_name", "vehicle_registration_number"],
});

const PII_FIELDS: ReadonlySet<string> = new Set(Object.values(PII_FIELDS_BY_TABLE).flat());

/**
 * True when only the field name may be recorded. Besides the PII columns, every secret column
 * (`*_hash`, `*_encrypted`, doc 05 §0) is recorded by name only.
 */
export function isPiiField(field: string): boolean {
  return PII_FIELDS.has(field) || field.endsWith("_hash") || field.endsWith("_encrypted");
}

/**
 * Metadata keys that may never be written (behaviour 4: never the target or a code). A key on
 * this list, or a PII column name, is dropped from `metadata`. (confirm: the list)
 */
const FORBIDDEN_METADATA_KEYS: ReadonlySet<string> = new Set([
  "target",
  "code",
  "otp",
  "token",
  "secret",
  "password",
  "recovery_code",
  "mobile",
  "email",
]);

export function isForbiddenMetadataKey(key: string): boolean {
  return FORBIDDEN_METADATA_KEYS.has(key) || PII_FIELDS.has(key); // a `*_hash` (target_hash) is allowed
}
