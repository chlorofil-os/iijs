# 04 — LLD: Partners, Policies (MIS), Commission, TDS, GST, Payout

Domain rules for partners, policy booking, commission, TDS, GST and payouts, implemented in the Node backend over PostgreSQL (doc 05, doc 13 §6). Table, column and state names are those of doc 05. Items marked *(confirm)* are in doc 11.

## 1. Partner lifecycle

### 1.1 State machine

```mermaid
stateDiagram-v2
  [*] --> DRAFT: admin creates
  DRAFT --> PENDING_KYC: submit
  PENDING_KYC --> ACTIVE: KYC verified (PAN + bank + required docs)
  PENDING_KYC --> REJECTED: KYC rejected (reason)
  REJECTED --> PENDING_KYC: resubmit
  ACTIVE --> INACTIVE: admin/self request
  ACTIVE --> SUSPENDED: compliance hold (blocks payouts + booking)
  INACTIVE --> ACTIVE
  SUSPENDED --> ACTIVE
  ACTIVE --> TERMINATED
  INACTIVE --> TERMINATED
  TERMINATED --> [*]
```

Rules: states are stored lowercase in `partners.status` (`draft, pending_kyc, rejected, active, inactive, suspended, terminated`); every transition is an `audit_log` entry (actor, reason); TERMINATED keeps all records (partners are never deleted); partner code, user, email address and mobile number are never reused; `INACTIVE` blocks new policy booking and login (unless read-only statement download is enabled in `platform.settings`); `SUSPENDED` blocks booking + payouts (may allow read-only statements); `TERMINATED` permanently disables login and business (`OQ-24`); on disable, revoke sessions and refresh tokens (doc 05 §2). Required KYC/onboarding gates (`PAN`, `bank`, and the authority to solicit: agent licence, POSP certificate after the 15-hour training and examination, or MISP sponsorship for a motor dealer) are configurable per `partner_type` (`sales_person`, `dealer`, `advisor`) in `platform.settings` before entering `active`. Two limits on that configuration: Aadhaar is never a required gate (it may only be offered voluntarily, §1.2); and a partner without a verified authority to solicit can be `active` for reporting but earns no commission: its entries are `no_rule` with an alert, because remuneration for soliciting insurance may be paid only to licensed agents, intermediaries and their POSPs or MISPs (Insurance Act 1938 s.40; `OQ-44` *(confirm with counsel)*).

### 1.2 Creation (admin)

Inputs (validated server-side, including KYC):

- `full_name` letters/space/hyphen; `email_address` unique over all users (users are never deleted, only anonymised); `mobile_number` `^[6-9][0-9]{9}$` unique and **required for an invite** (it receives the acceptance OTP); `pin_code` 6 digits; `partner_type` ∈ {`sales_person`, `dealer`, `advisor`} (default `sales_person`). Creating a partner creates a `users` row (status `invited`, role `partner`) and the `partners` profile.
- KYC data (`partners.kyc`, staff-written only): address, PAN (`[A-Z]{5}[0-9]{4}[A-Z]`; stored `pan_encrypted` + keyed `pan_hash`, a duplicate PAN is refused with a generic error), Aadhaar (optional and voluntary; only `aadhaar_last_four_digits` is stored, never the full number, encrypted or not: UIDAI allows a full number only in an Aadhaar Data Vault, `OQ-42`), `licence_number` + `licence_expires_on` (agent licence, POSP certificate or MISP reference; expiry where the document has one), one bank account (`bank_account_encrypted`, `ifsc_code` `^[A-Z]{4}0[A-Z0-9]{6}$`, `bank_name`, `account_holder_name`). GSTIN and registration live in `partners.tax_profiles` (finance-written).
- Documents: Aadhaar (masked copy: first eight digits hidden; an unmasked upload is rejected at verification and replaced), PAN, licence, bank passbook — PDF/JPEG/PNG ≤ 5 MB, MIME sniffed, AV-scanned, private storage.

**Partner code**: DB sequence (`partners.partner_code_sequence`), zero-padded 6 digits starting `001000`. uniqueness over all codes; allocation is race-free (sequence, not a session value).

