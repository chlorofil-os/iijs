# Partner and MIS Rules (reference)

Neutral rule book for partner onboarding, policy booking, commission, deductions and payout worksheets. It complements doc 04 (state machines, commission resolution and ledger, TDS and GST models, payout workflow) and doc 01. Nothing in doc 04 is restated; this file adds field-level behaviour, value-set applicability, document content and listing rules. Value sets are in `reference-lists.md`. Items marked *(confirm)* are decisions awaiting owner confirmation.

## 1. Partner onboarding behaviour

1. A partner exists only because staff created it; there is no public sign-up for partners.
2. Required at creation: name, e-mail, mobile, address (line, country, state, district, city), 6-digit PIN. Optional: alternate mobile and alternate e-mail (same formats), gender, branch, PAN, Aadhaar last four digits (voluntary; the full number is never stored), licence or POSP certificate number and expiry, bank details. Format rules are in doc 04 §1.2; an optional field that is supplied is validated with the same rule as a required one.
3. Each KYC document is optional at creation. A document marked "available" must have a file attached; a file without the mark is rejected. PAN, Aadhaar, licence and bank passbook are each paired with their text fields: the licence pair is number and expiry; the bank pair is account number, account name, bank name and IFSC. A paired text field is required when its document is marked available.
4. The country list contains India only. State and district come from static lists selected in cascade (state, then district). State names are stored in one case (upper) and compared case-insensitively.
5. Partner type is chosen from the type list; the default is `sales_person`. Branch is free text and may be empty.
6. Editing a partner may change profile fields only. E-mail and partner code are read-only after creation. Documents are replaced by uploading a new version, never by overwriting.
7. A partner cannot be deleted. Removal is the TERMINATED state of doc 04 §1.1; associated policies, entries and payouts stay intact and the code, e-mail and mobile stay reserved.
8. Statuses control access as in doc 04 §1.1: INACTIVE and TERMINATED partners cannot sign in or book; a SUSPENDED partner cannot book or be paid. Read-only statement access for INACTIVE or SUSPENDED partners is a setting.
9. Licence expiry is shown on the partner list and raises an alert 60 days before the date.

## 2. Policy booking behaviour

1. The booking form is a cascade: line of business, then the product (motor package, health type or non-motor type), then, for motor, vehicle class, two-wheeler type (scooter or bike, two-wheeler only), fuel, registration number, make, model and passenger count.
2. The OD and TP inputs shown depend on the package: `comprehensive` shows both, `liability_only` (SATP) shows TP only, `own_damage_only` (SAOD) shows OD only. The hidden component is stored as zero.
3. The net premium is derived on the form: both components present gives OD plus TP; only one present gives that component. A manually typed net premium must equal the derived value; otherwise the form reports "The sum of OD amount and TP amount must be Net Amount". The server enforces the same check for every package (doc 04 §2.2).
4. The registration number is upper-cased and stripped of spaces before validation.
5. The partner field is a selector for staff and fixed (not editable) for a partner user. The server uses the session partner for partner users and ignores any posted code.
6. Policy start is required. The end date is prefilled as start plus one year minus one day for a one-year cover, start plus five years minus one day for a new two-wheeler multi-year TP, and start plus three years minus one day for a new private-car multi-year TP; the user may change it *(confirm)*. Policy end must follow policy start.
7. Customer details: name, mobile and e-mail are validated as in doc 04 §2.2; address is optional (maximum 191 characters). A customer is matched by mobile within the partner before a new one is created.
8. Documents on a booking: current policy and prior policy (all lines), RC and vehicle photo (motor only). Each is optional until marked available; when marked, the file is required. Accepted types and size are in doc 04 §1.4. A partner sees the documents of own policies only.
9. Corrections follow doc 04 §2.3. A policy cannot be deleted; cancellation posts the entries described there.
10. Display labels for the motor package: `comprehensive` shows COMP, `liability_only` shows SATP, `own_damage_only` shows SAOD.

## 3. Commission rule entry

1. The rule form cascades: insurer (any insurer is a valid choice and means all insurers), line of business, then for motor the vehicle class and the dimensions that apply to it. Dimensions that do not apply to the chosen class are not shown and stored as NULL (any).
2. Dimension applicability (a required dimension is marked R):

| Vehicle class (booking vocabulary) | Subtype | Fuel | Engine range | Seat range | Make |
| --- | --- | --- | --- | --- | --- |
| two-wheeler | scooter, bike (R) | petrol, electric (R) | bike and petrol only | - | - |
| pcv-three-wheeler | - | cng_lpg, diesel, electric (R) | - | - | - |
| private-car, pcv-taxi | - | petrol, cng_lpg, diesel, electric (R) | petrol, cng_lpg, diesel | - | - |
| pcv-bus | school or public | - | - | up to 10 seats, above 10 seats | - |
| misc-d | excavator, loader, others, tractor with trailer, tractor without trailer (R) | - | - | - | jcb, others (excavator, loader, others) |
| gcv-three-wheeler, gcv-four-wheeler, two-wheeler-pcv | - | - | - | - | - |

   Engine range edges for two-wheeler bike and petrol: up to 100, 100-125, 125-150, above 150 cc. For private-car and pcv-taxi: up to 1000, 1000-1500, above 1500 cc. Edges are stored as data in `engine_capacity_cc_range`; the boundary at exactly the edge value belongs to the lower range *(confirm)*. The seat edge at exactly 10 seats belongs to "up to 10" *(confirm)*.
