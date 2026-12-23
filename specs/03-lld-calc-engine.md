# 03 — LLD: Calculation Engine

Pure TypeScript calculation engine (`calc-core`, doc 13 §4). Where rule variants exist, the chosen behaviour is listed in §9. The engine is cut into units CC-01 to CC-13 in [doc 15](15-units-calc-core.md).

## 1. Design

```text
calc-core (pure TypeScript package, no I/O; `decimal.js` is the only runtime dependency, C-13)
├─ domain/     Money (decimal, 2 dp), Percent (decimal, 3 dp), Age, Zone, Fuel, VehicleClass, PolicyVariant
├─ request/    QuoteRequest (typed), validateRequest (driven by Capability)
├─ tariff/     RateCard (immutable), RegulatoryGuideline, InsurerOverrideCard, RateCardRegistry, ParamBag
├─ pipeline/   Step interface + one module per step, buildPipeline (per vehicle class)
├─ tax/        TaxGroup, computeTax
├─ rounding/   RoundingPolicy (strategy)
└─ result/     Breakdown, Line, Totals, Meta
```

```ts
interface Step {
  code: string;
  applies(c: Context): boolean;   // capability + variant + inputs
  run(c: Context): void;          // appends Lines, sets context vars
}
interface TariffBundle {            // what GET /tariff/bundle serves for one date
  rateCard: RateCard;              // published card whose valid_during contains asOf
  guideline: RegulatoryGuideline;  // published guideline for asOf (required: a quote always records one)
  insurerOverride?: InsurerOverrideCard; // published override of request.insurer_id for asOf, if any
}
interface CalcOptions { asOf: string; rounding: RoundingPolicyCode }  // asOf = IST date YYYY-MM-DD
function calculate(request: QuoteRequest, bundle: TariffBundle, options: CalcOptions): CalcResult; // pure
```

- `Context` holds: validated request, `Capability`, `RateCard`, `RegulatoryGuideline`, optional `InsurerOverrideCard`, `ParamBag` (constants), `Lines[]`, running accumulators (`odBeforeNcb`, `odAfterNcb`, `totalOd`, `totalTp`), rounding policy.
- **Pipeline order is code, parameters and regulatory bounds are data** (ADR-02). Pipelines are assembled per class from the capability's `steps` list so a new class is mostly configuration.
- **No silent zeros.** Missing rate/param → `MissingTariffError` (HTTP 422 `tariff_missing`), never `0`.
- **No illegal overrides.** An insurer override targeting a `locked` statutory item or exceeding guideline bounds → `GuidelineViolationError` (HTTP 422 `guideline_violation`).
- Engine is deterministic given `(request, rate card id, guideline id, insurer override id, engine version, rounding policy)`; all are stored in `Meta`.

## 2. Inputs

Single typed request (`QuoteRequest`) with explicit booleans.

