# 18 — Unit Designs: partners, policies, commission, reporting

HLD and LLD of the units `PRT-*`, `POL-*`, `COM-*` and `RPT-01` catalogued in [doc 14](14-module-dependency.md) §3.5. The rule sources stay docs 04, 05 §6–8, 06 §5–7 and `reference/mis-rules.md`; where this document differs from them, they win and this document is corrected. The SQL in `apps/api/db/migrations/` is the truth for the database; items that the specs changed on 2026-12-10 and the migrations do not yet carry are the `M-n` list of doc 11 §3 and are marked here.

Code layout: `apps/api/src/<module>/<unit>/` (`partners/`, `policies/`, `commission/`, `reporting/`). Each unit exports only through its `index.ts`. Every service function takes a `Tx` (the transaction opened by `AP-02 withTransaction(actor, fn)`) as its first argument and never opens one itself; every state change writes its `platform.audit_log` row through `AP-07` in that transaction. Units export **event handlers** as plain functions; `AP-00` subscribes them to `AP-16`, so handling an event creates no import of the publisher. Money is `Money` and percentages `Percent` from `CC-01`; over the API both are decimal strings.

Common problem codes used below (RFC 9457, doc 06 §1): `validation_failed` (422), `not_found` (404; also returned for a row hidden by RLS), `forbidden` (403), `step_up_required` (403), `conflict` (409), `invalid_transition` (409).

---

## PRT-01 `partners` — partner identity, code, status machine, hierarchy

**HLD:**

- **Purpose:** The business identity of a partner as a 1:1 profile of a user (ADR-06): creation with user and invite, code allocation, the status machine, the reporting hierarchy, the self-booking switch.
- **Owns:** `partners.partners`, sequence `partners.partner_code_sequence`.
- **Public interface:**
  - Services: `createPartner`, `getPartner`, `listPartners`, `updateProfile`, `changeStatus`, `setParent`, `setSelfBooking`, `reissueInvite`, `getCommissionFacts`, `assertCanBook`, `assertCanBePaid`.
  - Routes: `GET/POST /partners` (operations), `GET/PATCH /partners/{id}` (operations; partner self for allowed fields), `POST /partners/{id}/status` (operations), `POST /partners/{id}/invite` (operations).
  - Events published: `PartnerCreated`, `PartnerStatusChanged`. Handled: `PartnerKycVerified` (from PRT-02).
  - Ports implemented: `PrincipalEnricher` (IAM-04), `WorkspaceProvisioner` (WS-07), `Anonymiser` and `DataExporter` (IAM-10).
- **Depends on:** IAM-01, IAM-04, IAM-05, AP-11, base · **Used by:** PRT-02, PRT-03, POL-01, POL-02, COM-02, COM-05, RPT-01 (read view)
- **Requirements:** FR-P1, FR-P2, FR-P4, FR-P6, FR-P7, FR-P8, OQ-23, OQ-24, OQ-27, OQ-44, ADR-06 · **Phase:** P5

**LLD:**

- **Files:** `partners/partners/{index.ts, service.ts, status-machine.ts, repository.ts, routes.ts, ports.ts, schemas.ts}`

```ts
type PartnerStatus = "draft" | "pending_kyc" | "rejected" | "active" | "inactive" | "suspended" | "terminated";
type PartnerType = "sales_person" | "dealer" | "advisor";
interface Partner { partnerId: string; userId: string; partnerCode: string; parentPartnerId?: string;
  partnerType: PartnerType; isSelfBookingEnabled: boolean; status: PartnerStatus }
interface CommissionFacts { partnerId: string; partnerType: PartnerType; status: PartnerStatus; isAuthorisedToSolicit: boolean }
createPartner(tx, input: { fullName; emailAddress; mobileNumber; pinCode; partnerType? }): Promise<Partner>
changeStatus(tx, partnerId, to: PartnerStatus, reason: string): Promise<Partner>
setParent(tx, partnerId, parentPartnerId: string | null): Promise<void>
getCommissionFacts(tx, partnerId): Promise<CommissionFacts>
assertCanBook(tx, partnerId, actor: Principal): Promise<void>      // throws booking_not_allowed
assertCanBePaid(tx, partnerId): Promise<void>                       // throws partner_on_hold
```

- **Behaviour:**
  1. `createPartner` (one transaction): validate (doc 04 §1.2: name pattern, mobile `^[6-9][0-9]{9}$` required, 6-digit PIN, type default `sales_person`); `IAM-01.createUser({status: "invited", roles: ["partner"]})` (unique mobile and `lower(email)`; a clash is reported as the uniform `validation_failed`, never "already exists for partner X"); insert `partners.partners` with `partner_code` from the column default (`lpad(nextval(...),6,'0')`, first value `001000`; never taken from input), status `draft`, `is_self_booking_enabled` from the `platform.settings` default; `IAM-05.issueInvite(userId)` (e-mailed single-use link, 7 days); publish `PartnerCreated {partnerId, userId}`.
  2. Transition map (anything else is `invalid_transition`; every transition needs a `reason`, is audited and publishes `PartnerStatusChanged {partnerId, from, to}`):

     | From | To |
     | --- | --- |
     | `draft` | `pending_kyc` |
     | `pending_kyc` | `active` (only when the KYC gate of rule 3 holds), `rejected` |
     | `rejected` | `pending_kyc` |
     | `active` | `inactive`, `suspended`, `terminated` |
     | `inactive` | `active`, `terminated` |
     | `suspended` | `active` |

  3. KYC gate for `pending_kyc → active`: the gates configured per `partner_type` in `platform.settings` (PAN, bank, authority to solicit) are all verified. PRT-01 learns this from `PartnerKycVerified {partnerId, gates}`; the handler stores nothing but may perform the transition when settings say "activate on verification", otherwise operations do it. Aadhaar is never a gate (OQ-42).
  4. What a status blocks: `inactive` blocks booking and login (read-only statements if the setting allows); `suspended` blocks booking and payouts (read-only statements if the setting allows); `terminated` blocks everything permanently and is terminal. On a transition that blocks login, the handler of `PartnerStatusChanged` in IAM-04 revokes sessions; `PrincipalEnricher` also reports the block on every request, so access ends even if the event is late.
  5. `PrincipalEnricher.enrich(userId)` returns `{partnerId, loginBlocked, readOnly}` from one indexed read on `partners.partners(user_id)`.
  6. `setParent`: admin only, allowed when the hierarchy setting is on; rejects self-parent and cycles with a recursive CTE walking `parent_partner_id` upward from the new parent (`hierarchy_cycle`). The hierarchy is for roll-up reporting only: no commission, TDS or payout ever reads it (OQ-23).
  7. `assertCanBook`: partner `active`; for a partner actor also the global self-booking setting and `is_self_booking_enabled`. `assertCanBePaid`: status `active` (a hold is derived, never stored on entries).
  8. Authority to solicit (OQ-44): `getCommissionFacts.isAuthorisedToSolicit` is true only when the partner's licence, POSP certificate or MISP reference is verified. Store `partners.partners.is_solicitation_authorised` (default false, M-12). Set it on verified authority and clear it on rejection, revocation or expiry. Recheck validity at accrual even if event processing is delayed.
  9. Never deleted. `terminated` keeps every row; code, user, e-mail and mobile are never reused. `Anonymiser` for a partner user replaces nothing in `partners.partners` (it holds no PII) and reports "retained: statutory".
  10. `WorkspaceProvisioner`: a user with a partner row in a non-terminated status gets one `desk` workspace.
- **Errors:** `validation_failed`, `invalid_transition`, `kyc_gate_not_met` (409), `hierarchy_cycle` (422), `booking_not_allowed` (403), `partner_on_hold` (409), `not_found`.
- **Tests:** two concurrent creations never share a code and the first is `001000`; every pair outside the map is refused; `pending_kyc → active` refused until the gates hold; a partner actor cannot change own status, type, parent or code; cycle detection at depth 1 and N; `PrincipalEnricher` blocks an `inactive` partner; RLS: a partner sees only own row.

---

## PRT-02 `kyc` — KYC data, partner documents, verification, licence expiry

**HLD:**

- **Purpose:** The regulated personal data of a partner: PAN and bank account under envelope encryption, duplicate-PAN detection, the KYC documents and their verification, licence expiry alerts.
- **Owns:** `partners.kyc`; the partner-owned rows of `platform.documents` (through AP-10); function `partners.pan_hash_taken_elsewhere()`.
- **Public interface:**
  - Services: `getKycMasked`, `findKycMasked`, `putKyc`, `verifyDocument`, `rejectDocument`, `getBankForPayout`, `getPanForStatutoryExport`, `kycGates`.
  - Routes: `GET/PUT /partners/{id}/kyc` (operations; masked on read; a partner with nothing recorded reads `kyc: null` with its gates, OQ-96), `GET/POST /partners/{id}/documents` (operations, partner own), `POST /partners/{id}/documents/{doc}/verify` (operations).
  - Events published: `PartnerKycVerified`. Handled: `DocumentScanned` (AP-10).
  - Ports implemented: `DocumentOwnerPolicy` for owner kind `partner` (AP-10), `Anonymiser` (IAM-10).
  - Scheduled job (registered through AP-08 by AP-00): `kyc.licence-expiry`, daily.
- **Depends on:** PRT-01, AP-06, AP-10, AP-13 · **Used by:** COM-05
- **Requirements:** FR-P3, FR-P5, OQ-24, OQ-42, OQ-46, S8, S11 · **Phase:** P5

**LLD:**

- **Files:** `partners/kyc/{index.ts, service.ts, repository.ts, masking.ts, documents-policy.ts, expiry-job.ts, routes.ts, schemas.ts}`

```ts
interface KycInput { pan?: string; aadhaarLastFourDigits?: string; bankAccountNumber?: string; ifscCode?: string;
  bankName?: string; accountHolderName?: string; address?: Address; licenceNumber?: string; licenceExpiresOn?: string }
interface KycMasked { panMasked?: string; aadhaarLastFourDigits?: string; bankAccountMasked?: string; ifscCode?: string;
  bankName?: string; accountHolderName?: string; address?: Address; licenceNumber?: string; licenceExpiresOn?: string }
type KycGate = "pan" | "bank" | "authority_to_solicit";
putKyc(tx, partnerId, input: KycInput): Promise<KycMasked>
verifyDocument(tx, partnerId, documentId, verdict: { ok: true } | { ok: false; reason: string }): Promise<void>
kycGates(tx, partnerId): Promise<Record<KycGate, boolean>>
getBankForPayout(tx, partnerId): Promise<{ accountNumber: string; ifscCode: string; accountHolderName: string; bankName: string }>
```