**Credentials**: there are no passwords (doc 08 S4). The invite is an e-mailed single-use magic link (7 days, issued by an admin and audited). Accepting it does not log in by itself: the partner proves the mobile recorded by the admin with an OTP, then enrols a first factor (passkey; TOTP where a passkey is unavailable) and may opt in to OAuth by linking a provider. Admin "resend invite" revokes the old link. Admins can trigger an invite but can never set or see a credential.

### 1.3 Login & recovery

- Partners sign in with a passkey, OTP (SMS/WhatsApp) or magic link, or an opted-in OAuth link (doc 05 §2, doc 06 §2); throttling per target and per IP; OTP 6 digits, 5 min, ≤5 attempts, stored hashed.
- Recovery has no reset flow: a recovery code, another registered passkey, or an admin-issued invite that forces re-enrolment (audited). For staff roles OTP or magic link alone never restores access (doc 05 §2); the same rule applies to a partner once a passkey or TOTP is enrolled *(confirm: stricter than doc 05, which states it for staff only)*. Sessions have idle and absolute expiry; the partner sees and can revoke own sessions.

### 1.4 KYC & documents

Document types (one `documents` table, exactly one owner): `aadhaar`, `pan`, `licence`, `bank_passbook` (partner); `current_policy`, `prior_policy`, `rc`, `vehicle_photo` (policy); `pdf` (quote). Each document: `status` `pending|verified|rejected`, `verified_by_user_id`, `verified_at`, `rejection_reason`, `expires_on` (licence), `virus_scan_status`. Storage: object storage with opaque keys, versioned (re-upload creates a new version, the highest is current); partner may view own documents; downloads only through an authorised endpoint returning a signed URL (never a client-supplied path).

## 2. Policyholders and policy booking ("MIS entry")

### 2.1 Policyholder

`policyholders` rows are owned by one partner and de-duplicated by `(partner_id, mobile_number)` with an optional merge tool (the merge is an operation of the booking unit, which re-points the policies and then retires the duplicate policyholder); fields `full_name`, `mobile_number`, `email_address`, `postal_address`; PII access limited to owning partner + staff (RLS). Anonymisation replaces the values in place (`mobile_number` → `anonymised:<policyholder_id>`).

### 2.2 Booking rules

| Field | Rule |
| --- | --- |
| `line_of_business` | `motor`, `health`, `non_motor`; `product` for health `individual`/`floater`/`personal_accident`, non-motor `sfp`/`cpm`/`car`/`ear`/`wcec` |
| `insurer_id` | exists in insurer master |
| `insurer_policy_number` | required, stored `upper(btrim())`; DB-unique per `(partner_id, insurer_id, insurer_policy_number)`. A number already booked by **another** partner is caught by the SECURITY DEFINER boolean check (doc 05 §11.4) and the booking is refused with a generic message while operations are alerted; a global unique would leak other partners' numbers |
| `net_premium_amount` | required numeric ≥0, `numeric(12,2)`, money as a string over the API; strictly excludes GST (`OQ-17`) |
| `payment_type` | `online` \| `cut_and_pay` (cut-n-pay); default `online`. `cut_and_pay` is **off by default** and admin-configurable in `platform.settings` (global enablement + TDS/clawback offset mode) and per-partner (`cut_and_pay` permission/cap, `OQ-21`). Legal gate before it is switched on: Insurance Act 1938 s.64VB(4) requires an insurance agent to deposit collected premium with the insurer in full, without deducting commission, within 24 hours; whether the practice is open to this intermediary and its partners is `OQ-40` *(confirm with counsel)* |
| `policy_start_on` | **required**, `policy_end_on` explicit and `> policy_start_on` (TP terms can exceed one year, e.g. 2W 5-yr / car 3-yr); `issued_on` optional |
| `partner_id` | **server-enforced**: partners can book only for themselves; admins choose partner (a posted partner code is never trusted) |
| Policyholder | name `^[\pL\s\-\.]+$`, mobile Indian regex, email optional |