| Field | Type | Applies to | Notes |
| --- | --- | --- | --- |
| `vehicle_class` | enum slug | all | see doc 01 §4.3 |
| `policy_variant` | `comprehensive` \| `liability_only` \| `own_damage_only` (SAOD: two-wheeler and private car only) | per capability `variants` | `own_damage_only` skips TP steps. A new two-wheeler or private car on `comprehensive` is the bundled product: one-year OD with 5-year or 3-year TP |
| `fuel` | `non-ev` \| `ev` (+`bio-fuel` GCV-4W TP only, `cng` candidate) | all except misc-d | |
| `zone` | `A`\|`B`\|`C` | comp only; allowed set per class | per-class validation |
| `vehicle_age` | `new`, 1..10, `over10` | all | age rounded **up** to whole years (5 years 3 months is 6), because tariff slabs are "not exceeding N years"; `new` = not yet registered |
| `cc_band` / `kw_band` | int 1..4 (2W) / 1..3 (car, taxi) | 2W, PCV-2W, car, taxi | non-EV→cc, EV→kW |
| `vehicle_subclass` | `private`/`public`/`school`/`upto6`/`6to17`/`gt17` | GCV-3W/4W, PCV-3W, bus | must be valid for class |
| `gvw_kg` | int | GCV-4W (required; no silent default) | TP index + surcharge |
| `miscd_type` | enum(5) | misc-d | `tractor_with_trailer`, `tractor_without_trailer`, `hearses`, `ambulance`, `construction_equipment` |
| `idv` (IDV classes) / `sum_insured` (others) | decimal | comp | exposed as `insured_value` with `basis` from capability; optional `FR-K9` helper computes IDV from ex-showroom price and the age depreciation schedule (5 / 15 / 20 / 30 / 40 / 50% for up to 6 months / 1 / 2 / 3 / 4 / 5 years; beyond 5 years by agreement, so no figure is suggested), held as rate-card parameters `p.idv_depreciation_percent.*` (not yet in the seed, doc 09 §3), with user override |
| `ncb_pct` | {0,20,25,35,45,50}; legacy {55,65} only when the rate card lists them | comp and SAOD, age≥1 or enabled transfer on `new` | age `over10` allowed; NCB on a `new` vehicle (transfer from a previous vehicle) requires explicit selection (OQ-48) |
| `adjustment` | `{type: loading|discount, pct}` | comp | loading ∈{0,10,15,20,25}; discount 0..100 |
| `voluntary_deductible` | {0,500,750,1000,1500,3000} | private-2w comp | |
| `addons` (incl. `zero_dep`) | `{zero_dep, engine_protector, consumable, rti, towing_rsa, ncb_protect, ev_battery_protect}` (`amount` or `pct_of_idv`/`pct_of_od`) | comp, if enabled | manual ₹ amounts + optional `% of IDV` / `% of Base OD` helpers per insurer override/param (`FR-K10`), with user override; each emitted as a distinct line |
| `accessories_value` | decimal | comp | EV allowed |
| `cng_lpg_kit` | `none`/`inbuilt`/`external` + `kit_value` (external) | per capability, non-EV | GCV-4W included |
| `cpa_amount` | decimal | all (TP variants) | no default is seeded: the user enters it, or it is prefilled from `p.cpa_default_amount` once the owner supplies one (doc 09 §3) |
| `pillion_pa` | bool | private-2w | |
| `paid_driver` | bool | `two-wheeler-pcv` only (IMT 28) | `p.paid_driver = 50` (OQ-12). Never offered together with `ll_employees` for one class: the two describe the same people (§9) |
| `passenger_cover` | `{required: bool}` (pcv-2w) / `{count, pa_sum_insured}` (car 1L/2L) / `{count}` (taxi, pcv-3w, bus) | per capability | |
| `ll_employees` | int 0..max | per capability | legal liability to paid driver, conductor, cleaner or employees, ₹50 each (IMT 29 private car; IMT 39 goods vehicles; IMT 40 passenger commercial vehicles). Max (product limits, not tariff values): gcv-3w 2; gcv-4w/pcv-3w/misc-d/bus 5; car/taxi 1 |
| `geo_extension` | bool (IMT-1) | gcv/pcv/misc-d/car/taxi | amount 500 comp / 100 LO |
| `imt23` | bool | gcv-3w/4w, pcv-3w, bus, misc-d | |
| `miscd_imt` | `{imt34: od|net|tp, imt44, imt46: {passengers}, imt47}` | misc-d | |
| `insurer_id` | uuid (optional) | all | selects published `InsurerOverrideCard` if present; falls back to base rate card |
| insured name, vehicle no. | strings | quote persistence only | not engine inputs |

## 3. Capability metadata (drives UI + validation)

Typed code in calc-core, one object per vehicle class, versioned with the engine (doc 05 §3, §12: there is no `class_capabilities` table); served by `GET /vehicle-classes/{slug}/schema`. A guideline can switch a capability off or bound it for a period (`guideline_override_rules.target_kind = 'capability'`); it cannot add one the code does not have.