- **Behaviour:**
  1. Staff-written only: RLS and the role matrix give a partner read access to own masked KYC and no write.
  2. `putKyc`: validate formats (PAN `[A-Z]{5}[0-9]{4}[A-Z]`, IFSC `^[A-Z]{4}0[A-Z0-9]{6}$`, 6-digit PIN). PAN: compute `pan_hash = AP-06.hmac(pan)`; if `partners.pan_hash_taken_elsewhere(pan_hash, partnerId)` is true, refuse with the generic `validation_failed` on field `pan` (no hint that another partner holds it) and write an audit entry for operations; else store `pan_encrypted = AP-06.encrypt(pan)` and `pan_hash`. Bank account: `bank_account_encrypted = AP-06.encrypt(account)`. `pan_hash` is deliberately not unique (doc 05 §11.4).
  3. Aadhaar (OQ-42): only `aadhaar_last_four_digits` is accepted; a 12-digit value in any field is rejected. The full number is never stored, encrypted or not. `aadhaar_encrypted` in migration 0006 is unused and scheduled for removal (doc 11 §3 M-3).
  4. Masking on read: PAN shows the first 2 and last 2 characters, bank account the last 4 digits. Clear values leave the unit only through `getBankForPayout` and `getPanForStatutoryExport`, both restricted to the `system` or finance actor and audited with the purpose (field names only).
  5. Documents (types `aadhaar`, `pan`, `licence`, `bank_passbook`; PDF/JPEG/PNG ≤ 5 MB): upload, versioning, MIME sniff and scan are AP-10's. `DocumentOwnerPolicy`: operations upload, read and verify; the partner uploads and reads own; nobody else. A paired text field is required when its document is present (mis-rules §1.3).
  6. `verifyDocument`: only when `virus_scan_status = clean`; sets `status`, `verified_by_user_id`, `verified_at` or `rejection_reason` (the column-granted fields). An Aadhaar copy that shows the first eight digits is rejected with reason `aadhaar_not_masked` and must be re-uploaded masked. A rejection notifies the partner with the reason (AP-13).
  7. After every verification the unit recomputes `kycGates` (PAN text + verified PAN document; bank fields + verified passbook; licence number + verified licence document not expired, or the verified licence a recorded renewal replaced, until its expiry: `held_licence_expires_on`, OQ-83) and, when the set of true gates changed, publishes `PartnerKycVerified {partnerId, gates, lost?}` (`lost`: the gates no longer met). Changing a proven field rejects the verified document it proved (OQ-83).
  8. `DocumentScanned` handler (idempotent on event id): a failed scan sets nothing verified, alerts operations and keeps the gate false.
  9. Job `kyc.licence-expiry`: selects partners whose `licence_expires_on` is within 60 days and not yet alerted for that date; notifies the partner and operations once per threshold (60, 30, 7 days, on expiry *(confirm cadence; the specs fix only 60 days)*). On expiry the `authority_to_solicit` gate turns false and `PartnerKycVerified` is published with the new gates.
  10. `Anonymiser`: nothing is erased while statutory retention runs; the port reports the retained fields. After retention it nulls address and replaces encrypted values with a tombstone envelope *(confirm with counsel)*.
- **Errors:** `validation_failed`, `document_not_scanned` (409), `aadhaar_not_masked` (422), `forbidden`, `not_found`.
- **Tests:** duplicate PAN gives the same error body as a malformed PAN; ciphertext differs for equal PANs and decrypts under an old key version; no clear PAN or account in any response, log or audit row; a 12-digit Aadhaar is refused everywhere; verify before scan refused; gate recomputation publishes exactly once per change; expiry job is idempotent per date.

---

## PRT-03 `tax-profiles` — versioned tax category, PAN status, TDS section, GST registration

**HLD:**

- **Purpose:** The effective-dated tax facts of a partner that drive TDS and GST on every commission entry.
- **Owns:** `partners.tax_profiles`.
- **Public interface:**
  - Services: `getProfileOn(tx, partnerId, date)`, `listProfiles`, `putProfile` (creates a new version).
  - Routes: `GET/PUT /partners/{id}/tax-profile` (finance; super_admin).
  - Events: none.
- **Depends on:** PRT-01, COM-01, base · **Used by:** COM-04, COM-05
- **Requirements:** FR-F3, FR-F4, OQ-18, OQ-19, OQ-41 · **Phase:** P6

**LLD:**

- **Files:** `partners/tax-profiles/{index.ts, service.ts, repository.ts, gstin.ts, routes.ts, schemas.ts}`

```ts
type TaxCategory = "individual" | "company" | "huf" | "other";
type PanStatus = "valid" | "invalid" | "missing";       // invalid includes a PAN made inoperative
interface TaxProfile { taxProfileId: string; partnerId: string; validFrom: string; validTo?: string;
  taxCategory: TaxCategory; panStatus: PanStatus; tdsSection: string;
  lowerDeduction?: { certificateNumber: string; ratePercent: Percent; validFrom: string; validTo: string; limitAmount: Money };
  isGstRegistered: boolean; gstin?: string; stateCode: string }
getProfileOn(tx, partnerId, date: string): Promise<TaxProfile | undefined>
putProfile(tx, partnerId, input: Omit<TaxProfile, "taxProfileId" | "partnerId" | "validTo">): Promise<TaxProfile>
```

- **Behaviour:**
  1. Versions never overlap per partner (`EXCLUDE (partner_id WITH =, valid_during WITH &&)`). `putProfile` closes the open version at `input.validFrom` (the one mutation `platform.allow_close_only()` permits) and inserts the new one, in one transaction. A `validFrom` earlier than the open version's start is refused (`profile_overlap`); history is corrected by a new version, never by an update.
  2. `tdsSection` must be a `tax_section` that has at least one `commission.tax_rates` row of kind `tds` valid on `validFrom` (`COM-01.sectionExists`).
  3. GST: `isGstRegistered` ⇒ `gstin` present, 15 characters, format `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`, check character valid, and its first two digits equal `stateCode`. `stateCode` must be in the state/TIN code constant (doc 04 §5). Not registered ⇒ `gstin` absent.
  4. Lower or nil deduction certificate: the four fields are all present or all absent (doc 11 §3 M-2); rate 0 to 100; the validity lies within one tax year; limit > 0. The amount already used against the limit is not stored here: COM-04 sums `tds_base_amount` of entries taxed at the certificate rate.
  5. `panStatus` is set by finance from the partner's PAN verification; `invalid` and `missing` select the no-PAN rate row in COM-03.
  6. No profile on a date is not an error here: `getProfileOn` returns `undefined` and COM-04 refuses to post (`tax_profile_missing`) rather than guess.
  7. Finance-only writes; the partner reads own profile (RLS own `partner_id`).
- **Errors:** `validation_failed`, `profile_overlap` (409), `unknown_tds_section` (422), `forbidden`.
- **Tests:** overlap impossible under concurrent `putProfile`; `getProfileOn` on the boundary dates (half-open `[from, to)`); GSTIN state mismatch refused; certificate all-or-nothing; operations cannot write.

---

## POL-01 `policyholders` — per-partner policyholder records

**HLD:**

- **Purpose:** The insured person of a policy, owned by exactly one partner, de-duplicated by mobile within that partner.
- **Owns:** `policies.policyholders`.
- **Public interface:**
  - Services: `findOrCreate`, `getPolicyholder`, `listPolicyholders`, `updatePolicyholder`, `mergePolicyholders`.
  - Routes: `GET /policyholders`, `GET /policyholders/{id}` (role-scoped).
  - Ports implemented: `Anonymiser`, `DataExporter` (IAM-10).
- **Depends on:** PRT-01, base · **Used by:** POL-02, RPT-01 (no PII in read views)
- **Requirements:** FR-M1, NFR-5 · **Phase:** P5

**LLD:**

- **Files:** `policies/policyholders/{index.ts, service.ts, repository.ts, routes.ts, schemas.ts}`

```ts
interface PolicyholderInput { fullName: string; mobileNumber: string; emailAddress?: string; postalAddress?: string }
findOrCreate(tx, partnerId, input: PolicyholderInput): Promise<{ policyholderId: string; created: boolean }>
mergePolicyholders(tx, partnerId, keepId: string, mergeId: string): Promise<void>
```

- **Behaviour:**
  1. Validation: name `^[\pL\s\-\.]+$`, mobile `^[6-9][0-9]{9}$`, e-mail optional, address optional (≤ 191 characters).
  2. `findOrCreate`: `INSERT … ON CONFLICT (partner_id, mobile_number) DO NOTHING RETURNING`, then select; an existing row is reused unchanged (a differing name is returned to the caller as a warning, not overwritten).
  3. The same mobile under two partners is two rows: there is no cross-partner lookup, so nothing leaks (doc 05 §11.4).
  4. `mergePolicyholders` (staff): both rows belong to `partnerId`; policies of `mergeId` are re-pointed to `keepId` through POL-02's `repointPolicyholder` *(confirm: the merge tool is "optional" in doc 04 §2.1; the call direction would make POL-01 depend on POL-02, so the re-point statement is run by POL-02 and this function only anonymises and marks the merged row)*.
  5. `Anonymiser`: replace values in place, `mobile_number → 'anonymised:<policyholder_id>'`, set `anonymised_at`; the row and its FK targets stay. Triggered for a policyholder on a verified erasure request once no retention rule holds the record.
  6. RLS: own `partner_id` for partners (read; write only where booking is allowed), all for staff, none for agents and customers.
- **Errors:** `validation_failed`, `not_found`, `forbidden`.
- **Tests:** two concurrent `findOrCreate` with one mobile create one row; partner A cannot read or collide with partner B's policyholder; anonymised row keeps its policies and no longer matches a search by mobile.

---

## POL-02 `booking` — book, edit, cancel and endorse policies

**HLD:**

