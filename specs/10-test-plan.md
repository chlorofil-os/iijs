# 10 — Test Plan

## 1. Strategy

| Level | Scope | Tooling |
| --- | --- | --- |
| Unit | each pipeline step, rounding, tax, validators, commission resolver, TDS/GST calculators | Vitest (`calc-core` and backend); optional mutation testing on `calc-core` |
| Golden vectors | hand-verified numbers (§2) | data-driven Vitest tests (JSON fixtures in `packages/calc-core`) |
| Property-based | invariants (§4) | Vitest with seeded input generators |
| API contract | OpenAPI conformance (§3) | Schemathesis |
| Integration | DB (PostgreSQL), jobs, PDF, storage, notifications | Vitest + testcontainers |
| Authorisation matrix | every route × role | generated test |
| E2E | PWA happy paths (quote, compare, Get Quotation, share) | Playwright |
| Security | DAST, dependency/secret scan, pen-test | ZAP, gitleaks, `npm audit` |
| Performance | k6: calculate 200 rps, list endpoints | k6 |

## 2. Golden vectors

All amounts in ₹. Rounding policy: `LINE_HALF_UP`. Every vector names its **as-of date**, which selects the rate card (doc 09): the same inputs give different results on different cards.

The figures below reconcile by hand with the seed **as it stands**. The seed is under verification (`reference/tariff-verification.md`): §5 of that file gives the figures after correction (G2 becomes 18,558.16), and the fixtures are regenerated and re-checked by hand when the tariff owner confirms the list. Vectors G1b and G3b cover today's cards and are added with `RC-2024-01` and `RC-2025-09`.

| ID | Inputs | Steps → result |
| --- | --- | --- |
| **G1** | as-of 2023-06-01 (`RC-2022-23`). PCV-3W, comprehensive, Zone C, non-EV, subclass `upto6`, sum insured 100,000, age 2, NCB 25, IMT23, 3 passengers, 1 employee | OD rate 1.260 → basic OD 1,260.00; IMT23 189.00 → 1,449.00; NCB 362.25 → 1,086.75; basic TP 2,539; pax 3×1,214 = 3,642; LL 50 → TP 6,231.00; net 7,317.75; GST 7,317.75 × 18% = 1,317.20 → **8,634.95**. *G1b, as-of today (`RC-2024-01` amounts, after confirmation): TP 2,371 + 3×1,134 + 50 = 5,823; net 6,909.75; GST 1,243.76 → 8,153.51* |
| **G2** | as-of 2023-06-01. Private car, comp, Zone A, non-EV, cc band 2, age 3, IDV 500,000, NCB 25, no add-ons | rate 3.280 → 16,400; NCB 4,100 → 12,300; TP 3,221; net 15,521; GST 2,793.78 → **18,314.78** |
| **G3** | as-of 2023-06-01 (`RC-2022-23`, goods TP at 12%). GCV-4W, comp, private, Zone B, non-EV, age 2, GVW 15,000, SI 800,000, NCB 20 | rate 1.220 → 9,760; GVW (15,000−12,000)×27/100 = 810 → 10,570; NCB 2,114 → 8,456; TP idx2 private non-EV 10,969; net 19,425; GST 8,456×18% = 1,522.08 + 10,969×12% = 1,316.28 → 2,838.36 → **22,263.36**. *G3b, as-of today (`RC-2025-09`, goods TP at 5%): 1,522.08 + 548.45 = 2,070.53 → **21,495.53*** |
| **G4** | Same as G3 but liability-only | OD 0; TP = 10,969 (+ geo 100 if selected); GST 12% on basic TP pre-`2025-09-22` / 5% from `2025-09-22` |

## 3. API contract tests

Every route is exercised against the OpenAPI document (Schemathesis): schema conformance, status codes, error shape, idempotency-key behaviour, and `422` for unsupported combinations.

## 4. Property-based invariants

