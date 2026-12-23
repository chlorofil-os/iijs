# 09 — Seed Data

What a fresh environment is loaded with before first use. All seeds are scripted, idempotent and re-runnable; none is typed by hand.

## 1. Runner

`npm run db:seed -w apps/api` (plain node, `apps/api/scripts/seed.mjs`; same connection variables as `db:migrate`, runs as `calc_migrator` with `app.actor_kind = 'system'`). One transaction per unit; no ledger table: each unit compares the database with its seed input, so a second run reports `unchanged` and writes nothing. Seed inputs: `apps/api/db/seeds/*.json` and `specs/reference/tariff-2022-23-seed.json` (read in place, not copied). The tariff unit is checked by `npm run db:check-tariff -w apps/api -- RC-2022-23` (read-only).

## 2. Loaded by the runner

| Unit | Rows | Source and rule |
| --- | --- | --- |
| `catalog.vehicle_classes` | 9 | Created by migration 0003. The runner only verifies `vehicle_class_code` and `vehicle_class_label` values against `reference-lists.md` §1 and fails on a difference. |
| `catalog.insurers` | 37 | `db/seeds/insurers.json` from `reference-lists.md` §11 (`OQ-26`): 26 motor insurers (2025–26 renames applied under the old slug: `Bajaj General`, `IndusInd General`, `Generali Central`, `Magma General`, `Zuno General`, `Zurich Kotak General`; new `Kiwi General`; merged `bharti-axa-general` inactive), 8 health insurers (`ManipalCigna`, `Niva Bupa`, `Care Health`, new `Prudential HCL Health`, and inactive `apollo-munich-health` / `reliance-health`), and 3 specialized/legacy entries (`Agriculture Insurance Company of India`, `ECGC` as `non_motor`; `dhfl-general` inactive); admins manage additions/renames/status in the Admin UI. |
| `tariff.cards` | 3 | One timeline of three published cards (`OQ-02`), each imported as a draft, checksummed (SHA-256 over code and content), checked, validated, then published: `RC-2022-23` `[2022-06-01, 2024-01-05)` (MoRTH 2022 Rules, in force 2022-06-01; dates before that have no card and price as `tariff_missing`); `RC-2024-01` `[2024-01-05, 2025-09-22)` (the same content with the passenger three-wheeler amendment G.S.R. 32(E)); `RC-2025-09` `[2025-09-22, )` (the same content as `RC-2024-01` with `GOODS_TP` at 5%), open-ended until a newer statutory card is published. The two later cards are generated from the first plus a small delta file per card, never by hand. |
| `tariff.bands`, `tariff.own_damage_rates`, `tariff.third_party_amounts`, `tariff.parameters`, `tariff.tax_rules` | 67, 165, 115, 51, 3 | All rows of the JSON, values unchanged (decimal strings); the JSON keeps its extraction-format keys (`od_rates`, `tp_amounts`, `parameters`, `rate_pct`, `needs_review`, `kind`, ...) and the seed runner maps them to the database names and expands abbreviated codes (band kinds, powertrains, parameter keys, premium line codes) to the stored values. Per `OQ-03`, `cng_third_party` uses `STD` (`18%`). 26 cells (12 OD, 14 TP) keep `is_review_required = true` (JSON `needs_review`) as flagged in the JSON `review_notes`. The public-source check of 2026-12-10 (`reference/tariff-verification.md`) found further cells that differ from the gazette and the tariff and some flags that are not needed; the tariff owner confirms that list and the seed is corrected **before first release** (the dev database is rebuilt); after release any correction ships as a new card. |
| `tariff.guideline_cards` | 2 | Seeded by `seed.mjs` from `db/seeds/guidelines.json` as published guidelines: `IRDAI-BASE-2022` (`[2022-06-01,2026-12-15)`) and `IRDAI-2026-4LAYER` (`[2026-12-15,)`). Both lock statutory TP and tax rules and the mandatory owner-driver PA cover. The first groups every class into the two sections Own Damage / Liability. The second applies the four-layer sections **only to `two-wheeler` and `private-car`** (the classes circular `IRDAI/CIR/MOT/10/2026` covers) and keeps the two-section rows for every other class under `'*'` (`OQ-01`). |
| `iam.users` | 2 | Maker and checker for the import (`tariff.cards` needs `created_by_user_id` and a different `approved_by_user_id`): disabled users, no roles, no credentials. Placeholder `full_name` and `email_address` values in `db/seeds/system-users.json`. |

Already seeded by migration: `iam.method_policies` (11 rows, doc 05 §2) and `catalog.vehicle_classes`.

Rules: a draft card left by an interrupted run is rebuilt. A card that is validated or published is immutable: if its seed input no longer hashes to the stored checksum the run fails (`REFUSING`) and nothing is overwritten; the change is a new card (new `tariff_year`, doc 12 §9). Powertrain `'-'` in the JSON is stored as `'-'` (the tariff has no fuel split for that cell); lookup takes the exact powertrain, then `'-'` (doc 03 §7, doc 05 §4).

Structural checks (doc 03 §10, run before the card leaves draft): bands contiguous, half-open and non-overlapping per class and `band_kind`; every OD/TP row refers to an existing class, age slab and band; no NULL rates; scales `numeric(7,3)` rates, `numeric(12,2)` money, `numeric(12,3)` bands and params; checksum equals the recomputed one; OD grids complete per class, powertrain and subclass; monotonicity, zone order and EV <= non-EV reported as warnings and expected to coincide with `is_review_required`. Value changes are never made by the runner.

## 3. Needs input (not loaded; nothing is invented)

- `commission.tax_rates`: TDS and commission-GST sections, rates, thresholds and dates are tax-adviser values, not in any source *(confirm)*.
- `platform.settings`: company legal data (GSTIN, PAN, state, SAC), staff OAuth domain list, *(confirm)*.
- `platform.number_sequences`: no rows are seeded; a row per scope and financial year is created by the application on first use.
- The tariff owner's confirmation of `reference/tariff-verification.md` (which includes the 26 `is_review_required` cells, doc 10 T-1, OQ-11, the band-edge rule and the seat-class boundary). The delta files `apps/api/db/seeds/rate-card-RC-2024-01.delta.json` and `rate-card-RC-2025-09.delta.json` (timeline in `rate-cards.json`) carry the G.S.R. 32(E) amounts and the 5% `GOODS_TP` *(confirm)*: the tariff owner confirms them with that list.
- Rate-card parameters not yet in the seed: the IDV depreciation schedule (`idv_depreciation_percent.*`, FR-K9), an optional default CPA premium (`cpa_default_amount`). (`cng_inbuilt_own_damage_percent`, the `ncb_options.*` / `loading_options.*` lists and the `pcv-bus` seat bands were added on 2026-12-11 with `confirm` flags.)
- Named maker and checker users for tariff imports (placeholders above).

## 4. Not seeded

- Roles are a CHECK list on `iam.user_roles`; the permission matrix is code (doc 04 §8). Fuels, zones, age codes and variants are code and CHECK constraints (doc 05). The state and union-territory list is a code constant (doc 04 §10).
- Non-production environments additionally get synthetic partners and policies only (doc 10 §8); the runner does not create them.