```json
{
  "class": "gcv-four-wheeler", "insured_value_basis": "sum_insured",
  "zones": ["A","B","C"], "fuels": ["non-ev","ev"],
  "age_slabs": "commercial",                       // upto5 | 6-7 | >7 (JSON shown with comments)
  "subclass": {"field":"vehicle_class","options":["private","public"]},
  "bands": null, "gvw": true,
  "variants": ["comprehensive","liability_only"],
  "features": {
    "ncb": true, "adjustment": true, "zero_dep": true, "accessories": {"fuels":["non-ev","ev"]},
    "cng_kit": {"fuels":["non-ev"]}, "imt23": true, "geo_extension": true,
    "ll_employees": {"max": 5}, "passenger_cover": null, "gvw_surcharge": true
  },
  "steps": ["od_rate","tp_rate","accessories","cng_kit","gvw_surcharge","imt23","ncb","adjustment",
            "addons","tp_items","loading","gst"]
}
```

The feature matrix is calc-core code and is the single source for UI visibility, the options endpoint and request validation (no parallel lists to keep in sync).

## 4. Pipeline (ordered)

All amounts decimal. Parameter keys (`p.*`) come from `ParamBag` (effective-dated, class-scoped). Each step appends **Lines**: `{code, label, section: OD|TP|OTHER, base, rate, amount, tax_group}`.