Motor details:

| Field | Values |
| --- | --- |
| `cover_type` | `comprehensive`, `liability_only`, `own_damage_only` (SAOD, only for 2W and car). The booking term SATP is `liability_only`; the UI may label them SATP and SAOD |
| `vehicle_class_code` | the nine calc slugs of `vehicle_classes` (`two-wheeler`, `two-wheeler-pcv`, `private-car`, `pcv-taxi`, `pcv-three-wheeler`, `pcv-bus`, `gcv-three-wheeler`, `gcv-four-wheeler`, `misc-d`); unified vocabulary across calculator, booking, and commission (`OQ-37`, with CSV import alias mapping) |
| `vehicle_subtype` | free text validated in the app: `scooter`/`bike` (two-wheeler), school vs public (bus), excavator/loader/others and tractor with/without trailer (misc-d) |
| `fuel_type` | 2W: `petrol`, `electric`; others: `petrol`, `diesel`, `cng_lpg`, `electric` (one code set for booking and commission). The tariff uses `powertrain` (`electric|non_electric|bio_fuel`), mapped by calc-core |
| `vehicle_registration_number` | normalised uppercase; spaced numbers like "OR 09 F 2803" are normalised (strip spaces) first, then validated `^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$` or the Bharat series `^\d{2}BH\d{4}[A-Z]{1,2}$` |
| `vehicle_make`, `vehicle_model`, `seat_count`; `engine_capacity_cc` where the class has cc bands | required (`engine_capacity_cc` nullable) |
| `own_damage_premium_amount`, `third_party_premium_amount` | required per cover: OD for comprehensive/SAOD, TP for comprehensive/liability only; **consistency** (CHECKs plus a deferred trigger): `OD + TP = net_premium_amount`, `liability_only` ⇒ OD = 0, `own_damage_only` ⇒ TP = 0 (`OQ-17`) |

Health and non-motor have no detail table: `product` and `sum_insured_amount` only (more attributes need a detail table, doc 05 §14).

Transactionality: policyholder + `policies` + `policies.motor` + `documents` in one transaction; errors return RFC 9457 problem responses, never raw exception objects.

### 2.3 Post-booking actions

- **Edit** (corrections) mutates the `policies` row with a before/after `audit_log` entry (field names only for PII); if inputs changed the commission is recomputed as a `reversal` plus a new `accrual` (never an update).
- **Cancel / endorse** with effective date (kept in `audit_log.meta`; there is no endorsement table *(confirm)*); a `reversal` entry is posted, and if the commission was already paid the `adjustment`/clawback rules of §6 apply (FR-F10).
- **Renewal due list & reminders** from `policy_end_on` (`FR-M9`, `OQ-25`, admin-toggleable 45/30/15/7-day reminder cadence via notification adapters).
- **Bulk import** with dry-run validation.

### 2.4 Reporting date

Report on **`policy_start_on`** (risk date) and/or **`issued_on`** selectable; default is `reporting_on = coalesce(issued_on, policy_start_on)` (`OQ-22`, with the default reporting-date basis configurable in `platform.settings`). All business dates (`*_on`) use canonical ISO-8601 `YYYY-MM-DD` strings in IST and instants (`*_at`) use UTC ISO-8601 `Z` strings; date comparisons, the financial-year calculation and `reporting_on` never depend on the database session time zone (doc 05 §0). Never derive commission period or reporting date from entry time (`created_at`, UTC), which would shift policies keyed 18:30–24:00 IST onto the next day.

## 3. Commission model

### 3.1 Dimensions

A rule is keyed by `(partner or partner type, insurer, line_of_business, vehicle_class_code, vehicle_subtype, fuel_type, cover_type, engine_capacity_cc_range, seat_count_range, vehicle_make)` with `commission_basis`, `own_damage_commission_percent`, `third_party_commission_percent`, `net_premium_commission_percent`, `flat_commission_amount`. Every dimension is a nullable column, NULL meaning "any" (NULL insurer means all insurers). Percentages `numeric(7,3)` keep fractions (12.5 stays 12.5). Engine size and seats are `int4range` (`engine_capacity_cc_range`, `seat_count_range`). Rules are effective-dated (`valid_during`) and immutable versions in a series; there is no in-place overwrite.