3. Basis choice: `own_damage_third_party` enables OD percentage and TP percentage and disables net; `net_premium` enables net percentage and disables OD and TP. Health and non-motor rules offer net percentage and flat amount only. Flat amount is available in every case.
4. Percentages are decimals from 0 to 100 with up to 3 decimals and are stored without truncation (12.5 stays 12.5). Flat amount is a non-negative amount with 2 decimals.
5. Selecting an existing combination loads its current effective rule for editing; saving creates a new version (doc 04 §3.2), never an overwrite.
6. A rule list for a partner shows insurer, vehicle class, subtype, fuel, engine range, seat range, make, OD, TP, net and flat values, and the validity period.
7. When no rule matches, the commission is zero with an alert (doc 04 §3.3); an all-zero rule is stored only when explicitly saved.

## 4. Deduction and tax inputs (indicative, all data)

No value below is authoritative; each is an effective-dated `commission.tax_rates` row to be confirmed with the tax adviser (doc 04 §4, §5).

- TDS rate depends on the partner category (individual, company, HUF, other) and on the PAN status (`valid`, `invalid`, `missing`); a partner without a valid PAN (missing, invalid or inoperative) uses the higher no-PAN row; a lower or nil deduction certificate on the tax profile overrides the rate while it is valid. The date that decides the rate and the tax year is the date the entry is posted, not the policy date (doc 04 §4). Rates, sections, catch-up-on-crossing behaviour and the annual per-partner limit below which no deduction is made are configuration data on versioned `commission.tax_rates` rows (confirmed by the tax adviser pre-launch); none is fixed in code or in this document (`OQ-18`).
- The TDS base is `commission_amount` (commission excluding GST, including flat amount, `OQ-18`).
- A TDS rate row with an empty rate is invalid and is rejected at entry; it is never treated as zero or as the default.
- GST on commission is charged only when the partner is GST registered. Intra-state supply splits equally between CGST and SGST; inter-state supply is IGST. The place of supply compares the partner state code with the company state code (doc 01 A6).
- The amount payable to the partner is commission plus GST (if any) minus TDS (doc 04 §5).

## 5. Invoice and statement content

An invoice or statement for a payout period contains:

1. The title "Tax Invoice" for a GST-registered partner (the partner is the supplier; doc 04 §5) or "Commission Statement" for an unregistered partner, the invoice number (at most 16 characters) and date, and the period it covers. The period is the commission period of the entries, never the download date.
2. The supplier and recipient blocks: legal name, address, state and state code, GSTIN, PAN. Under forward charge the supplier is the partner and the recipient is the company (doc 04 §5).
3. The service line: the description "Insurance brokerage and agency services for the month of {month} {year}" with service accounting code `997161` (configurable in `platform.settings`, `OQ-19`), and the commission amount as its value.
4. The tax lines (CGST and SGST, or IGST) with rates and amounts; absent for an unregistered partner.
5. The deduction line (TDS with section, rate and amount) and the net amount payable.
6. The amount payable in words in the Indian numbering system (thousand, lakh, crore), stating rupees and paise.
7. The reverse-charge indicator, the recipient bank details and an authorised-signatory line.

## 6. Payout worksheet and exports

1. The payout worksheet is filtered by partner and by commission period; its default window is the current period. Cut-n-pay entries are excluded from the worksheet but listed on the statement.
2. Each row shows: date (report date), registration number, insured name, model, plan label (COMP, SATP, SAOD), OD premium, TP premium, net premium, insurer, partner, OD commission rate, TP commission rate, OD commission amount, TP commission amount, total commission, TDS amount and net payout. Rates and amounts are separate columns; a rate column never shows an amount.
3. A row for a health or non-motor policy shows the net premium, the net rate, the flat amount and the totals; vehicle columns are left empty.
4. The payment recorded against a batch has a mode, a payment date and a reference (UTR). The payment date is required. Modes offered at launch: `online` only *(confirm: cash and cheque are not offered)*. The paid amount equals the approved payable (doc 04 §6).
5. The payout export columns are: serial, date, registration number, insured, model, plan, OD, TP, premium, insurer, partner, OD rate, TP rate, commission, TDS, net payout. File name: `Payout_Report <from> <to>`.

## 7. Listings, exports and dashboards

1. The MIS list is filtered by a date range on the selectable report date (doc 04 §2.4), by insurer, line of business and, for staff, by partner. A partner user always sees only own policies; a partner filter does not widen that scope. The "to" date cannot be in the future.
2. List columns: serial, customer name, mobile, insurer, line of business, plan, vehicle number, insurer policy number, OD premium, TP premium, net premium, risk start date, partner. OD and TP are empty for health and non-motor.
3. The MIS export columns: serial, policy number, insurer, line of business (upper case), policy type (plan and class, e.g. "TP 2W"), risk start date, risk end date, premium, customer name, issue date, partner (upper case). File name: `MIS_Report <from> <to>`. Exports are generated on the server.
4. Dashboard tiles count the same period for every line of business: gross net premium by line of business (motor, health, non-motor) over one selectable window (default current month), commission accrued, payable and paid, and counts of partners by status. A "Life" tile is not shown while no life policies exist. A partner dashboard is scoped to the partner's own policies and the same window.
5. Sums and counts are computed in the database, never by loading rows into the application.

## 8. Notifications

Triggers (doc 01 FR-R4): partner invited, partner activated, KYC rejected with reason, policy booked for a partner by staff, payout paid. Messages never contain a credential or OTP in clear text except the OTP delivery message itself. Delivery goes through the notification queue.