- **Purpose:** The MIS entry: one policy with its motor details and documents, owned by one partner, and the corrections that follow.
- **Owns:** `policies.policies`, `policies.motor`; function `policies.policy_number_taken_elsewhere()`; the policy-owned rows of `platform.documents` (through AP-10).
- **Public interface:**
  - Services: `bookPolicy`, `getPolicy`, `listPolicies`, `editPolicy`, `cancelPolicy`, `endorsePolicy`, `getCommissionInputs`, `validateBooking` (dry run, used by POL-03).
  - Routes: `GET /policies` (operations, finance; partner scoped), `POST /policies` (operations; partner own if enabled; `Idempotency-Key`), `GET/PATCH /policies/{id}`, `POST /policies/{id}/cancel`, `POST /policies/{id}/endorse` (operations), `GET/POST /policies/{id}/documents`.
  - Events published: `PolicyBooked`, `PolicyEdited`, `PolicyCancelled`. Handled: `DocumentScanned`.
  - Ports implemented: `DocumentOwnerPolicy` for owner kind `policy`.
- **Depends on:** POL-01, PRT-01, CAT-01, QUO-02, AP-10, AP-16, base · **Used by:** POL-03, POL-05, COM-04, RPT-01 (read view)
- **Requirements:** FR-M1 to FR-M5, FR-M7, FR-Q6, OQ-17, OQ-21, OQ-22, OQ-27, OQ-37, OQ-40, S6, S20 · **Phase:** P5

**LLD:**

- **Files:** `policies/booking/{index.ts, service.ts, rules.ts, repository.ts, events.ts, documents-policy.ts, routes.ts, schemas.ts}`

```ts
type Lob = "motor" | "health" | "non_motor";
type CoverType = "comprehensive" | "liability_only" | "own_damage_only";
interface MotorInput { coverType: CoverType; vehicleClassCode: string; vehicleSubtype?: string; fuelType: string;
  vehicleRegistrationNumber: string; vehicleMake: string; vehicleModel: string; seatCount: number; engineCapacityCc?: number;
  ownDamagePremiumAmount: Money; thirdPartyPremiumAmount: Money }
interface BookingInput { partnerId?: string; insurerId: string; insurerPolicyNumber: string; lineOfBusiness: Lob; product?: string;
  netPremiumAmount: Money; paymentType: "online" | "cut_and_pay"; policyStartOn: string; policyEndOn: string; issuedOn?: string;
  sumInsuredAmount?: Money; sourceQuoteId?: string; policyholder: PolicyholderInput; motor?: MotorInput; documentIds?: string[] }
bookPolicy(tx, actor: Principal, input: BookingInput): Promise<Policy>
editPolicy(tx, actor, policyId, patch: Partial<BookingInput>): Promise<Policy>
cancelPolicy(tx, actor, policyId, cancelledOn: string, reason: string): Promise<Policy>
endorsePolicy(tx, actor, policyId, effectiveOn: string, patch: Partial<BookingInput>, reason: string): Promise<Policy>
getCommissionInputs(tx, policyId): Promise<CommissionInputs>   // partner, insurer, lob, motor attributes, bases, reporting_on, payment_type
```

- **Behaviour:**
  1. Partner of the booking: for a partner actor it is the session's `partner_id` and any posted value is ignored; staff must supply it. `PRT-01.assertCanBook` runs first.
  2. Field rules (doc 04 §2.2), checked in `rules.ts` and again by the database: LOB and product pair valid; insurer exists and serves the LOB (CAT-01); `insurer_policy_number` stored `upper(btrim())`; `net_premium_amount ≥ 0`, excluding GST; `policy_end_on > policy_start_on`; `payment_type = 'cut_and_pay'` only when the global setting is on (off by default, OQ-40) and the partner is eligible, else `validation_failed`.
  3. Motor rules: class is one of the nine slugs; `own_damage_only` only for `two-wheeler` and `private-car`; subtype and fuel valid for the class; registration number upper-cased, spaces stripped, then `^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$` or the Bharat series `^\d{2}BH\d{4}[A-Z]{1,2}$`; `liability_only ⇒ OD = 0`; `own_damage_only ⇒ TP = 0`; `OD + TP = net_premium_amount` (CHECKs plus the deferred constraint trigger). Health and non-motor carry `product` and `sum_insured_amount` only.
  4. Duplicate numbers: the same partner's duplicate hits `UNIQUE(partner_id, insurer_id, insurer_policy_number)` and returns `duplicate_policy_number` (409). A number held by **another** partner: `policies.policy_number_taken_elsewhere(insurer, number, partner)` is true ⇒ refuse with the generic `booking_rejected` (422, no cause), write an audit entry `policy_number_cross_partner` for operations. A race between two partners can still create a cross-partner duplicate; RPT-01's duplicate report catches it.
  5. `bookPolicy` is one transaction: `POL-01.findOrCreate` → insert `policies.policies` (status `booked`; `reporting_on` is generated `coalesce(issued_on, policy_start_on)`) → insert `policies.motor` for motor → attach the uploaded documents (`AP-10.attach`, types `current_policy`, `prior_policy`, `rc`, `vehicle_photo`; `rc` and `vehicle_photo` motor only) → audit → publish `PolicyBooked {policyId, partnerId}`. Idempotency: a repeated `Idempotency-Key` returns the first result (AP-05).
  6. `sourceQuoteId` (conversion, FR-Q6): the quote must be visible to the actor under the quote's own RLS (QUO-02 `getQuote`); if the quote is older than `quote_validity_days` the booking still proceeds because premiums are typed from the issued policy, and the response carries a warning. Conversion is allowed only when the global setting and the partner switch allow it.
  7. `editPolicy` (operations; a partner cannot edit): mutates the row; audit holds before/after for non-PII fields and field names only for PII. If any commission input changed (partner, insurer, LOB, any motor matching attribute, OD/TP/net, `reporting_on`, `payment_type`) publish `PolicyEdited {policyId, changedFields}`; otherwise publish nothing.
  8. `cancelPolicy`: `booked → cancelled` only; sets `cancelled_on`; publishes `PolicyCancelled {policyId, cancelledOn}`. A cancelled policy cannot be edited or re-booked; the number stays taken.
  9. `endorsePolicy` = `editPolicy` plus `effective_on` and reason in `audit_log.metadata` (there is no endorsement table *(confirm)*); publishes `PolicyEdited` with `endorsement: true`.
  10. `DocumentScanned` handler: a failed scan on a policy document alerts operations; the booking stays.
  11. RLS: partner reads own policies and writes only where booking is allowed (`WITH CHECK partner_id = own`); composite FK `(partner_id, policyholder_id)` keeps the policyholder on the same partner.
- **Errors:** `validation_failed`, `booking_not_allowed` (403), `duplicate_policy_number` (409), `booking_rejected` (422), `invalid_transition` (409), `not_found`.
- **Tests:** partner posting another `partner_id` books for self (S6); cross-partner number gives the same body as any generic rejection (S20); OD+TP≠net refused by app and by the database; `liability_only` with OD refused; Bharat-series number accepted; SAOD on a commercial class refused; `cut_and_pay` refused while the setting is off; edit of a non-commission field publishes no event; cancel twice refused; policy keyed at 23:30 IST reports on that IST date.

---

## POL-03 `policy-import` — bulk import with dry run and row report

**HLD:**

- **Purpose:** Load many policies from an insurer MIS file through the same rules as a single booking.
- **Owns:** no table. The uploaded file and the result report are `platform.documents`-free job artefacts in object storage reached through AP-10's storage handle *(confirm: doc 05 §9 has no document owner for import files; they are job attachments, deleted after 30 days)*; job state is the pg-boss job.
- **Public interface:**
  - Routes: `POST /policies/import` (operations; multipart CSV/XLSX, `?dry_run=true|false`) → `202 {job_id}`; `GET /import-jobs/{id}` → state, counts, link to the row report.
  - Job: `policies.import`.
- **Depends on:** POL-02, CAT-01, AP-08, AP-10, AP-17 · **Used by:** WEB-08 (`import-job` card)
- **Requirements:** FR-M6, OQ-37 · **Phase:** P5

**LLD:**

- **Files:** `policies/policy-import/{index.ts, routes.ts, job.ts, mapping.ts, report.ts, schemas.ts}`

```ts
interface ImportJobData { fileKey: string; dryRun: boolean; requestedByUserId: string; mappingVersion: string }
interface ImportResult { total: number; ok: number; failed: number; warnings: number; reportKey: string }
interface RowError { row: number; field?: string; code: string; message: string }
mapRow(raw: Record<string, string>, aliases: AliasTable): BookingInput | RowError[]
```

- **Behaviour:**
  1. Upload: the file is read into rows in the request (5 MB, 5,000 rows, CSV or XLSX) and not kept, so there is nothing to scan; the rows wait as a private object until the job is done and the queue carries an id only. An unknown or missing column refuses the file.
  2. `mapping.ts`: column headers and values are mapped by an alias table (vehicle class aliases of `reference-lists.md` §1 such as `2w`, `gcv`, `school-bus`; insurer aliases and slugs from CAT-01; package labels COMP/SATP/SAOD; fuel labels). An unknown alias is a row error, never a guess.
  3. The job streams rows (AP-17). Each row runs `POL-02.validateBooking`; in a real run each valid row is booked in **its own transaction** through `POL-02.bookPolicy` as the `system` actor on behalf of the requesting operations user (recorded as `created_by_user_id`), so one bad row never rolls back the file and each booking publishes its own `PolicyBooked`.
  4. A dry run makes each booking and rolls it back, so it meets every rule and constraint of a real run and writes nothing.
  5. Re-running a file is safe: rows already booked fail as `duplicate_policy_number` and are listed as "already present".
  6. Row report (CSV): row number, field, code, message; a cross-partner number is reported to operations in clear (staff may see it), unlike the partner-facing API.
  7. Limits: 5 MB upload cap *(confirm: doc 06 §11 gives one cap for all uploads; large insurer files may need a higher one)*; progress written to the job every 200 rows for `GET /import-jobs/{id}`.
  8. A job that dies is retried by AP-08 from the start; rule 5 makes that idempotent.
- **Errors:** `validation_failed` (bad file type, missing required column), `not_found` (job), row codes are POL-02's.
- **Tests:** dry run writes nothing; mixed file books the good rows and reports the bad; re-run books nothing new; alias mapping table; a retried job does not double-book.

---

## POL-04 `policy-extraction` — policy PDF to booking draft (AI-1)