Typical values: two-wheeler (subtype scooter/bike; petrol/electric; bike+petrol by `engine_capacity_cc_range`), `pcv-three-wheeler` (fuel cng_lpg|diesel|electric), `private-car`/`pcv-taxi` (fuel; `engine_capacity_cc_range` e.g. up to 1000, 1000–1500, above 1500), `pcv-bus` (`seat_count_range`; subtype school), `misc-d` (subtype excavator|loader|others, make jcb|others; tractor with/without trailer), `gcv-*` (no extra dimension).

### 3.2 Rule table

`commission.rules` (DDL in doc 05 §8): `rule_id, rule_series_id, valid_during, partner_id?, partner_type?, insurer_id?, line_of_business, vehicle_class_code?, vehicle_subtype?, fuel_type?, cover_type?, engine_capacity_cc_range?, seat_count_range?, vehicle_make?, commission_basis{own_damage_third_party|net_premium}, own_damage_commission_percent, third_party_commission_percent, net_premium_commission_percent, flat_commission_amount, priority, created_by_user_id, approved_by_user_id, approved_at` plus generated `scope_rank` (partner 3, partner type 2, default 1) and `specificity_count` (count of non-null dimensions). Constraints: `commission_basis = own_damage_third_party` only for motor with `net_premium_commission_percent = 0`; `commission_basis = net_premium` with `own_damage_commission_percent = third_party_commission_percent = 0`; a rule is for a partner or a partner type, not both; `approved_by_user_id <> created_by_user_id` (maker-checker); no overlapping `valid_during` within a `rule_series_id`. A rule counts only once approved. Editing creates a new version (a new row; the old series row is closed by setting the upper bound of `valid_during`).

### 3.3 Resolution algorithm

For a policy P (partner, partner type, insurer, line_of_business, vehicle attributes, cover type, `policy_start_on`), one ordered query:

1. Candidates = approved rules where `valid_during @> date`, `line_of_business` equals, partner scope matches (`partner_id = P.partner`, else `partner_id IS NULL` and `partner_type` is NULL or equals P's type), and every non-NULL dimension equals P's attribute (`engine_capacity_cc_range @> engine_capacity_cc`, `seat_count_range @> seat_count`, …).
2. `ORDER BY scope_rank DESC, specificity_count DESC, priority DESC, rule_id DESC LIMIT 2`.
3. Take the first row; **if the second equals it on `scope_rank`, `specificity_count` and `priority` → configuration error surfaced to admin, not summed**.
4. If no rule matches → a `no_rule` entry with commission 0 and an **alert** (never a silent 0).

### 3.4 Computation

```ts
// Decimal = scaled-integer money type from calc-core; never number/float
function computeCommission(rule: CommissionRule, policy: Policy): Decimal {
  let netAmt: Decimal;
  if (policy.lob === "motor") {
    const odAmt = pct(rule.odPct, policy.motor.ownDamage);
    const tpAmt = pct(rule.tpPct, policy.motor.thirdParty);
    netAmt = rule.basis === "net_premium"
      ? pct(rule.netPct, policy.netPremium)
      : odAmt.plus(tpAmt);
  } else {                                  // health / non-motor
    netAmt = pct(rule.netPct, policy.netPremium);
  }
  return netAmt.plus(rule.flatAmount).round(2, "HALF_UP");
}
```

Notes: `net_premium` basis applies to the **total net premium** (not OD+TP); `flat_commission_amount` is additive. Cover semantics come from the OD/TP split (`liability_only` ⇒ OD = 0; `own_damage_only` ⇒ TP = 0). Worked example: OD 1500, TP 3200, net 4700, OD 10% & TP 15% ⇒ 150 + 480 = **630**; with net 20% ⇒ **940**.

Rounding: commission rounded HALF_UP to 2 dp per entry; decimal arithmetic only, never floats.

### 3.5 Commission entries (signed, append-only ledger)

`commission.entries` (DDL in doc 05 §8) is the money ledger: one row is one immutable snapshot.

```text
commission.entries(entry_id, partner_id, policy_id?, entry_kind{accrual|no_rule|reversal|adjustment}, reversed_entry_id? unique,
  rule_id?, settlement_method{payout|cut_and_pay}, commission_period_on date, financial_year (generated), posted_on date, tax_year (generated from posted_on), own_damage_base_amount,
  third_party_base_amount, net_premium_base_amount, commission_amount,
  cgst_amount, sgst_amount, igst_amount, tds_section, tds_rate_percent, tds_base_amount, tds_amount, tds_cumulative_before_amount,
  payable_amount, entry_reason?, created_by_user_id?, created_at)
-- payable_amount = commission_amount + cgst_amount + sgst_amount + igst_amount − tds_amount   (CHECK)
```

- `accrual` is created on `PolicyBooked` with the resolved `rule_id` (the immutable rule row is the snapshot; there is no JSON copy). `no_rule` has commission 0 and no rule.
- A recompute, cancellation or endorsement posts a `reversal` (`reversed_entry_id` → the original, negative amounts, at most one reversal per entry) and, where applicable, a new `accrual`. Entries are never updated.
- An `adjustment` (positive or negative, `entry_reason` and `created_by_user_id` required) covers clawbacks and post-PAID bounces.
- `settlement_method = 'cut_and_pay'` entries (`OQ-21`) still accrue full `commission_amount`, GST, and TDS in `commission.entries` (counting toward FY TDS cumulative) and appear on the partner statement, but are never batched for cash payout (§6); any unpaid TDS or clawback on `cut_and_pay` entries is recovered by offsetting against future `payout` batches (or flagged as partner receivable, configurable in `platform.settings`).
- Settlement state is **derived, never stored**: not batched (`commission.items` absent), in a `draft`/`approved` batch, `paid` (batch `paid`/`reconciled`), or `reversed`. There is no `ACCRUED/IN_PAYOUT/PAID/ON_HOLD` column; a hold is derived from partner status when a batch is built.
- `commission_period_on` is the commission period (policy `reporting_on`, IST); `financial_year` is generated by `platform.financial_year(commission_period_on)`. Registers, statements and clawbacks are sums over this table.

## 4. TDS

Rules: rate per partner category and PAN status (no per-partner free-form percent; the one exception is a lower or nil deduction certificate recorded on the tax profile with its number, rate, validity and amount limit); base = commission excluding GST; no-PAN rule; FY threshold; certificate data. **No rate, section or threshold is hard-coded**: they are effective-dated rows of `commission.tax_rates` (`tax_kind = 'tds'`).

**Model** (doc 05 §6, §8)

```text
partners.tax_profiles(partner_id, valid_during, tax_category{individual|company|huf|other}, pan_status{valid|invalid|missing},
                     tds_section, lower_deduction_certificate_number?, lower_deduction_rate_percent?, lower_deduction_valid_during?,
                     lower_deduction_limit_amount?, is_gst_registered, gstin?, state_code)       -- finance-written, no overlap per partner
commission.tax_rates(tax_kind{tds|commission_gst}, tax_section, tax_category, pan_status ('-' = n/a), valid_during, rate_percent, annual_threshold_amount?)
-- the TDS components of an entry are columns on commission.entries: tds_section, tds_rate_percent, tds_base_amount, tds_amount, tds_cumulative_before_amount; the TDS date is posted_on, the bucket tax_year
```

**Which date decides the tax.** Tax is deductible when the commission is credited to the partner's account or paid, whichever is earlier. In this system the credit is the posting of the entry, so the TDS date of an entry is `posted_on` (the IST date the entry was created), **not** `commission_period_on`. `posted_on` fixes the tax year (`tax_year`, Apr–Mar), the Act and section, the rate row and the threshold bucket. `commission_period_on` and `financial_year` stay the business period for statements and reports (`OQ-41`). Example: a policy with `reporting_on` 2026-03-28 whose entry is posted on 2026-04-03 reports in FY 2025-26 business figures but is taxed in tax year 2026-27 under section 393(1).

Algorithm per entry (`OQ-18`, `OQ-35`, `OQ-41`):

1. `tax_year` from `posted_on`.
2. If the partner's tax profile valid on `posted_on` carries a lower or nil deduction certificate (section 395 of the 2025 Act; section 197 before) that is valid on `posted_on` and whose amount limit is not used up, the rate is the certificate rate. Otherwise look up the `commission.tax_rates` row valid on `posted_on` for the profile's section, category and PAN status. `pan_status` is `valid`, `invalid` (includes a PAN made inoperative for not being linked to Aadhaar) or `missing`; `invalid` and `missing` take the higher no-PAN row.
3. `tds_cumulative_before_amount` = net commission of the tax year so far: `SUM(commission_amount)` over prior entries of `(partner_id, tax_year)`, reversals and adjustments included.
4. Threshold (aggregate per payee per tax year; once crossed, tax is due on the whole amount):
   - cumulative after this entry ≤ threshold → TDS 0;
   - this entry crosses the threshold → catch-up: `max(0, cumulative_after × rate − tds_deducted_so_far)` (flag on the `tax_rates` row, default on);
   - threshold already crossed before this entry → `commission_amount × rate`. The catch-up is never re-applied after the crossing entry, so a later change of rate or PAN status affects only later entries.
5. **Base = `commission_amount` (excl. GST, incl. flat).**

A `reversal` carries equal-and-opposite negative `commission_amount` and `tds_amount` (reducing the cumulative for later entries without mutating historical rows) and flags excess deposited TDS for correction in the quarterly statement. Statutory values are **data in `commission.tax_rates`**, none in code *(CA sign-off pre-launch)*. Values to be confirmed, as found in public sources on 2026-12-10: for credits or payments from 2026-04-01 the provision is section 393(1) Table Sl. No. 1(i) of the Income-tax Act, 2025 (section 194D of the 1961 Act before that date); rate 2% for a payee other than a company (so `individual`, `huf` and `other`) and 10% for a domestic company; threshold ₹20,000 per tax year (₹15,000 before 2025-04-01); 20% where no valid PAN is furnished (section 397(2); section 206AA before). The system exports the TDS register and certificate data. Filing and challan deposit stay external (doc 05 §14): for tax year 2026-27 onward the quarterly statement is Form 140 and the certificate Form 131 (Forms 26Q and 16A for periods up to 2026-03-31).

## 5. GST on commission

- Capture `gstin`, `is_gst_registered`, `state_code` per partner in `partners.tax_profiles` (validate GSTIN format and state code against the state/TIN constant in code; there is no `gst_states` table).
- If registered: place of supply = partner state vs company state (the company is the **recipient** of the partner's service; its legal details are in `platform.settings`, default Odisha/21 *(CA sign-off pre-launch, A6)*): same state ⇒ CGST + SGST; different ⇒ IGST. **Rates come from `commission.tax_rates` (`tax_kind = 'commission_gst'`), effective-dated; none is hard-coded.** The split is stored on each entry (`cgst_amount`, `sgst_amount`, `igst_amount`).
- Invoicing party: under forward charge the **partner is the supplier** and the company the recipient, so a tax invoice belongs to the partner's own series. For a GST-registered partner the platform prepares the invoice on the partner's behalf (partner as supplier, company as recipient) in a series kept per partner; for an unregistered partner the document is a commission statement, not a tax invoice. A company-issued self-invoice exists only if reverse charge is confirmed to apply (`OQ-43` *(CA sign-off)*).
- Invoice numbering: gapless sequence per supplier and financial year from `platform.number_sequences` (`sequence_scope` = `invoice:<partner_id>`), generated at payout approval in the same transaction. A GST invoice number is at most 16 characters (letters, digits, `-`, `/`; CGST Rule 46): the format is `<prefix>/<YY-YY>/<NNNNNN>` with a prefix of at most 3 characters from `platform.settings` (e.g. `CM/26-27/000001`), and the length is checked. Period = commission period (never the download date). The invoice is a snapshot on the batch (`commission.batches.invoice_number`, `invoice_financial_year`, `invoice_snapshot`), carrying a legal-name snapshot that is exempt from anonymisation.
- Invoicing & RCM (`OQ-19`): default is **partner → company Forward Charge** (`is_reverse_charge = false`) for GST-registered partners (and ₹0 GST for unregistered partners; the reverse-charge entry for insurance agents, Notification 13/2017-Central Tax (Rate), covers an agent supplying an insurer, not a partner supplying an intermediary), with `is_reverse_charge` and SAC code (default **`997161`** — *Insurance brokerage and agency services*) configurable in `platform.settings` and frozen in `invoice_snapshot` *(CA sign-off on entity RCM/forward-charge applicability and Odisha/21 legal details pre-launch)*.
- Payable: `commission + GST − TDS` where GST is shown only if registered; `paid_amount` equals `total_payable_amount` (CHECK).

## 6. Payout workflow

**Payout state machine** (`commission.batches.status`, stored lowercase; every transition is an `audit_log` entry)

```mermaid
stateDiagram-v2
  [*] --> DRAFT: batch created (partner, period)
  DRAFT --> APPROVED: checker approves (≠ creator), step-up
  APPROVED --> PAID: payment recorded (mode, UTR, date)
  PAID --> RECONCILED: bank statement match
  APPROVED --> FAILED: bank rejection
  FAILED --> APPROVED: retry
  DRAFT --> CANCELLED
  PAID --> REVERSED: bounce / clawback (adjustment entry posted)
```

- Batch = the partner's entries with `settlement_method = 'payout'` that are not yet in a batch, for one period (`OQ-20`: monthly default cycle, flexible `(partner, period)` batching). `commission.items(batch_id, entry_id)` is inserted or deleted only while the batch is `draft` and only for entries of the batch's own partner; `entry_id` is unique, so an entry sits in at most one batch ever.
- `total_payable_amount` is frozen at approval; `paid_amount` must equal it for `paid`/`reconciled` (CHECK); maker ≠ checker is a CHECK (`approved_by_user_id <> created_by_user_id`). A difference is not typed in: it is posted as an `adjustment` entry (reason and permission required) that the next batch pays. Paid batches are immutable; cancellation/clawback posts `reversal`/`adjustment` entries offset against future batches.
- A post-PAID bounce posts a positive `adjustment` entry, the old batch becomes `reversed`, and items of a paid batch are never released.
- `cut_and_pay` policies create entries with `settlement_method = 'cut_and_pay'` (no payout) that appear on the partner statement.
- Idempotent: unique `commission.items.entry_id`; `utr` and `invoice_number` unique per partner (`(partner_id, utr)`, `(partner_id, invoice_number)`, doc 05 §11.4); a UTR already recorded for another partner is reported to finance by the app as a warning, not by a constraint.
- Exports: XLSX/CSV server-side (configurable columns, FR-M8); optional bank file.
- Partner statement (portal + PDF) is a set of sums over `commission.entries` and batches: entries, TDS, GST, payments.
- **Step-up** (passkey, TOTP or OTP; second factor, 5 min window from `iam.method_policies`) is required for approve and pay (doc 06 §2, doc 08 S14).

## 7. Dashboards & reports

One definition per metric with explicit period filter (default current FY/month), computed server-side from aggregates:

| Metric | Definition |
| --- | --- |
| Gross written premium (net) | Σ `policies.net_premium_amount` by line of business/`reporting_on` period/partner/insurer |
| Commission accrued / payable / paid | Σ `commission.entries` by `entry_kind` and derived settlement state (batch membership and status) |
| TDS deducted, GST charged | Σ per period/FY |
| Business mix | by vehicle class, insurer, cover type |
| Partner league | GWP rank, new partners, inactive partners |
| KYC expiry | licences expiring ≤ 60 days |
| Renewals due | policies with `policy_end_on` ≤ N days (`FR-M9`, `OQ-25`) |

Export server-side; no client-side workbook generation.

## 8. Authorisation matrix (MIS side)

| Capability | Partner | Operations | Finance | SuperAdmin |
| --- | --- | --- | --- | --- |
| View own policies / statements | ✔ own | ✔ all | ✔ all | ✔ |
| Book policy | ✔ own (if enabled globally & per-partner, `OQ-27`) | ✔ | ✘ | ✔ |
| Edit/cancel policy | ✘ (request) | ✔ | ✘ | ✔ |
| Create/edit partner, KYC verify | ✘ | ✔ | view | ✔ |
| Commission rules | ✘ | propose | approve (≠ creator, step-up) | ✔ |
| Tax profile (`partners.tax_profiles`) | ✘ | ✘ | ✔ | ✔ |
| Payout create / approve / pay | ✘ | create | approve (≠ creator, step-up) | ✔ |
| Reports export | own | ✔ | ✔ | ✔ |

## 9. Events (domain)

`PartnerCreated`, `PartnerKycVerified`, `PartnerStatusChanged`, `PolicyBooked`, `PolicyEdited`, `PolicyCancelled`, `CommissionComputed`, `CommissionRuleChanged`, `PayoutBatchApproved`, `PayoutPaid`, `PayoutReversed` — consumed by Notifications and Reporting (pg-boss); written to `audit_log`.

## 10. Out of scope

Leads CRM, calendar/meetings/appointments/activities, Knowledge Base (optional static links in `platform.settings` only), override commission (virtual `parent_partner_id` hierarchy is strictly for internal MIS roll-up reporting and visualization, `OQ-23`), insurer plans, dynamic menus and non-cut-n-pay credit fields. The state/TIN list (state, 2-digit TIN, short code) for place of supply is a code constant, not a table.

## Product decisions for finance (2026-12-20)

- Keep cut-and-pay disabled until written legal clearance and explicit activation (OQ-40). Configurable eligibility rules must always require verified authority to solicit before accrual (OQ-44).
- Subject to CA approval, use the IST posting date as the accounting credit date (OQ-41). The posting-date model assumes no earlier payment. Flag earlier payments for CA review before applying this model. Keep the reporting period separate.
- Under forward charge, prepare invoices on behalf of registered partners in separate supplier numbering series. Issue statements to unregistered partners (OQ-43, pending CA approval).
- Maintain effective-dated versions of tax rates, thresholds, commission caps and regulatory rules (OQ-60). Authorised operators can update supported parameters without a code release. Record the reviewer, source and effective interval. Reject overlapping approved versions for the same scope. Validate caps at rule approval and again at accrual so a later cap cannot be bypassed by an older rule. Preserve the applied versions on each entry. Changes never rewrite posted entries.

### Rule activation and verification (OQ-60)

Maintain a per-business rule version with scope, rule family, source reference, effective interval, parameter schema version, immutable parameter values, maker, reviewer, review evidence and publication timestamp. Draft → reviewed → published requires different maker and reviewer plus step-up. Publishing locks the scope and validates interval exclusion and coverage. Do not infer approval from an enabled feature flag. Keep the version referenced by every past entry readable.

| Decision point | Required inputs | Failure behaviour |
| --- | --- | --- |
| Booking | settlement mode, business clearance, active partner eligibility and cap | reject unapproved cut-and-pay before writing the booking |
| Rule approval | applicable commission cap versions across the rule interval, basis and scope | reject a conflicting rate or unresolved coverage and show the affected period |
| Accrual | current verified authority and the applicable approved versions for the booking | no_rule plus alert for missing authority. Hold unresolved cap or tax conflicts for review |
| Credit and payment | posting date, earlier-payment check, tax profile and per-component rates | stop on missing rows or an earlier payment requiring review |
| Reversal | original ledger version references and signed amounts | reverse the original snapshot once, price any replacement separately |

Test adjacent intervals, concurrent approvals, evidence expiry between approval and booking, future cap changes, unchanged historical exports and replay of reversal requests. No example rate or threshold constitutes launch approval.