| # | Step code | Applies | Computation | Params |
| --- | --- | --- | --- | --- |
| 1 | `od_rate` | comp | `rate = OD[class,zone,fuel?,age_slab,band/subclass]`; `basic_od = insured_value × rate / 100`. LO → 0 (no zone needed) | rate card `own_damage_rates` |
| 2 | `tp_rate` | `comprehensive`, `liability_only` (skipped for `own_damage_only`) | lookup per class: 2W `new`→5-yr col else 1-yr; car `new`→3-yr else 1-yr; PCV-2W/taxi/commercial `new`→**capability `new_tp_tenure`** (configurable per class, 1-yr default for commercial); bus `[fuel][class]`; misc-d by type (tractor+trailer = sum); PCV-3W/GCV-3W `[class][fuel]`; GCV-4W index by GVW band (0-7.5t,7.5-12,12-20,20-40,>40t) | `tp_rates` |
| 3 | `voluntary_deductible` | private-2w comp | `pct = {500:5,750:10,1000:15,1500:20,3000:25}[ded]`; `vd = min(basic_od×pct, cap{5:50,10:75,15:125,20:200,25:250})`; line is negative OD | `p.voluntary_deductible_percent.*`, `p.voluntary_deductible_cap.*` |
| 4 | `miscd_imt46_47` | misc-d | hearse+IMT46: `passengers × 115` → **TP**; ambulance+IMT46: `× 60` → TP; construction+IMT47: `0.5% × insured_value` → **OD** (pre-NCB) | `p.imt46_hearse=115`, `p.imt46_ambulance=60`, `p.imt47_percent=0.5` |
| 5 | `cng_kit` | per capability (`private-car`, `pcv-taxi`, `pcv-3w`, `pcv-bus`, `gcv-3w`, `gcv-4w`), non-EV | `inbuilt`/`external`: TP `60` (`STD` 18% GST, charged on both comp & LO); `external` & comp/SAOD: OD `kit_value × 4%` (pre-NCB; `OQ-13`); `inbuilt` & comp/SAOD (kit value not separately known): OD `basic_od × 5%` (pre-NCB; tariff IMT 25 *(confirm)*) | `p.cng_third_party=60`, `p.cng_own_damage_percent=4`, `p.cng_inbuilt_own_damage_percent=5` |
| 6 | `accessories` | comp | `value × 4%` → OD (pre-NCB). 4% is the tariff rate for electrical and electronic fittings; non-electrical accessories at the vehicle OD rate are not separated in v1 *(confirm)* | `p.accessories_percent=4` |
| 7 | `gvw_surcharge` | gcv-4w comp | if `gvw>12000`: `ceil((gvw−12000) / 100) × 27` → OD (pre-NCB; ₹27 for each 100 kg **or part thereof**) | `p.gross_vehicle_weight_surcharge_above_kg=12000`, `p.gross_vehicle_weight_surcharge_per_100kg=27` |
| 8 | `imt23` | per capability, comp | `basic_od × 15%` → OD (pre-NCB); base configurable via `p.imt23_base` / insurer override (`basic_od` default, OQ-08) | `p.imt23_percent=15`, `p.imt23_base=basic_od` |
| 8a | `bus_passenger_load` | pcv-bus comp | flat OD line by declared passenger seats (up to 18 / 19–36 / 37–60 / above 60), added pre-NCB (§9, `OQ-10`) | `p.own_damage_passenger_load.*` |
| 9 | `ncb` | comp or SAOD, age≥1 or enabled transfer on `new` | `ncb = Σ(OD lines so far) × ncb_pct/100`; line is negative OD. Base includes accessories, CNG-OD, GVW, IMT23/47, **net of voluntary deductible** | `p.ncb_options` |
| 10 | `commercial_discount` | comp, adjustment=discount | `cd = (OD after NCB) × pct/100` | — |
| 11 | `addons` | comp, add-ons enabled | each selected add-on (`zero_dep`, `engine_protector`, `consumable`, `rti`, `towing_rsa`, `ncb_protect`, `ev_battery_protect`) priced from manual `amount` or optional `pct_of_idv` / `pct_of_od` (`p.addons.*` / insurer override, user override wins), emitted as a distinct `OD` / `section_4_od` line; **not** subject to NCB/discount; included in loading base and in `STD` 18% base | `p.addons.*` |
| 12 | `miscd_imt34_44` | misc-d tractor | IMT34: `od`→`OD_before_cd × 25%`; `net`→`(total_od+basic_tp) × 25%`; `tp` (with trailer)→`(tractor_tp+total_od) × 25%`. IMT44 `net` only: `(total_od+basic_tp) × 25%`. → **TP** | `p.imt34_percent=25`, `p.imt44_percent=25` |
| 13 | `tp_items` | all | TP lines: basic TP; CNG TP 60; IMT46/34/44; **CPA** (`cpa_amount`); **pillion** `70` (private-2w); **passenger covers** (bus `n×per_pax[fuel][class]`; taxi `n×per_pax[fuel][band]`; PCV-3W `n×pax[class][fuel]`; car `n×50` for ₹1L or `n×100` for ₹2L; PCV-2W single `passenger_required` 493 EV / 580 non-EV, not × count: OQ-12); **LL employees** `n × 50`; **paid driver** `50` (`two-wheeler-pcv`, IMT 28); **geo IMT-1** `500` comp / `100` LO | `p.pillion_personal_accident=70`, `p.legal_liability_per_employee=50`, `p.geo_comp=500`, `p.geo_lo=100`, `p.paid_driver=50`, car PA 50/100 |
| 14 | `net_before_loading` | — | `net = total_od + total_tp` | |
| 15 | `loading` | comp, adjustment=loading | `loading = total_od × pct/100` where `total_od` **includes add-ons (step 11)**; adds to net | `p.loading_options={0,10,15,20,25}` |
| 16 | `gst` | all | per-line `tax_group` (see §5) | `tariff.tax_rules` of the card |
| 17 | `final` | — | `final = net + gst` | |

Notes:

- A TP amount worked out in an earlier step (CNG TP in step 5, IMT 46 in step 4, IMT 34/44 in step 12) is held in the context and emitted **once**, as a line of step 13; steps 4, 5 and 12 emit only their OD lines.
- Loading (step 15) is a line of section `OTHER`, shown below the sections (quote-flow-rules §5); `net_premium = total_od + total_tp + loading`.
- Steps 5–8a add to `odBeforeNcb`; step 9 reads that accumulator. Step 11 happens **after** NCB/CD by design, so flat add-ons are not discounted (by design).
- `total_od = odAfterNcb − cd + addons`; loading base is `total_od` (after add-ons).
- Per-step intermediate values are exposed as lines.