**As built (2026-12-25), replacing what differs below.** Off by default; it waits only for an approved provider (OQ-47) to switch on.
- The file is read by a sidecar, not an npm dependency: `pdfprep` (`deploy/pdfprep`, doc 20 §4), a Python standard-library server on a pinned Debian 13 slim image (`13.8-slim`) with poppler-utils (`pdftotext`, `pdftoppm`; GPL) and tesseract-ocr with English data (Apache-2.0), each run as its own process; never MuPDF (AGPL). `POST /extract` (PDF, PNG or JPEG, at most 5 MB) answers `{pages: [{text}]}`: `pdftotext` per page, `pdftoppm` and `tesseract` for a page without text; at most 30 pages and 60 s per file, a memory and CPU limit per tool. It runs on an internal network with the worker only, read-only, without privileges. It only extracts: it masks nothing and calls no model. AP-01 `PDFPREP_ADDRESS` (optional, as `CLAMD_ADDRESS`); AP-10's client (`platform/documents/pdfprep.ts`) caps the file, the reply (2 MB) and the call (90 s).
- AP-19's `prepareDocument` gate is POL-04's (`extract.ts`, wired in AP-00 `wiring/extraction.ts`): for this unit's purpose and with both flags on, it sends the stored file to the sidecar, masks each page in our code (`masking.ts`: Aadhaar with the Verhoeff check, PAN, IFSC, bank accounts by their label, nominee details by line) and returns text parts only (`Page N:` and the masked text). A failed read or masking throws, so AP-19 sends nothing. The file and page images never reach the model. AP-19 sends the gate's text parts as they are, without its generic patterns (which would take the policy number and the mobile), so POL-04's masking is the authority; calls outside the gate are masked as before. It takes `previews: false`, so the call is logged without the prompt and output previews.
- Gates: the `extraction` module (installed by migration 0056, off until enabled), AP-11 `features.flags.ai_features` and `ai.policy_extraction` (0056, off), an AP-19 driver and `PDFPREP_ADDRESS`; else `403 feature_disabled`. A partner needs booking enabled for it (PRT-01 `assertCanBook`).
- Routes: `POST /extract/policy {document_id}` takes a policy's own `current_policy` or `prior_policy` file the caller may read (AP-10 `find`), scanned clean, else `409 document_not_scanned`; another document `422`. `GET /extract/policy/{id}` answers the requester alone. Behaviour 8: AP-08 is listed for this unit in doc 14 §3.5, so the route enqueues the job `policies.extract` (one retry, for our own faults only; an upstream failure is stored as `502 extraction_failed`) and the scan-complete hook is not used *(confirm)*. The job reads the bytes through AP-10 `readScanned` (audited `document.read`), the draft is kept as a private object for 24 hours (`policies.extract-cleanup`).
- The model is asked for 17 fields as written with their page; each is checked on its own (`draft-schema.ts`) and dropped with a warning naming the field, never the value; a value holding an identifier is dropped; members not asked for are stripped. Confidence is a 2-dp string (`"0.90"`), never a JSON number. A whole answer that fails its schema gives an empty draft with a warning. Audit rows `policy.extraction_requested` and `policy.extracted` and the log lines hold counts only. OQ-94.
- Not built: the eval set of synthetic policies and its accuracy threshold; the WEB-08 entry point (a card action on a policy file).

**HLD:**

- **Purpose:** Read an insurer policy PDF or image and return a prefilled booking **draft** for a person to confirm. It books nothing.
- **Owns:** no table.
- **Public interface:**
  - Route: `POST /extract/policy` (operations; partner own if booking enabled) → `202 {job_id}`; the result is read with `GET /import-jobs/{id}` *(confirm: doc 06 names no result route for extraction; the job resource is reused)*.
  - Service: `extractDraft`.
- **Depends on:** AP-08, AP-10, AP-19, CAT-01, base · **Used by:** WEB-08
- **Requirements:** AI-1 (doc 12 §5, doc 13 §9), OQ-47 · **Phase:** P5

**LLD:**

- **Files:** `policies/policy-extraction/{index.ts, routes.ts, extract.ts, prompt.ts, draft-schema.ts, masking.ts}`

```ts
interface DraftField<T> { value?: T; confidence: number; sourcePage?: number }
interface BookingDraft { insurerSlug: DraftField<string>; insurerPolicyNumber: DraftField<string>; lineOfBusiness: DraftField<Lob>;
  policyStartOn: DraftField<string>; policyEndOn: DraftField<string>; issuedOn: DraftField<string>;
  netPremiumAmount: DraftField<string>; ownDamagePremiumAmount: DraftField<string>; thirdPartyPremiumAmount: DraftField<string>;
  motor?: { coverType: DraftField<CoverType>; vehicleClassCode: DraftField<string>; fuelType: DraftField<string>;
            vehicleRegistrationNumber: DraftField<string>; vehicleMake: DraftField<string>; vehicleModel: DraftField<string> };
  policyholder: { fullName: DraftField<string>; mobileNumber: DraftField<string> }; warnings: string[] }
extractDraft(tx, actor, documentId: string): Promise<BookingDraft>
```

