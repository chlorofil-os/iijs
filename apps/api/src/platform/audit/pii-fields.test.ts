// AP-07 audit, the PII field list (specs/16 "## AP-07", behaviour 2): tested against doc 05 §12
// ("PII confined to `users`, `partners.kyc`, `policyholders`, `quotes.subjects`") and the
// generated table types. No database: the database half is in audit.test.ts.
import { describe, expect, it } from "vitest";
import type { DB } from "../../db/types.js";
import { isPiiField, PII_FIELDS_BY_TABLE } from "./index.js";
import { isForbiddenMetadataKey } from "./pii-fields.js";

/** The PII columns per table, typed by the generated Kysely types: a renamed column fails typecheck. */
const FROM_TYPES: {
  "iam.users": ReadonlyArray<keyof DB["iam.users"]>;
  "partners.kyc": ReadonlyArray<keyof DB["partners.kyc"]>;
  "policies.policyholders": ReadonlyArray<keyof DB["policies.policyholders"]>;
  "quotes.subjects": ReadonlyArray<keyof DB["quotes.subjects"]>;
} = {
  "iam.users": ["full_name", "mobile_number", "email_address", "organisation_name", "state_code", "pin_code", "webauthn_handle", "encryption_public_key"],
  "partners.kyc": [
    "pan_encrypted", "pan_hash", "aadhaar_last_four_digits", "bank_account_encrypted", "ifsc_code", "bank_name", "account_holder_name",
    "address_line_1", "address_line_2", "city", "state_code", "pin_code", "licence_number", "licence_expires_on", "held_licence_expires_on",
  ],
  "policies.policyholders": ["full_name", "mobile_number", "email_address", "postal_address"],
  "quotes.subjects": ["insured_name", "vehicle_registration_number"],
};

describe("PII_FIELDS_BY_TABLE", () => {
  it("lists exactly the four tables of doc 05 §12", () => {
    expect(Object.keys(PII_FIELDS_BY_TABLE).sort()).toEqual(["iam.users", "partners.kyc", "policies.policyholders", "quotes.subjects"]);
  });

  it("names only columns of the generated table types", () => {
    for (const [table, columns] of Object.entries(PII_FIELDS_BY_TABLE)) {
      expect([table, [...columns].sort()]).toEqual([table, [...(FROM_TYPES[table as keyof typeof FROM_TYPES] ?? [])].sort()]);
    }
  });

  it("is frozen code, not configuration", () => {
    expect(Object.isFrozen(PII_FIELDS_BY_TABLE)).toBe(true);
  });
});

describe("isPiiField", () => {
  it("is true for every PII column of the four tables", () => {
    const columns = Object.values(PII_FIELDS_BY_TABLE).flat();
    expect(columns.filter((column) => !isPiiField(column))).toEqual([]);
  });

  it("is true for every secret column (*_hash, *_encrypted, doc 05 §0)", () => {
    for (const column of ["binding_hash", "refresh_token_hash", "secret_encrypted", "pan_hash"]) expect([column, isPiiField(column)]).toEqual([column, true]);
  });

  it("is false for ordinary business fields, which keep before and after", () => {
    for (const column of ["status", "premium_amount", "commission_percent", "valid_from", "rate_card_id", "partner_code"]) {
      expect([column, isPiiField(column)]).toEqual([column, false]);
    }
  });
});

describe("metadata keys (behaviour 4: never the target or a code)", () => {
  it("drops the target, a code and PII column names", () => {
    for (const key of ["target", "code", "otp", "mobile_number", "email_address", "full_name"]) expect([key, isForbiddenMetadataKey(key)]).toEqual([key, true]);
  });

  it("keeps method, reason and target_hash", () => {
    for (const key of ["method", "reason", "target_hash"]) expect([key, isForbiddenMetadataKey(key)]).toEqual([key, false]);
  });
});