## 5. Tax groups

Each Line carries `tax_group`, resolved from the rate card's `tariff.tax_rules` (doc 05 §4: exact `(class, line)`, then `(class, *)`, then `(*, line)`, then `(*, *)`; a miss is an error). Tax rules have no dates of their own: they are part of the card, so a GST change is a new card (`RC-2025-09` carries the 5% of the table below).

| Group | Contents | Rate (effective-dated) |
| --- | --- | --- |
| `STD` | all OD lines, add-ons, loading, PCV-3W, CPA, LL, geo ext, paid driver, passenger covers, CNG TP/OD, IMT TP items | 18% |
| `GOODS_TP` | basic TP of GCV-3W / GCV-4W | 12% (until `2025-09-21`); **5%** (from `2025-09-22`, 56th GST Council) |

GCV rule: `GST = (total_od + cpa + ll + geo + cng_tp + loading) × 18% + basic_tp × goods_tp_rate` (`12%` pre-`2025-09-22`, `5%` from `2025-09-22`). Every TP line carries an explicit group (`STD` by default, `GOODS_TP` for GCV-3W/4W basic TP); PCV-3W and CNG TP stay in `STD` (18%) per OQ-03.

Statutory rates change; no rate is hard-coded (they are rows of the card, and the card is effective-dated).

## 6. Rounding and NCB configuration (ADR-08, OQ-48, OQ-49)

For each quote or comparison column, use an allowed explicit selection (OQ-05), otherwise the applicable insurer override, then the rate-card default, then `LINE_HALF_UP`. Resolve each default against the quote date. Preserve the effective policy in the quote snapshot for replay.

The transferable NCB option defaults to off. Include the effective capability in the tariff bundle for online and offline validation. For `new`, accept positive NCB only on eligible own-damage coverage when the capability is enabled and the user selects transfer. Apply the same card percentage list as for renewals. The server rechecks the capability when saving a quote.

| Policy | Behaviour | Use |
| --- | --- | --- |
| `LINE_HALF_UP` *(default)* | each Line rounded to 2 dp HALF_UP when created; totals = sum of rounded lines; GST per group rounded once | production default (PDF lines add up exactly) |
| `END_HALF_UP` | full precision internally, round displayed values and totals at the end (with an explicit `round_off` line if rounded lines differ) | user-configurable option |
| `WHOLE_RUPEE_HALF_UP` | 2 dp lines + explicit `round_off` line (at most ₹0.50 either way) on the final payable total to the nearest ₹1 | user-configurable option (insurer schedule style) |

Authority: the tariff convention is whole rupees (the India Motor Tariff rounds each OD and liability premium component to the nearest rupee, and the MoRTH rules state TP premiums in whole rupees); CGST Act s.170 rounds the tax amounts payable under that Act to the nearest rupee and is not a rule for the premium total. The 2 dp default is a presentation choice of this illustrator (`OQ-05`).

Rounding is user-configurable (`FR-K6`, OQ-05) via user/quote settings, recorded in `meta.rounding` on every quote; the PDF/UI always make displayed lines sum to the final total.

## 7. Rate-card model (see doc 05 §4 for the PostgreSQL DDL)

The stored model is doc 05 §4 (names there are normative). In memory the engine sees three immutable documents:

```text
RateCard            tariff.cards (rate_card_code, valid_during, checksum) with its content:
                      bands, own_damage_rates, third_party_amounts, parameters (the p.* keys), tax_rules
RegulatoryGuideline tariff.guideline_cards (guideline_code, valid_during, checksum) with
                      guideline_override_rules  (class|*, target_kind, target_key, locked|bounded|overridable, min?, max?)
                      guideline_disclosure_rules (class|*, premium_line_code|*, section code, label, sort, mandatory, option form)
InsurerOverrideCard tariff.insurer_override_cards (insurer, override_code, valid_during, guideline, checksum) with
                      insurer_own_damage_overrides (cell key, rate_percent | discount_percent, value)
                      insurer_parameter_overrides  (class|*, parameter_key, value, unit)
```