- LO ⇒ no OD lines; `total_od = 0`.
- Raising NCB % never increases premium (monotone).
- Raising IDV never decreases OD.
- EV TP ≤ non-EV TP *(unless data flagged)*.
- Sum of lines per section equals reported totals (display consistency). Amounts are decimal(12,2) and rates decimal(7,3) in fixtures and assertions; never floats.
- `final = net + Σ gst + round_off` using displayed paise. Zero adjustments are omitted. Each GST amount is rounded from the group base × rate.
- Recompute stored quote from `meta` ⇒ identical result (snapshot integrity).
- Unsupported combinations (zone C for 2W) ⇒ `422`, never silent 0 or 500.
- Idempotency: same request ⇒ same result; repeated `POST /quotes` with same key ⇒ one row.

## 5. Rule expectations

| Rule | Expected behaviour | Test |
| --- | --- | --- |
| Insurer effect & guideline guard | per-insurer overrides apply to OD/add-ons within active guideline bounds (falling back to base tariff when unconfigured); overrides against `locked` statutory TP or out-of-bounds fail validation (`guideline_violation`) | engine + API test |
| GCV tax | `GOODS_TP` 12% pre-`2025-09-22` / 5% from `2025-09-22` on basic TP; CNG, IMT, passenger and PA TP lines at 18% `STD` (OQ-03) | engine test on GCV with those items |
| New PCV-2W / taxi TP | TP follows the tenure rule from the class capability, never silently 0 | vector added |
| NCB at any age | NCB applies for age `over10` too | engine test, `over10` + NCB>0 |
| GCV-4W CNG kit | applied, not dropped by validation | engine test |
| Inbuilt CNG kit | 5% of basic OD on comprehensive, plus ₹60 TP | engine test |
| GVW surcharge | per 100 kg or part: 15,050 kg ⇒ 31 × 27 = 837 | engine test |
| Band edges | 150 cc is band 2, 151 cc band 3; 1000 cc is band 1; 30 kW is band 1 | engine test |
| Age edge | age 5 is the first slab, age 6 the second (age is rounded up) | engine test |
| Card selection | the same request as-of 2023-06-01, 2024-06-01 and today uses three different cards; a date before 2022-06-01 is `tariff_missing` | engine + API test |
| Four-layer disclosure | two-wheeler and private car from 2026-12-15 group lines into Sections I–IV; every other class and every earlier date uses Own Damage / Liability | engine test |
| Paid driver vs employee liability | no class accepts both | validation test |
| LO CNG TP 60 | charge ₹60 TP (`STD` 18% GST) on LO when kit present (`OQ-13`) | engine test on LO + kit |
| Compare | same engine as a single quote; zero-dep, pillion, EA and LL honoured | API test |
| Displayed lines | lines (including flat zero-dep) sum to totals | UI and PDF assertion |
| Bus OD passenger loading | applied (OQ-10) | engine test on bus comp |
| PCV-3W GST | 18% `STD` on all lines (OQ-03) | engine test |
| Unsupported zone (zone C for 2W/car/taxi) | `422`, never `500` | error-path test |
| EV accessories | EV may enter accessories | UI/API test |
| `no_of_employee` | integer 0..max | validation test |
| T-1 suspect rate values (Misc-D zone B/C OD, taxi Zone A 5–7, PCV-3W/bus/GCV-4W) | `is_review_required` flagged until the owner confirms | import validator warns; expected values pending |

## 6. MIS test cases (selected)