- **Behaviour:**
  1. Gated by the feature flag `ai.policy_extraction` in `platform.settings`, **off by default** until counsel approves processing for the configured provider and location, including local inference (OQ-47); off ⇒ `feature_disabled`.
  2. Input is a scanned, clean document already stored through AP-10; the caller must be allowed to read it (`DocumentOwnerPolicy`).
  3. Mask identifiers locally before dispatch. Reject failed masking. The model call goes through AP-19 only (model tier, limits, logging without PII). The response is requested as structured output matching `draft-schema.ts`; anything that does not validate is dropped field by field, never repaired by a second guess.
  4. Masking: identifiers the booking does not need (Aadhaar, PAN, bank, nominee details) are not requested and, if returned, are discarded before the draft leaves the unit. Prompts and outputs are logged without field values.
  5. Normalisation after the model: insurer name → slug through CAT-01 aliases; class and fuel labels → codes; dates → `YYYY-MM-DD`; amounts → 2-dp strings. A value that does not map keeps `value` undefined with a warning.
  6. Consistency hints only: `OD + TP ≠ net` adds a warning; the draft is never "fixed". Every booking rule runs later in `POL-02.bookPolicy` when the user submits.
  7. Nothing is persisted: the draft lives in the job result until it expires. No money figure from the model reaches a ledger without a person confirming it and POL-02 validating it.
  8. Runs as a background job *(the catalogue of doc 14 §3.5 lists no direct `AP-08` dependency for this unit although doc 06 returns a `job_id`; the job is enqueued through AP-10's scan-complete hook or `AP-08` is added to the catalogue — confirm)*.
- **Errors:** `feature_disabled` (403), `document_not_scanned` (409), `extraction_failed` (502, upstream), `forbidden`, `not_found`.
- **Tests:** flag off refuses; schema-invalid model output yields an empty field with a warning, never a crash; unknown insurer left empty; identifiers stripped; the eval set of synthetic policies meets the agreed field accuracy *(threshold to confirm)*; no call path from this unit to POL-02 writes.

---

## POL-05 `renewals` — due list and reminder schedule

**As built (2026-12-22), replacing what differs below.**
- The state of a renewal (`due`, `quoted`, `renewed`, `lost`) comes from one view, `policies.renewal_states`; the list, the reminders and the report `renewals-due` read it. A policy is renewed by the booked policy that names it in `renewal_of_policy_id` (one at a time, same partner, later start), or, for policies without that link such as imported ones, by a later policy of the partner for the same vehicle starting 60 days before to 90 days after the end. A cancelled renewal opens it again.
- `policies.renewals` holds the decisions: the latest quote, or the reason and note when the customer does not renew (`price`, `other_agent`, `insurer_direct`, `vehicle_sold`, `not_reachable`, `other` with a note).
- Routes: `GET /renewals` (by end date; without dates, 30 days back to 60 ahead), `GET /renewals/totals`, `GET /renewals/{id}`, `POST /renewals/{id}/quote`, `/lost`, `/reopen`. Module `renewals`; staff read all, operations decide, a partner has its own.
- Cards: `renewal-list` in the board and the desk, `renewal-ref` holding the `quote` and `policy-ref` made for it (doc 19 WEB-08). Reminders skip what is renewed or lost.

**HLD:**

- **Purpose:** Show which policies end soon and send the configured reminders.
- **Owns:** no table (reminders are scheduled jobs keyed by policy and offset).
- **Public interface:**
  - Service: `listDue(tx, actor, {withinDays, partnerId?})`.
  - Route: `GET /policies?end_from&end_to` is POL-02's; the due list is exposed as `GET /dashboard/renewals-due` *(confirm route name; doc 06 §8 lists `/dashboard/*` only generically)*.
  - Events handled: `PolicyBooked`, `PolicyCancelled`, `PolicyEdited` (end date changed).
  - Jobs: `renewals.remind`.
- **Depends on:** POL-02, AP-08, AP-11, AP-13 · **Used by:** RPT-01 (metric "renewals due"), WEB-07, WEB-08
- **Requirements:** FR-M9, OQ-25 · **Phase:** P6

**LLD:**

- **Files:** `policies/renewals/{index.ts, service.ts, handlers.ts, job.ts}`

```ts
interface ReminderSettings { enabled: boolean; offsetsDays: number[]; channels: ("email" | "sms" | "whatsapp" | "in_app")[] }  // default offsets 45,30,15,7
onPolicyBooked(evt: { eventId: string; policyId: string }): Promise<void>
onPolicyCancelled(evt: { eventId: string; policyId: string }): Promise<void>
listDue(tx, actor, q: { withinDays: number; partnerId?: string }): Promise<DuePolicy[]>
```

- **Behaviour:**
  1. Settings come from `platform.settings` (`renewals.reminders`): enabled flag, offsets (default 45/30/15/7 days before `policy_end_on`), channels.
  *Built (2026-12-22): one job a day, `renewals.remind` at 09:00 IST, looks up the booked policies whose end date is exactly an offset away and queues their messages in the same transaction. It replaces rules 2, 3 and 7: nothing is scheduled per policy, so edits, cancellations and changed offsets need no rescheduling.*
  *Built (2026-12-24): a reminder day on which no worker ran is made up for: the job also takes a policy whose latest reminder day passed up to three days ago (never after its end date), and skips one reminded since the start (IST) of that day, so each day reminds once whether it ran on time or late (OQ-78).*

  2. `onPolicyBooked`: for each offset whose send date (IST) is in the future, schedule `renewals.remind` with the singleton key `renewal:<policyId>:<offset>` (AP-08), so a redelivered event schedules nothing twice.
  3. `onPolicyEdited` with a changed end date and `onPolicyCancelled`: cancel the keyed jobs; the edit case then reschedules.
  4. Job `renewals.remind`: reloads the policy; sends only if it is still `booked`, the end date still matches the key and reminders are enabled; the recipient is the partner (AP-13), never the policyholder directly in v1 *(confirm)*. The message carries policy number, insurer and end date, no premium.
  5. `listDue`: policies with `status = 'booked'` and `policy_end_on` between today (IST) and today + N, scoped by RLS; a multi-year TP policy is due on its `policy_end_on`, whatever the OD term.
  6. A policy whose renewal was booked is not detected (no link between policies) *(confirm: suppression would need a `renewed_by_policy_id`, not in doc 05)*.
  7. Changing the offsets in settings affects policies booked afterwards; a nightly sweep reschedules open policies *(confirm)*.
- **Errors:** none of its own beyond `forbidden`, `not_found`.
- **Tests:** redelivered `PolicyBooked` schedules once; cancel removes all keyed jobs; reminder skipped for a cancelled policy; IST date boundary; partner sees only own due list.

---

## COM-01 `tax-rates` — effective-dated TDS and commission-GST rows

**HLD:**

- **Purpose:** Hold every statutory rate, section and threshold for commission as data, so no such value is in code.
- **Owns:** `commission.tax_rates`.
- **Public interface:**
  - Services: `findTdsRate`, `findGstRate`, `sectionExists`, `listRates`, `addRate`, `closeRate`.
  - Routes: managed under `GET/POST /settings/tax-rates` (finance propose, super_admin; step-up) *(confirm: doc 06 has no route for this table; doc 09 §3 says the rows are supplied by the tax adviser)*.
- **Depends on:** base · **Used by:** PRT-03, COM-03
- **Requirements:** FR-F3, FR-F4, OQ-18, OQ-19, OQ-41, ADR-04 · **Phase:** P6

**LLD:**

- **Files:** `commission/tax-rates/{index.ts, service.ts, repository.ts, routes.ts, schemas.ts}`

```ts
interface TaxRate { taxRateId: string; taxKind: "tds" | "commission_gst"; taxSection: string; taxCategory: string; gstComponent: "cgst" | "sgst" | "igst" | "-";
  panStatus: "valid" | "invalid" | "missing" | "-"; validFrom: string; validTo?: string;
  ratePercent: Percent; annualThresholdAmount?: Money; isCatchUpOnCrossing: boolean }
findTdsRate(tx, q: { section: string; category: TaxCategory; panStatus: PanStatus; on: string }): Promise<TaxRate | undefined>
findGstRate(tx, q: { component: "cgst" | "sgst" | "igst"; on: string }): Promise<TaxRate | undefined>
```

- **Behaviour:**
  1. Key `(tax_kind, tax_section, tax_category, pan_status, gst_component)` with `EXCLUDE … valid_during WITH &&`: one row per key per date. Lookup is `valid_during @> :on`; **no row is an error at the caller, never a zero rate**.
  2. TDS rows: `tax_section` is free text chosen by the tax adviser (for example the 2025 Act provision from 2026-04-01 and the 1961 Act section before); `pan_status` rows `invalid` and `missing` carry the higher rate; `annual_threshold_amount` is the per-payee, per-tax-year aggregate; `gst_component` is `-` and `is_catch_up_on_threshold` defaults to true (M-13).
  3. Commission-GST rows use `gst_component` for `cgst`, `sgst` or `igst`. Use a single canonical key for irrelevant dimensions (`tax_section`, `tax_category`, `pan_status` set to `-`). M-13 must allow this category for GST only. Set `is_catch_up_on_threshold` to false for GST. Map the SQL flag to `isCatchUpOnCrossing` in the domain.
  4. Rows are immutable versions: a change closes the open row at the new start date and inserts a new row, with maker ≠ checker by route policy and step-up.
  5. Nothing is seeded (doc 09 §3). The values listed in doc 04 §4 as "to be confirmed" are entered only after the CA signs them off; until then posting a commission entry fails loudly with `tax_rate_missing`.
  6. `sectionExists(section, on)` supports PRT-03's validation.
- **Errors:** `validation_failed`, `rate_overlap` (409), `forbidden`, `step_up_required`.
- **Tests:** overlap impossible; boundary dates half-open; lookup miss returns `undefined` and the caller errors; a rate with an empty percent is rejected at entry (mis-rules §4).

---

## COM-02 `rules` — commission rule versions, approval and the resolver

**HLD:**

- **Purpose:** Hold commission rules as immutable effective-dated versions and answer "which rule applies to this policy".
- **Owns:** `commission.rules`.
- **Public interface:**
  - Services: `createRuleVersion`, `approveRule`, `listRules`, `resolve`, `resolveDryRun`.
  - Routes: `GET/POST /commission-rules` (finance, operations propose), `POST /commission-rules/{id}/approve` (finance, ≠ creator, step-up `rule_approve`), `POST /commission-rules/resolve` (operations; dry run).
  - Events published: `CommissionRuleChanged` (audit only; no automatic recompute).
  - Ports: registers step-up action `rule_approve` (IAM-09).
- **Depends on:** PRT-01, CAT-01, IAM-09, base · **Used by:** COM-04
- **Requirements:** FR-F1, OQ-16, OQ-37, OQ-44, S14 · **Phase:** P6

**LLD:**

- **Files:** `commission/rules/{index.ts, service.ts, resolver.ts, repository.ts, routes.ts, schemas.ts}`

```ts
interface RuleInput { ruleSeriesId?: string; validFrom: string; partnerId?: string; partnerType?: PartnerType; insurerId?: string;
  lineOfBusiness: Lob; vehicleClassCode?: string; vehicleSubtype?: string; fuelType?: string; coverType?: CoverType;
  engineCapacityCcRange?: [number, number | null]; seatCountRange?: [number, number | null]; vehicleMake?: string;
  commissionBasis: "own_damage_third_party" | "net_premium"; ownDamageCommissionPercent: Percent;
  thirdPartyCommissionPercent: Percent; netPremiumCommissionPercent: Percent; flatCommissionAmount: Money; priority?: number }
type Resolution =
  | { kind: "rule"; rule: Rule; scopeRank: number; specificityCount: number }
  | { kind: "no_rule"; reason: "no_match" | "not_authorised" }
  | { kind: "tie"; rules: [Rule, Rule] };
resolve(tx, inputs: CommissionInputs): Promise<Resolution>
```

- **Behaviour:**
  1. A rule is for a partner **or** a partner type, never both; every other dimension is nullable, NULL meaning "any". `own_damage_third_party` only for motor with net % = 0; `net_premium` with OD % = TP % = 0; percentages 0–100 with 3 decimals kept; flat ≥ 0 and additive.
  2. Dimension validity per class (mis-rules §3.2) is checked in the app: a dimension that does not apply to the class must be NULL.
  3. Versions: `createRuleVersion` with a `ruleSeriesId` proposes a version and leaves the approved one in force; `approveRule` closes that one at `validFrom` (migration 0036: only approved versions may not overlap); without one it starts a series. Overlap inside a series is impossible (`ex_rules_series_no_overlap`). Rows are never updated except the close and the approval columns.
  4. Approval: `approved_by_user_id <> created_by_user_id` (CHECK), step-up `rule_approve` within the policy window; a rule counts only once approved. Publishes `CommissionRuleChanged {ruleId, seriesId}`.
  5. Authority gate (OQ-44), asked when a commission is first earned, with the licence date checked at that moment, and not again when a live accrual is corrected: `resolve` first reads `PRT-01.getCommissionFacts`; a partner not authorised to solicit yields `{kind: "no_rule", reason: "not_authorised"}` without looking at rules.
  6. Resolver query, one statement (date = the policy's `policy_start_on`, doc 04 §3.3):

     ```sql
     select * from commission.rules
     where approved_at is not null and valid_during @> :date and line_of_business = :lob
       and (partner_id = :partner or (partner_id is null and (partner_type is null or partner_type = :ptype)))
       and (insurer_id is null or insurer_id = :insurer)
       and (vehicle_class_code is null or vehicle_class_code = :class)
       and (vehicle_subtype is null or vehicle_subtype = :subtype)
       and (fuel_type is null or fuel_type = :fuel)
       and (cover_type is null or cover_type = :cover)
       and (engine_capacity_cc_range is null or engine_capacity_cc_range @> :cc)
       and (seat_count_range is null or seat_count_range @> :seats)
       and (vehicle_make is null or vehicle_make = :make)
     order by scope_rank desc, specificity_count desc, priority desc, rule_id desc limit 2
     ```

     A policy attribute that is NULL (for example `engine_capacity_cc`) matches only rules whose dimension is NULL.
  7. Outcome: no row → `no_rule/no_match`; two rows equal on `scope_rank`, `specificity_count` and `priority` → `tie` (a configuration error, never summed); otherwise the first row.
  8. Range edges (mis-rules §3.2): "up to 1000" is stored `[0,1001)` so that exactly 1000 belongs to the lower range; "up to 10 seats" is `[0,11)` *(confirm)*.
  9. `resolveDryRun({policyId} | attrs)` returns the resolution plus the candidate list with their ranks; it writes nothing.
- **Errors:** `validation_failed`, `rule_overlap` (409), `maker_is_checker` (409), `step_up_required`, `rule_tie` (409, dry run and at posting).
- **Tests:** most specific wins across scope, specificity, priority; partner-type rule beats default, partner rule beats both; tie detected; NULL insurer matches any; boundaries of `valid_during` and of cc/seat ranges; 12.5% stored as 12.500; approval by the creator refused; unauthorised partner resolves to `not_authorised`.

---

## COM-03 `tax-calc` — pure commission, TDS and GST calculators

**HLD:**

- **Purpose:** All commission arithmetic as pure functions over values, so it is tested without a database.
- **Owns:** no table.
- **Public interface:** `computeCommission`, `computeTds`, `computeGst`, `computePayable`, `selectTdsRate`; one impure helper `loadRates` that reads COM-01 in the caller's transaction.
- **Depends on:** COM-01, CC-01 · **Used by:** COM-04
- **Requirements:** FR-F2, FR-F3, FR-F4, OQ-17, OQ-18, OQ-19, OQ-35, OQ-41 · **Phase:** P6

**LLD:**

- **Files:** `commission/tax-calc/{index.ts, commission.ts, tds.ts, gst.ts, payable.ts, load-rates.ts}` (all but `load-rates.ts` import only `CC-01` and types)

```ts
computeCommission(rule: RulePercents, bases: { lob: Lob; ownDamage: Money; thirdParty: Money; netPremium: Money }): Money
interface TdsInput { commissionAmount: Money; cumulativeBefore: Money; tdsDeductedSoFar: Money;
  rate: { section: string; ratePercent: Percent; thresholdAmount?: Money; catchUpOnCrossing: boolean };
  certificate?: { ratePercent: Percent; remainingLimit: Money } }
interface TdsResult { section: string; ratePercent: Percent; baseAmount: Money; tdsAmount: Money; usedCertificate: boolean }
computeTds(i: TdsInput): TdsResult
computeGst(i: { commissionAmount: Money; isGstRegistered: boolean; partnerStateCode: string; companyStateCode: string;
  rates: { cgst: Percent; sgst: Percent; igst: Percent } }): { cgst: Money; sgst: Money; igst: Money }
computePayable(c: Money, g: { cgst: Money; sgst: Money; igst: Money }, tds: Money): Money   // c + cgst + sgst + igst − tds
```

- **Behaviour:**
  1. `computeCommission` (doc 04 §3.4): motor with basis `own_damage_third_party` → `OD × od% + TP × tp%`; basis `net_premium` (any LOB) → `net × net%` on the **total net premium**; plus `flat_commission_amount`; rounded HALF_UP to 2 dp once, at the end. Worked check: OD 1500, TP 3200, 10% and 15% → 630.00; net 4700 at 20% → 940.00.
  2. `selectTdsRate`: if a certificate is valid on `posted_on` and its remaining limit is > 0, the certificate rate applies; else the COM-01 row for (section, category, PAN status) valid on `posted_on`, where `invalid` and `missing` select the no-PAN row.
  3. `computeTds`, base = `commission_amount` (excl. GST, incl. flat). With `after = cumulativeBefore + commissionAmount` and threshold `T` (absent ⇒ treated as 0):
     - `after ≤ T` → TDS 0;
     - `cumulativeBefore ≤ T < after` (this entry crosses) → if `catchUpOnCrossing`: `max(0, after × rate − tdsDeductedSoFar)`, else `commissionAmount × rate`;
     - `cumulativeBefore > T` → `commissionAmount × rate`. The catch-up is never re-applied after the crossing entry, unless that entry was reversed and the year is still above `T`: then the next posting catches up in its place.
     Rounded HALF_UP to 2 dp *(confirm: statutory rounding of TDS to the rupee is left to the CA; the spec stores 2 dp)*.
  4. Certificate with a limit smaller than this entry's base: the specs do not say how to split; the whole entry takes the certificate rate if any limit remains *(confirm with CA)*.
  5. Negative entries: a `reversal` does not call `computeTds`; COM-04 copies the original entry's TDS with the sign reversed. An `adjustment` is taxed by the same three cases on its signed amount when positive and carries TDS 0 when negative *(confirm with CA)*.
  6. `computeGst`: not registered → all zero. Registered and `partnerStateCode = companyStateCode` → CGST and SGST each on the commission amount at their rows; otherwise IGST. Each component rounded HALF_UP to 2 dp. Reverse charge is not computed here: when `is_reverse_charge` is set in settings the GST columns are zero on the entry *(confirm with CA, OQ-19, OQ-43)*.
  7. `computePayable` is the identity the database CHECK enforces.
  8. No function reads the clock, settings or the database; the dates that select rates are the caller's `posted_on`.
- **Errors:** thrown as typed errors for the caller to map: `tax_rate_missing`, `gst_rate_missing`.
- **Tests:** the worked example; decimal percent kept; the three threshold cases with and without catch-up; exactly-at-threshold is "not crossed"; crossing then later rate change affects later entries only; certificate rate; no-PAN row for `invalid`; intra- vs inter-state split; unregistered zero; payable identity for random inputs (property test); no floats anywhere (type-level).

---

## COM-04 `entries` — the signed, append-only commission ledger

**HLD:**

- **Purpose:** Turn policy events into immutable commission entries (snapshot of rule, bases, commission, GST, TDS, payable) and serve the ledger.
- **Owns:** `commission.entries`.
- **Public interface:**
  - Services: `postAccrualForPolicy`, `reverseEntry`, `recomputeEntry`, `postAdjustment`, `listEntries`, `unbatchedEntries`, `sumForStatement`.
  - Routes: `GET /commission-entries` (finance; partner own), `POST /commission-entries/{id}/recompute` (finance), `POST /commission-entries/adjustments` (finance).
  - Events handled: `PolicyBooked`, `PolicyEdited`, `PolicyCancelled`, `PayoutReversed`. Published: `CommissionComputed`.
- **Depends on:** COM-02, COM-03, PRT-03, POL-02, AP-11, AP-16, base · **Used by:** COM-05, COM-06, RPT-01 (read view)
- **Requirements:** FR-F2, FR-F6, FR-F10, OQ-21, OQ-35, OQ-41, ADR-07 · **Phase:** P6

**LLD:**

- **Files:** `commission/entries/{index.ts, service.ts, handlers.ts, posting.ts, repository.ts, routes.ts, schemas.ts}`

```ts
type EntryKind = "accrual" | "no_rule" | "reversal" | "adjustment";
type DerivedState = "unbatched" | "in_batch" | "paid" | "reversed";
interface Entry { entryId: string; partnerId: string; policyId?: string; entryKind: EntryKind; reversedEntryId?: string; ruleId?: string;
  settlementMethod: "payout" | "cut_and_pay"; commissionPeriodOn: string; financialYear: string; postedOn: string; taxYear: string;
  ownDamageBaseAmount: Money; thirdPartyBaseAmount: Money; netPremiumBaseAmount: Money; commissionAmount: Money;
  cgstAmount: Money; sgstAmount: Money; igstAmount: Money; tdsSection?: string; tdsRatePercent: Percent; tdsBaseAmount: Money;
  tdsAmount: Money; tdsCumulativeBeforeAmount: Money; payableAmount: Money; entryReason?: string }
onPolicyBooked(evt: { eventId: string; policyId: string }): Promise<void>
onPolicyEdited(evt: { eventId: string; policyId: string; changedFields: string[] }): Promise<void>
onPolicyCancelled(evt: { eventId: string; policyId: string; cancelledOn: string }): Promise<void>
onPayoutReversed(evt: { eventId: string; batchId: string; partnerId: string; amount: string }): Promise<void>
postAdjustment(tx, actor, input: { partnerId: string; amount: Money; reason: string }): Promise<Entry>
```

- **Behaviour:**
  1. **Posting procedure** (`posting.ts`, one transaction per entry):
     1. `posted_on` = today in IST; `tax_year` from it (doc 04 §4; columns pending doc 11 §3 M-1).
     2. Take `pg_advisory_xact_lock(hashtextextended('commission.tds:' || partner_id || ':' || tax_year, 0))` so two postings for one partner and tax year run one after the other *(confirm; without it two concurrent entries read the same cumulative and under-deduct)*.
     3. `inputs = POL-02.getCommissionInputs(policyId)`; `resolution = COM-02.resolve(inputs)`.
     4. `rule` → `commission = COM-03.computeCommission`; `no_rule` → kind `no_rule`, commission 0, no rule id; `tie` → post nothing, raise the alert and leave the event for retry after the configuration is fixed.
     5. `profile = PRT-03.getProfileOn(partner, posted_on)`; missing → fail with `tax_profile_missing` (alert finance; the event is retried).
     6. `cumulativeBefore = SUM(commission_amount)` and `tdsSoFar = SUM(tds_amount)` over prior entries of `(partner_id, tax_year)`, reversals and adjustments included.
     7. GST (company state and reverse-charge setting from AP-11), TDS and payable through COM-03; insert the row; publish `CommissionComputed {entryId, partnerId, kind}`.
  2. `commission_period_on` = the policy's `reporting_on`; `financial_year` is generated from it. `settlement_method` = `cut_and_pay` when the policy's `payment_type` is `cut_and_pay`, else `payout`. Cut-and-pay entries accrue full commission, GST and TDS and count toward the tax-year cumulative but are never batched; their TDS is recovered by offset against later payout batches or flagged as a partner receivable, per the setting (OQ-21, OQ-40).
  *Built (2026-12-23, migration 0045, OQ-72):* each cut-and-pay accrual or reversal posts what it leaves owing to `commission.recoverables` (kept less payable: the TDS of the first accrual of a policy, `unpaid_tds`; on a reversal what the ledger no longer owes, `clawback`; on a later accrual of the same policy the new payable, owed to the partner, `repriced`). A clawback or repriced amount may have either sign (a catch-up entry's TDS can exceed its commission and GST). With `mis.cut_and_pay_config.offset_mode = next_payout` an `adjustment` with reason `cut_and_pay_recovery:<entry>`, no commission and no tax, its amount in the payable alone, takes it off the next payout (`unbatchedEntries` returns it); with `manual` it stays a receivable of the partner until finance records it settled outside the payouts (`settleReceivable`, `POST /commission-recoverables/{id}/settle`; listed by `GET /commission-recoverables`, finance and partner own). Recovery entries count in no tax-year total; the payout document names one "Cut-and-pay recovery" (COM-05) and the statement gives it the kind `cut_and_pay_recovery` (COM-06). Both routes answer the partner code with each amount; the Commission card lists them in its Cut and pay tab, where finance records a receivable paid in another system (WEB-08, OQ-77). `listRecoverables` and `recoverableTotals` serve COM-05 and COM-06; POL-02 asks `cutAndPayExposure` through its port `CutAndPayExposure` and refuses a cut-and-pay booking for a partner missing from `mis.cut_and_pay_partners` or owing its `cap_amount` already. Cut and pay stays switched off (OQ-40).
  3. **Idempotency of handlers** (delivery is at least once): `onPolicyBooked` does nothing if a non-reversed `accrual` or `no_rule` entry already exists for the policy; `reverseEntry` relies on `reversed_entry_id UNIQUE` (a second attempt hits the constraint and is treated as done); `onPayoutReversed` posts its adjustment with `entry_reason = 'payout_reversed:<batchId>'` and skips if one exists. Each handler runs under the per-partner lock, so the check and the insert cannot interleave.
  4. `reverseEntry(entryId)`: inserts kind `reversal` with `reversed_entry_id`, every amount the negative of the original (commission, GST, TDS base and TDS, payable), same `commission_period_on`, `posted_on` = today. Entries are never updated or deleted (grants plus `platform.forbid_mutation()`).
     The posting compares what the ledger should say with what it says and writes only the difference, so a repeated or late event posts nothing. A nightly job `commission.catch-up` goes over the policies booked, changed or cancelled in the last 120 days *(confirm the window)* and repairs what an event missed: no entry yet, a change or cancellation after the last entry, a rule approved after `no_match`. It never re-prices an unchanged policy and never pays one sold without authority. While the module is off nothing is posted.
  5. `onPolicyEdited` / `recomputeEntry`: reverse the policy's live entry, then run the posting procedure for a new accrual. If the live entry is already in a `paid` or `reconciled` batch, the reversal is a negative unbatched entry that the next batch nets off (clawback).
  6. `onPolicyCancelled`: reverse the live entry; no new accrual. Already paid ⇒ the negative entry is carried into the next batch; a partner with no later business shows a receivable on the statement.
  7. `postAdjustment`: finance only, reason required, creator recorded, signed amount, `policy_id` NULL allowed, `settlement_method = 'payout'`.
  8. Derived settlement state (never stored): no `commission.items` row → `unbatched`; item in a `draft`/`approved`/`failed` batch → `in_batch`; batch `paid`/`reconciled` → `paid`; entry has a reversal → `reversed`. `GET /commission-entries` filters on it with joins, plus `kind`, `settlement`, `fy`, period.
  9. `unbatchedEntries(partnerId, periodFrom, periodTo)` returns `settlement_method = 'payout'` entries with no item whose `commission_period_on` is in the period, plus everything older that is still unbatched: leaving out an older accrual would deduct a correction without paying what replaces it. The batch period starts at its oldest entry.
  10. RLS: partner reads own entries; `entry_reason` is not granted to `calc_readonly`.
- **Errors:** `tax_profile_missing` (409), `tax_rate_missing` (409), `rule_tie` (409), `entry_already_reversed` (409), `validation_failed`, `forbidden`.
- **Tests:** redelivered `PolicyBooked` posts one entry; two concurrent postings for one partner give cumulatives that differ by the first amount; a March policy posted in April lands in the new tax year with the old business FY; reversal mirrors every amount; edit after payment produces a negative unbatched entry; `no_rule` has commission 0 and raises the alert; UPDATE and DELETE fail for `calc_app`; partner cannot read another partner's entries; payable CHECK holds for every posted row.

---

## COM-05 `payouts` — payout batches, items, invoice number and snapshot

**As built (2026-12-22), replacing what differs below.** No money moves in calc: the payment is made in another system and calc keeps its reference.
- `draft → approved` by another person, as below; `approved → paid` when finance records the reference and date (`POST /payout-batches/{id}/reference`); `paid → approved` when the reference is cleared with a reason (`POST /payout-batches/{id}/clear-reference`), so that a wrong one can be corrected. Total, approver and invoice stay frozen, the old reference stays in the audit log. Both ask for a step-up.
- Gone: payment mode and typed amount, the full bank account (`getPayoutInstruction`, `getBankForPayout`), the bank file, and the moves `fail`, `retry`, `reconcile`, `reverse` with their event. The states `failed`, `reconciled` and `reversed` stay readable for older rows only.
- A reference is unique per partner (`duplicate_reference`); one used for another partner is saved with a warning.

**HLD:**

- **Purpose:** Settle a partner's unbatched payout entries through a maker-checker batch with a frozen total, an invoice number and an immutable invoice snapshot.
- **Owns:** `commission.batches`, `commission.items`.
- **Public interface:**
  - Services: `createBatch`, `addItems`, `removeItems`, `approveBatch`, `recordPayment`, `markFailed`, `retryBatch`, `reconcileBatch`, `reverseBatch`, `cancelBatch`, `getBatch`, `getPayoutInstruction`.
  - Routes: `GET/POST /payout-batches` (finance), `POST /payout-batches/{id}/approve` (finance ≠ creator; step-up `payout_approve`), `POST /payout-batches/{id}/pay` (finance; step-up), `POST /payout-batches/{id}/reverse`, `/cancel` (finance); `/fail`, `/retry`, `/reconcile` *(confirm routes; doc 06 §7 lists approve, pay, reverse and cancel only)*.
  - Events published: `PayoutBatchApproved`, `PayoutPaid`, `PayoutReversed`.
  - Ports: registers step-up action `payout_approve` (IAM-09).
- **Depends on:** COM-04, PRT-01, PRT-02, PRT-03, AP-11, AP-12, IAM-09, base · **Used by:** COM-06, RPT-01 (read view)
- **Requirements:** FR-F5, FR-F6, FR-F7, OQ-19, OQ-20, OQ-43, S14 · **Phase:** P6

**LLD:**

- **Files:** `commission/payouts/{index.ts, service.ts, state-machine.ts, invoice.ts, repository.ts, routes.ts, schemas.ts}`

```ts
type BatchStatus = "draft" | "approved" | "paid" | "reconciled" | "failed" | "reversed" | "cancelled";
interface InvoiceSnapshot { documentKind: "tax_invoice" | "commission_statement"; invoiceNumber?: string; invoiceDate: string;
  periodStartOn: string; periodEndOn: string;
  supplier: LegalBlock;   // the partner (forward charge)
  recipient: LegalBlock;  // the company, from platform.settings
  sacCode: string; isReverseCharge: boolean; commissionAmount: string;
  cgstAmount: string; sgstAmount: string; igstAmount: string; tdsSection?: string; tdsAmount: string; payableAmount: string;
  bank: { accountMasked: string; ifscCode: string; accountHolderName: string }; lines: InvoiceLine[] }
createBatch(tx, actor, input: { partnerId: string; periodFrom: string; periodTo: string }): Promise<Batch>
approveBatch(tx, actor, batchId: string): Promise<Batch>
recordPayment(tx, actor, batchId, p: { mode: string; utr: string; paidOn: string; paidAmount: Money }): Promise<Batch>
getPayoutInstruction(tx, batchId): Promise<{ partnerCode: string; amount: Money; accountNumber: string; ifscCode: string; accountHolderName: string }>
```

- **Behaviour:**
  1. Transition map (enforced in `state-machine.ts` and by the batch trigger; each transition is audited):

     | From | To | Actor and conditions |
     | --- | --- | --- |
     | — | `draft` | finance creates for one partner and period |
     | `draft` | `approved` | finance, ≠ creator, step-up; at least one item |
     | `draft` | `cancelled` | finance; items are released |
     | `approved` | `paid` | finance, step-up; mode, UTR, `paid_on`, `paid_amount = total_payable_amount` |
     | `approved` | `failed` | finance; bank rejection reason |
     | `failed` | `approved` | finance; retry (migration 0035; 0008 allowed only `cancelled`) |
     | `paid` | `reconciled` | finance; bank statement match |
     | `paid` | `reversed` | finance; bounce or clawback, reason required |

     `reconciled`, `reversed` and `cancelled` are terminal.
  2. `createBatch`: `PRT-01.assertCanBePaid` (a `suspended`, `inactive` or `terminated` partner is on hold: `partner_on_hold`); status `draft`; items = `COM-04.unbatchedEntries(partner, period)`. The partner's bank account must be verified at approval, payment and retry (`bank_not_verified`, 409). One open (`draft`/`approved`/`failed`) batch per partner at a time *(confirm)*.
  3. Items: inserted or deleted only while the batch is `draft` (trigger); only `settlement_method = 'payout'` entries of the batch's own partner; `entry_id` is unique across all batches, so an entry is in at most one batch ever. Cancelling a draft deletes its items, which frees the entries.
  4. A batch whose items sum to zero or less can be neither created nor approved (`nothing_payable`); the negative entries stay unbatched for a later batch *(confirm)*.
  5. `approveBatch` (one transaction, row lock on the batch): re-check the hold; `total_payable_amount = SUM(payable_amount)` of the items, frozen from here (the trigger checks it equals the sum); set `approved_by_user_id` (CHECK ≠ creator); build the snapshot; publish `PayoutBatchApproved {batchId}`.
  6. Invoice (OQ-43): the partner is the **supplier** under forward charge, the company the recipient. For a GST-registered partner (PRT-03 profile on the approval date) `documentKind = "tax_invoice"` and the number is `AP-12.next('invoice:<partner_id>', financial_year)` formatted `<prefix>/<YY-YY>/<NNNNNN>` with a prefix of at most 3 characters from settings; the formatted number must be ≤ 16 characters or approval fails (`invoice_number_too_long`). For an unregistered partner `documentKind = "commission_statement"` and no tax-invoice number is drawn the database requires a number on every approved batch, so a statement counts in its own series `statement:<partner_id>` and is written `<prefix>-<YY-YY>-<NNNNNN>` *(confirm)*. Approval runs as the `system` actor, the only one that may draw a number; the approver is in the row and in the audit metadata. The number is gapless because it is drawn in the approval transaction. Uniqueness is `(partner_id, invoice_number)`.
  7. Snapshot contents: legal-name blocks (exempt from anonymisation), state codes, GSTINs, SAC (default `997161` from settings), the reverse-charge flag, per-entry lines, totals, the amount in words is rendered later by COM-06. Bank details in the snapshot are **masked** (last four digits via PRT-02); the clear account number is never stored in `jsonb`.
  8. `recordPayment`: `paid_amount` must equal `total_payable_amount` (CHECK; a difference is not typed in, it is an adjustment entry for the next batch); `utr` required and unique per partner; a UTR already recorded for another partner is returned to finance as a warning, not blocked; publishes `PayoutPaid {batchId, partnerId}`.
  9. `reverseBatch` (post-paid bounce): status `reversed`; publishes `PayoutReversed {batchId, partnerId, amount}`; in the same transaction COM-04 posts a positive adjustment that the next batch pays, without tax and outside the tax-year total, since the entries of the bounced batch bore the tax. Items of the reversed batch are never released.
  10. `getPayoutInstruction`: finance or `system` only; decrypts the bank account through `PRT-02.getBankForPayout` for the bank file; audited.
  11. RLS: partner reads own batches and items; `invoice_snapshot` is not granted to `calc_readonly`.
- **Errors:** `invalid_transition`, `partner_on_hold` (409), `maker_is_checker` (409), `step_up_required`, `nothing_payable` (422), `paid_amount_mismatch` (422), `duplicate_utr` (409), `invoice_number_too_long` (500, configuration), `forbidden`, `not_found`.
- **Tests:** every pair outside the map refused; creator cannot approve; item changes refused after approval; entry cannot enter two batches under concurrency; total frozen and equal to the item sum; invoice numbers gap-free per partner and FY under concurrent approvals and never longer than 16 characters; unregistered partner gets no tax invoice; pay with a different amount refused; reversal leads to exactly one adjustment; a batch for a suspended partner refused at creation and at approval.

---

## COM-06 `statements` — partner statement, invoice PDF, payout exports

**HLD:**

- **Purpose:** The documents and files finance and partners take out of the ledger: statement, invoice, payout worksheet, bank file.
- **Owns:** no table. Rendered PDFs are stored through AP-10 with the batch as owner (fourth owner `batch_id`, doc 11 §3 M-14).
- **Public interface:**
  - Routes: `GET /partners/{id}/statement?from&to&format=json|xlsx|csv|pdf` (finance; partner own), `GET /payout-batches/{id}/invoice` (finance; partner own) → signed URL, `GET /payout-batches/{id}/export?format=xlsx|csv|bankfile` (finance).
  - Events handled: `PayoutBatchApproved`, `PayoutPaid`.
  - Ports implemented: `DataExporter` (IAM-10).
- **Depends on:** COM-04, COM-05, PRT-02, AP-08, AP-09, AP-10, AP-14, AP-17 · **Used by:** WEB-07, WEB-08
- **Requirements:** FR-F7, FR-F8, FR-F9, FR-M8, OQ-20, OQ-43 · **Phase:** P6

**LLD:**

- **Files:** `commission/statements/{index.ts, statement.ts, invoice.ts, exports.ts, bankfile.ts, amount-in-words.ts, handlers.ts, routes.ts, templates/}`

```ts
interface Statement { partnerId: string; from: string; to: string;
  totals: { commission: string; cgst: string; sgst: string; igst: string; tds: string; payable: string; paid: string; outstanding: string };
  entries: StatementLine[]; cutAndPay: StatementLine[]; batches: BatchSummary[] }
buildStatement(tx, actor, partnerId: string, from: string, to: string): Promise<Statement>
renderInvoice(tx, batchId: string): Promise<{ documentId: string }>
exportBatch(tx, actor, batchId: string, format: "xlsx" | "csv" | "bankfile"): Promise<{ url: string; expiresAt: string }>
amountInWords(amount: Money): string    // Indian system: thousand, lakh, crore; rupees and paise
```

- **Behaviour:**
  1. Statement = sums in SQL over `commission.entries` for the partner and `commission_period_on` in `[from, to]`, plus the batches paid in the period (`COM-04.sumForStatement`, `COM-05.getBatch`). Cut-and-pay entries are a separate section: listed, never in "payable". Nothing is computed by loading rows into the application.
  2. Formats: `json` inline, `xlsx` and `csv` through AP-17. `pdf`, up to 2 000 entries, is printed by the worker, which alone has a browser: the request queues `commission.statement` with the partner, the period, an object key and a deadline, and waits up to 25 seconds for the worker to leave the file under that key (AP-09); it takes the file, deletes it and sends it. Before it puts the file, the worker queues `commission.statement-cleanup`, which deletes it a minute after the deadline whatever became of the request (it gave up, or went away). The file is not kept: a document of AP-10 needs a batch as owner, and a free period has none. The page needs `supplier.legal_name` *(confirm, OQ-76)*. Money as 2-dp strings; dates `DD-MM-YYYY` in PDFs.
  3. `onPayoutBatchApproved` (idempotent: skip if the batch already has a rendered invoice): render the invoice PDF **from `invoice_snapshot` only**, so it re-renders identically for ever. Title "Tax Invoice" or "Commission Statement" per `documentKind`; blocks and lines per mis-rules §5; amount in words; reverse-charge indicator; period = the commission period, never the download date.
  4. `GET …/invoice` returns a signed URL (10 minutes); `202` while rendering.
  5. `onPayoutPaid`: the statement for the batch period becomes available to the partner (the notification itself is AP-13's handler).
  6. Payout worksheet export (mis-rules §6): columns serial, date (report date), registration number, insured, model, plan label (COMP/SATP/SAOD), OD, TP, premium, insurer, partner, OD rate, TP rate, commission, TDS, net payout; rates and amounts in separate columns; health and non-motor rows leave vehicle columns empty; file name `Payout_Report <from> <to>`. Insured name and registration number are read as the `system` actor for finance exports only.
  7. Bank file: one row per batch from `COM-05.getPayoutInstruction`; **the file format is not decided** (FR-F8 "format TBD") — the writer is an adapter with a single CSV layout until the bank is named *(confirm)*. Every bank-file export is audited.
  *Not built (2026-12-24): there is no bank file, as payouts move no money (COM-05 as built); `format=bankfile` is not offered.*
  8. Partner scope: a partner may request only own statement and own invoices; exports of batches are finance-only.
  9. TDS certificate data and the TDS register need the PAN: this unit has no dependency on PRT-02, so the register shows partner code and legal name, and the certificate-data export with PAN is produced through COM-05's instruction path *(confirm: add `PRT-02` to this unit's dependencies or move the export)*.
- **Errors:** `not_found`, `forbidden`, `invoice_not_ready` (202 body), `unsupported_format` (422), `conflict` (409, a statement PDF without the company's legal name), `pdf_not_ready` (503, no file from the worker in time).
- **Tests:** statement totals equal the ledger sums for random data; cut-and-pay excluded from payable; invoice re-render is byte-stable for the same snapshot and template version; amount-in-words table (0.50, 99,999.99, 1,00,000, 1,23,45,678.05); partner cannot fetch another partner's invoice; export columns and file names; redelivered `PayoutBatchApproved` renders once.

---

## RPT-01 `reports` — dashboards, reports and exports over read views

**HLD:**

- **Purpose:** One definition per metric, computed in the database from views this unit owns; the only unit allowed to read other modules' tables, and it never writes.
- **Owns:** views in the `reporting` schema (views only, doc 11 §3 M-15). No tables.
- **Public interface:**
  - Routes: `GET /dashboard/*` (role-scoped KPI endpoints), `GET /reports/{name}` with `name` ∈ `business-summary`, `commission-register`, `tds-register`, `gst-register`, `kyc-expiry`, `quote-funnel` (role-scoped; `?format=json|xlsx|csv`), `GET /policies/export` (role-scoped; the unit with the tabular codec serves it).
  - Events handled: `CommissionComputed` (raises the finance alert for `no_rule`).
- **Depends on:** read views over QUO, POL, COM, PRT; AP-17, base · **Used by:** WEB-07, WEB-08, WEB-10
- **Requirements:** FR-R1, FR-R2, FR-R5, FR-M7, FR-M8, AI-5, AI-6 · **Phase:** P5–P6

**LLD:**

- **Files:** `reporting/reports/{index.ts, metrics.ts, reports/*.ts, dashboards.ts, export.ts, routes.ts, sql/views.sql}`

```ts
interface Period { from: string; to: string }                       // IST dates, inclusive; default current month or FY
interface Scope { actorKind: "staff" | "partner"; partnerId?: string }
type ReportName = "business-summary" | "commission-register" | "tds-register" | "gst-register" | "kyc-expiry" | "quote-funnel";
runReport(name: ReportName, scope: Scope, period: Period, filters: Record<string, string>): Promise<Row[]>
streamExport(name: ReportName | "policies", scope: Scope, period: Period, format: "xlsx" | "csv"): Promise<{ url: string }>
```

- **Behaviour:**
  1. Reads run on a separate pool as `calc_readonly` (fixed-predicate policies, column grants without PII or secrets, doc 05 §11.2). Reports that need a scoped or PII column (`policies/export` with customer name, `kyc-expiry`) run through `AP-02` as the caller's own actor, so RLS scopes a partner to own rows; nothing here uses `BYPASSRLS`.
  2. A partner scope always adds `partner_id = :own`; a partner filter supplied by a partner never widens it.
  3. Metric definitions (doc 04 §7), each with an explicit period on `reporting_on` (business) or `commission_period_on` (commission):
     - gross written premium = `SUM(policies.net_premium_amount)` of `booked` policies by LOB, partner, insurer;
     - commission accrued / payable / paid = sums of `commission.entries` by `entry_kind` and derived settlement state (join `commission.items` and `commission.batches`);
     - TDS deducted and GST charged = sums per period and per `tax_year` / `financial_year`;
     - business mix by vehicle class, insurer, cover type; partner league (GWP rank, new and inactive partners);
     - KYC expiry = licences expiring within 60 days; renewals due = `policy_end_on` within N days (FR-M9).
  4. Reports: `business-summary` (premium and counts by partner, insurer, LOB, class); `commission-register` (one row per entry with rule, bases, amounts, state); `tds-register` (per partner and tax year: section, rate, base, TDS, cumulative; keyed on `posted_on`); `gst-register` (per batch and entry: CGST, SGST, IGST, invoice number); `kyc-expiry`; `quote-funnel` (quotes saved, converted via `source_quote_id`).
  5. The dashboard uses one window for every tile (default current month; FY selectable): the same period object is passed to every metric (mis-rules §7.4). No "Life" tile.
  6. Time: periods are IST dates compared with business date columns; no metric derives a day from `created_at`.
  7. Exports stream from the database cursor through AP-17 to object storage and return a signed URL; file names `MIS_Report <from> <to>`, `Payout_Report <from> <to>`; the "to" date cannot be in the future (mis-rules §7.1). Every export is audited (who, report, period, row count).
  8. Duplicate report (doc 05 §11.4): policies sharing `(insurer_id, insurer_policy_number)` across partners, staff only.
  9. AI-5 anomaly alerts are rule-based queries here (no rule, outlier commission against the partner's median, duplicate numbers); `onCommissionComputed` with kind `no_rule` notifies finance once per entry. AI-6 text-to-SQL, if enabled, may target only this unit's views.
  10. Performance: list and aggregate endpoints paginate by cursor and meet p95 < 400 ms at 100k policies; aggregates use the hot-path indexes of doc 05 §11.1; a read replica can be pointed at by configuration only.
- **Errors:** `validation_failed` (bad period or unknown report), `forbidden`, `not_found`.
- **Tests:** each metric against a hand-built fixture; partner scope cannot be widened; `calc_readonly` cannot select a PII or secret column or any table outside its grants; window consistency across tiles; a policy keyed at 23:30 IST counts on that IST day; exports stream 100k rows without loading them in memory; the unit's role has no INSERT, UPDATE or DELETE anywhere.