There is no separate tax table and no `effective_from`/`effective_to` pair: every row belongs to a card and the card carries `valid_during`.

## 7A. Common Regulatory Guideline Config & Per-Insurer Overrides (FR-C5, FR-C7)

To absorb IRDAI/MoRTH regulatory changes (such as the de-notification of the erstwhile tariffs from 2024-04-01, after which own-damage rates, discounts and NCB slabs are market convention rather than statute, and the four-layer structure for private cars and two-wheelers, circular `IRDAI/CIR/MOT/10/2026` of 2026-11-02, in force 2026-12-15) and allow insurer-specific pricing without duplicating code or breaking statutory rules:

1. **Common Regulatory Guideline Config (`RegulatoryGuideline`, effective-dated, immutable when published)**:
   - **Override policy (`guideline_override_rules`)**: declares what each insurer is allowed to change per `(vehicle_class_code | '*', target_kind, target_key)`:
     - `locked`: statutory items insurers may **never** override (`third_party_amount` basic TP and per-passenger TP, which are MoRTH rules; `tax_rules`, which are GST law; the presence of the mandatory owner-driver PA cover).
     - `bounded`: items insurers may override only within `[min_value, max_value]` (e.g. `od_discount_percent` within `[0, 90]`, `own_damage_rate` bounds, NCB slab percentages, `addons.*` caps). Since de-notification these are market convention, so the bounds are the intermediary's policy, not law.
     - `overridable`: market-driven items insurers may freely set (e.g. insurer-specific add-on rates/toggles, voluntary deductible offerings, loading tiers).
   - **Disclosure & rule-change config (`guideline_disclosure_rules`)**: maps each `premium_line_code` (or `'*'` default) to an effective-dated `disclosure_section_code` + label + `is_mandatory` + `is_option_form_required`:
     - Legacy/2-section regime: `OD` (`A. Own Damage`) and `TP` (`B. Liability`).
     - IRDAI four-layer regime (`IRDAI/CIR/MOT/10/2026`, from 2026-12-15, **`two-wheeler` and `private-car` only**): `section_1_tp` (Liability to Third Parties, mandatory), `section_2_occupant_ll` (Legal Liability to Occupants or Pillion Rider including Employees of the Insured, optional), `section_3_pa` (Personal Accident: mandatory for the owner-insured, optional for occupants, pillion and other drivers), `section_4_od` (Loss of or Damage to the Vehicle Insured, optional). The circular also requires a completed option form and a customer information sheet; the PDF marks which optional sections were chosen. Every other class keeps the two-section layout: in a passenger-carrying commercial vehicle the per-passenger amount is part of the statutory TP premium and stays in the liability section.
   - **Rule lookup**: for a target the engine takes the exact `(class, target_kind, target_key)` rule, then `(class, kind, *)`, then `(*, kind, key)`, then `(*, kind, *)`; when no rule exists the target is treated as `locked` (fail closed). A `capability` rule switches a capability off with `locked` and `max_value = 0`, or bounds a numeric limit of it with `bounded` *(confirm)*.
   - **Validation gate**: an `InsurerOverrideCard` cannot leave `draft` if any row targets a `locked` rule or falls outside `[min_value, max_value]` of the active guideline. `calculate()` enforces the same check at runtime.