| Area | Cases |
| --- | --- |
| Partner code | concurrent creation (2 threads) never duplicates; first partner `001000` |
| Invite/recovery | invite token single-use, 7 d expiry, no secret in email; invite alone does not log in (OTP + first factor required); no password or reset endpoint exists; lost-factor recovery only by recovery code, another passkey or audited admin invite; OTP/magic link alone never restores staff access (S4, S5) |
| KYC | no full Aadhaar number is accepted or stored; MIME spoof rejected; > 5 MB rejected; licence expiry alert at 60 days; re-upload creates version |
| Policy booking | duplicate (partner, insurer, insurer policy number) rejected; a number held by another partner is refused with the same generic response as any rejection, no existence leak (S20); OD+TP≠net rejected for comprehensive; partner cannot set another `partner_id` (S6) → 403; `policy_end_on` > `policy_start_on` |
| Commission resolution | most-specific wins; tie ⇒ config error; no match ⇒ `no_rule` entry + alert; NULL insurer = any; effective date boundaries; worked example: OD 1500, TP 3200, net 4700, OD 10% TP 15% ⇒ 630; net 20% ⇒ 940 |
| Decimal percentages | 12.5% retained, not truncated |
| TDS | default/no-PAN rates; threshold per tax year of `posted_on` (a March policy posted in April counts in the new tax year); catch-up only on the crossing entry; later rate change affects later entries only; lower-deduction certificate rate, validity and limit; base excludes GST and includes flat |
| GST | same-state ⇒ CGST+SGST 9+9; other state ⇒ IGST 18; unregistered ⇒ 0; invoice numbers gap-free per supplier and FY under concurrency, never longer than 16 characters |
| Payout | state transitions allowed/blocked; maker≠checker; entry in one batch only; reversal ledger; CNP excluded; payable = commission + GST − TDS |
| Reports | window consistency (week/month/FY); IST boundaries (entry at 23:30 IST belongs to that IST day) |

## 7. Non-functional tests

k6: 200 rps `calculate` p95 < 150 ms; 50 concurrent PDF jobs; list policies 100k rows paginated < 400 ms; OTP rate-limit tests; chaos (queue down: calculate still works); backup/restore drill; accessibility audit (axe).

## 8. Test data

Synthetic generators for partners/policies; fully synthetic PII (mobile, email, names, PAN, bank, Aadhaar); never load real PII in non-prod.

## 9. Exit criteria for go-live

All golden vectors pass; no open Critical/High security findings; authorisation matrix 100%; pilot period completed.

## 10. Deployment and product configuration acceptance (FR-X1–X4)

- Run identical booking, commission, payout and reporting fixtures on SQLite and PostgreSQL. Compare ledger totals, rounding and exports. Verify missing adapters produce explicit capability errors.
- Exercise both PostgreSQL isolation modes with overlapping business identifiers. Check background jobs, exports, offline caches and restored records stay within the selected tenant.
- Check each operator profile with and without permissions. Disable a module while a client is offline. On reconnect reject unauthorized writes, preserve history and surface the reason.
- Exercise free and internal access without a billing provider, freemium limits, monthly and annual renewal, seat changes, duplicate usage events and enterprise terms. Replaying an event must never double-charge.
- Open two branded businesses in the same browser. Verify domain, PWA installation, offline assets, email sender, PDFs and legal notices remain distinct. Reject unverified domain or sender changes.

## 11. Calculator and finance decision checks

- On a new vehicle, reject positive NCB when transfer is disabled, unselected, outside the card list or TP-only. Exercise a valid enabled transfer online and offline and clear it on eligibility loss.
- Compare insurers with different rounding defaults. Check explicit selection, card fallback, two-decimal fallback and whole-rupee replay after a default changes.
- Verify cut-and-pay stays unavailable before clearance. Reject accrual without verified authority even when a matching rule exists. Check partner-specific invoice sequences and statement-only output for unregistered partners.
- Cover posting and payment on opposite sides of an IST tax-year boundary. Change rates, thresholds and caps at an effective date, verify the new limits on existing rules and replay historical entries unchanged.

## 12. Privacy and infrastructure acceptance

- OQ-42: complete onboarding without Aadhaar. Accept optional last four digits and masked copies only. Reject unmasked uploads before persistence and verify no full identifier reaches logs, queues or stored documents.
- OQ-46: run key rotation and restore against the local file and managed drivers. Verify old records remain readable after rotation and missing keys never trigger silent replacement.
- OQ-47: verify zero inference calls by default, after revoked approval or on masking failure. Check approved local and hosted paths independently. A local failure must never trigger an unapproved external request.
- OQ-52: confirm zero external telemetry traffic on fresh installations. Exercise both receiver types with synthetic identifiers and verify redaction.
- OQ-53: check exact and prefix matches on both stores and trigram matches on PostgreSQL. Verify tenant and user scope applies to results and counts.