2. **Per-Insurer Override Card (`InsurerOverrideCard`, effective-dated per `insurer_id`, immutable when published)**:
   - Optional per insurer. When `insurer_id` is omitted or has no published override for `asOf`, `calc-core` uses the base `RateCard` (flagged `pricing_source: "base_tariff"`).
   - When an active `InsurerOverrideCard` exists:
     - `od_rate` resolves the exact/wildcard `insurer_own_damage_overrides` row (either a replacement `rate_percent`, or an insurer `discount_percent` that reduces the base OD rate: `rate × (1 − discount ÷ 100)`, kept at 3 dp *(confirm: reduced rate rather than a separate discount line)*) if permitted by the guideline; otherwise uses `RateCard.own_damage_rates`.
     - `ParamBag` merges permitted `insurer_parameter_overrides` over base `tariff.parameters`.
     - Statutory `third_party_amounts` and `tax_rules` always come from the base `RateCard` when `locked` by the guideline.
   - Structural rule changes requiring a *new formula* add a `Step` implementation in `calc-core` behind a capability step code; rule changes affecting rates, bounds, taxes, or section/disclosure grouping ship purely through a new `RateCard` / `RegulatoryGuideline` / `InsurerOverrideCard`.
Fuel lookup: a cell the tariff does not split by fuel is stored with `powertrain` `'-'` (all OD rates, misc-d TP); the engine looks up the exact fuel first, then `'-'`. No row is duplicated per fuel.
Age-slab mapping: 2W/PCV-2W/car: `new`,1-5→`upto5`, 6-10→`5to10`, over10→`above10`; taxi, bus, misc-d, PCV-3W, GCV: ≤5→`upto5`, 6-7→`5to7`, >7→`above7`; `new`→first slab, `old`→last slab.
Band semantics follow the tariff wording "exceeding the lower edge, not exceeding the upper edge": 2W cc 1: up to 75, 2: above 75 to 150, 3: above 150 to 350, 4: above 350; kW 1: up to 3, 2: above 3 to 7, 3: above 7 to 16, 4: above 16; car/taxi cc 1: up to 1000, 2: above 1000 to 1500, 3: above 1500; kW 1: up to 30, 2: above 30 to 65, 3: above 65; GVW 0: up to 7500, 1: above 7500 to 12000, 2: above 12000 to 20000, 3: above 20000 to 40000, 4: above 40000 kg. A band is therefore `lower_bound < value ≤ upper_bound`; the seed and migration 0004 currently use `[lower, upper)`, which puts a 150 cc, 1000 cc or 30 kW vehicle one band too high, and are to be changed (doc 11 §3).

**Seeding**: tariff seed data lives in specs/reference/tariff-2022-23-seed.json. Load it with a script (do not retype) into rate card `RC-2022-23`; keep known-suspect values flagged (`needs_review` in the seed file, stored as `is_review_required = true`; the seed runner maps the extraction-format keys and abbreviated codes to the database names) and publish a validation report (§10).

Sanity ranges for the validator are derived from the verified card, not typed here: the ranges once listed in this section encoded values that the public-source check found wrong (`reference/tariff-verification.md`).

## 8. Output

```json
{
  "meta": {
    "engine": "2.0.0",
    "rate_card": "RC-2022-23", "rate_card_checksum": "…",
    "guideline_checksum": "…",
    "guideline": "IRDAI-BASE-2022",
    "insurer_id": null,
    "insurer_override": null,
    "pricing_source": "base_tariff",
    "as_of": "2023-06-01",
    "rounding": "LINE_HALF_UP",
    "currency": "INR"
  },
  "inputs": { "...echo of validated request..." },
  "lines": [
    {"code":"basic_od","label":"Basic Own Damage","section":"OD","disclosure_section":"od","base":"100000.00","rate":"1.260","amount":"1260.00","tax_group":"STD"},
    {"code":"imt23","section":"OD","disclosure_section":"od","amount":"189.00","tax_group":"STD"},
    {"code":"ncb","section":"OD","disclosure_section":"od","rate":"25","amount":"-362.25","tax_group":"STD"},
    {"code":"basic_tp","section":"TP","disclosure_section":"tp","amount":"2539.00","tax_group":"STD"}
  ],
  "totals": {
    "total_od": "1086.75",
    "total_tp": "6231.00",
    "disclosure_sections": [
      {"code":"od","label":"A. Own Damage","amount":"1086.75","is_mandatory":false},
      {"code":"tp","label":"B. Liability","amount":"6231.00","is_mandatory":true}
    ],
    "net_premium": "7317.75",
    "gst": [{"group":"STD","base":"7317.75","rate":"18","amount":"1317.20"}],
    "gst_total": "1317.20",
    "final_premium": "8634.95"
  },
  "warnings": []
}
```

The example is vector G1 (doc 10) as of 2023-06-01 on the seed as it stands; lines for passengers and employee liability are omitted for brevity. An invalid combination is an error (§11), never a warning; `warnings` carries only non-blocking notes such as a rate cell flagged `is_review_required`.
Display grouping for PDF/UI follows `totals.disclosure_sections[]` from the active `RegulatoryGuideline` (**A. Own Damage / B. Liability**, or the IRDAI four-layer **Sections I–IV** for two-wheeler and private car from 2026-12-15), plus GST and **Total incl. GST**. Totals are exact sums of the displayed lines.

## 9. Decisions on rule variants

- IMT23 base: basic OD only by default (configurable via `p.imt23_base`; OQ-08).
- Voluntary deductible for 4W and above: not offered (a product decision; the tariff also has a private-car table).
- NCB base for 2W: OD − voluntary deductible + all OD items.
- PCV-Bus OD passenger loading: 350/450/550/680 by declared passenger seats ≤18/19-36/37-60/>60 (excl. employees), added pre-NCB from `p.own_damage_passenger_load.*` (OQ-10).
- PCV-3W GST: by tax group (OQ-03).
- 2W EV TP 3-7 kW: 607.
- Rounding: policy flag (§6).
- PCV-2W passenger cover: single `passenger_required` flat TP rate 493 EV / 580 non-EV (OQ-12); `paid_driver = ₹50` is IMT 28 Legal Liability to Paid Driver, offered for `two-wheeler-pcv` only. Other classes use `ll_employees` (IMT 29, 39 or 40 by class), which already counts the driver, so the two inputs are never both offered for one class (no double charge).
- Electrical 2W PA: a normal TP line with a tax group.
- TP tariff: effective-dated rate cards.
- Suspect rate cells (Misc-D OD zones B/C, taxi 5–7 years, passenger three-wheeler and bus TP, private-car 1-year TP and zone A OD): listed with the values found in public sources in `reference/tariff-verification.md`; the tariff owner confirms before first release.
- NCB for `over10`: allowed (NCB irrespective of age; OQ-08).

## 10. Validation of the imported tariff

On rate-card import the system runs checks and blocks activation on errors, warns on suspicious data:

1. Completeness: every (class, zone, fuel, slab, band) combination required by capability has a rate.
2. Monotonicity: OD% non-decreasing with age slab and band within zone (warning only: the gazette itself is non-monotonic for GCV-4W private-carrier TP).
3. Zone ordering: A ≥ B ≥ C (flags Misc-D B > A).
4. EV ≤ non-EV TP (warning only: the e-cart private/public inversion is genuine).
5. Diff against previous card with % change report for human sign-off.
6. Types: numeric, no strings.

## 11. Error model

| Code | HTTP | Cause |
| --- | --- | --- |
| `validation_failed` | 422 | field errors keyed by field, from capability |
| `tariff_missing` | 422 | no rate for combination as-of date |
| `no_active_rate_card` | 503 | misconfiguration |
| `guideline_violation` | 422 | insurer override targets a `locked` statutory item or exceeds guideline bounds |
| `unsupported_combination` | 422 | e.g. zone C for 2W |

## 12. Performance and caching

Active rate card loaded once per process (browser: IndexedDB-cached, ETag; Node: in-memory), keyed by `(card id, checksum)`; invalidated when a card, guideline or override is published or when the date changes (the bundle is keyed by as-of date). Pipeline is O(steps) with no I/O after load; target < 5 ms CPU per calculation.

## 13. Testing hooks

See doc 10 (Vitest): golden vectors, property tests (monotonicity: higher NCB ⇒ lower premium; LO ⇒ OD = 0), snapshot recompute test (stored quote recomputes identically from `meta`).
