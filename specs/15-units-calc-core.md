# 15 — Unit Designs: calc-core and shared packages

HLD and LLD of the units `CC-01` to `CC-13` (`packages/calc-core`), `CD-01` (`contract-domain`) and `DT-01` (`packages/domain-types`), as catalogued in [doc 14](14-module-dependency.md) §3.1. Docs 03 (engine rules), 05 (stored model) and 10 (tests) remain the rule source and win on any conflict; this document says where each rule lives and what it may call.

Layout: `packages/calc-core/src/<unit>/`, one folder per unit, each exporting only through its `index.ts`; `packages/calc-core/src/index.ts` re-exports the public surface of CC-01, CC-03 to CC-06, CC-10, CC-11 and CC-12. The package is pure TypeScript with no I/O; `decimal.js` is its only runtime dependency (C-13). Money is 2 dp, percentages 3 dp, never floats. No rate, amount or tax percentage is written in this package: every number comes from the tariff bundle.

---

## CC-01 `domain` — Money, Percent, enums and value types shared by every other unit

**HLD:**

- **Purpose:** one definition of money, percentage and the closed vocabularies, so no unit handles a `number` for money or a free string for a code.
- **Owns:** `Money`, `Percent`, the enums below, `IsoDate`.
- **Public interface:**
  - `Money`, `Percent` (immutable value types)
  - `VehicleClass`, `PolicyVariant`, `Zone`, `Fuel`, `Powertrain`, `VehicleAge`, `Section`, `RoundingPolicyCode`
  - `IsoDate`, `parseIsoDate`, `compareIsoDate`
  - `fuelToPowertrain`, `ageToYears`
- **Depends on:** `decimal.js` · **Used by:** CC-02 to CC-13, COM-03, WEB-04, WEB-05
- **Requirements:** FR-K6, ADR-08, doc 05 §0 (types, vocabulary) · **Phase:** P1

**LLD:**

- **Files:** `domain/money.ts`, `domain/percent.ts`, `domain/enums.ts`, `domain/date.ts`, `domain/index.ts`

```ts
class Money {                       // wraps a Decimal; never exposes number
  static of(value: string): Money;  // accepts "1234.5", rejects NaN, exponent form, more than 2 dp unless `raw`
  static raw(d: Decimal): Money;    // full precision, used inside END_HALF_UP
  plus(m: Money): Money; minus(m: Money): Money; negate(): Money;
  times(p: Percent): Money;         // amount × percent / 100, full precision
  timesInt(n: number): Money;       // n must be a safe integer
  roundHalfUp(dp: 0 | 2): Money;
  isZero(): boolean; isNegative(): boolean; cmp(m: Money): -1 | 0 | 1;
  toString(): string;               // always 2 dp, e.g. "8634.95"
}
class Percent { static of(value: string): Percent; toString(): string /* 3 dp */; }
type VehicleClass = "two-wheeler" | "two-wheeler-pcv" | "private-car" | "pcv-taxi" | "pcv-three-wheeler"
                  | "pcv-bus" | "gcv-three-wheeler" | "gcv-four-wheeler" | "misc-d";
type PolicyVariant = "comprehensive" | "liability_only" | "own_damage_only";
type Zone = "A" | "B" | "C";
type Fuel = "non-ev" | "ev" | "bio-fuel";                      // request vocabulary
type Powertrain = "electric" | "non_electric" | "bio_fuel" | "-"; // tariff vocabulary
type VehicleAge = "new" | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | "over10";
type Section = "OD" | "TP" | "OTHER";
type RoundingPolicyCode = "LINE_HALF_UP" | "END_HALF_UP" | "WHOLE_RUPEE_HALF_UP";
type IsoDate = string;              // YYYY-MM-DD, IST calendar date
```

- **Behaviour:**
  1. `Money` and `Percent` are constructed from decimal strings only; a JS `number` argument is a type error. `decimal.js` is configured once (`precision` 40, `rounding` `ROUND_HALF_UP`) in this unit and nowhere else.
  2. `toString()` of `Money` prints exactly 2 dp; `Percent` prints exactly 3 dp. Serialisation uses these strings.
  3. `fuelToPowertrain`: `ev → electric`, `non-ev → non_electric`, `bio-fuel → bio_fuel`. Booking fuels (`petrol`, `diesel`, `cng_lpg`, `electric`) are mapped by the caller (POL/COM), not here.
  4. `ageToYears`: `new → 0`, `n → n`, `over10 → 11`. The age is the age rounded **up** to whole years (doc 03 §2).
  5. `IsoDate` comparison is string comparison after format validation (`^\d{4}-\d{2}-\d{2}$` and a real calendar date); no `Date` object and no time zone is used.
- **Errors:** `RangeError` on a malformed decimal or date (programming error; request input is validated in CC-06 before it reaches here).
- **Tests:** round-trip of strings; HALF_UP at `.005`; `0.1 + 0.2` equals `0.30`; rejection of `number`, `"1e3"`, `"1.234"` for 2 dp money; date validation (`2026-02-30` rejected).

---

## CC-02 `rounding` — The three rounding policies as strategies

**HLD:**

- **Purpose:** make rounding a declared policy that every line, tax amount and total passes through (ADR-08).
- **Owns:** the `RoundingPolicy` interface and its three implementations.
- **Public interface:**
  - `RoundingPolicy`
  - `getRoundingPolicy(code)`
- **Depends on:** CC-01 · **Used by:** CC-07, CC-08, CC-09
- **Requirements:** FR-K6, ADR-08, OQ-05, OQ-49 · **Phase:** P1

**LLD:**

- **Files:** `rounding/policy.ts`, `rounding/index.ts`

```ts
interface RoundingPolicy {
  code: RoundingPolicyCode;
  line(amount: Money): Money;        // applied when a Line is created
  tax(amount: Money): Money;         // applied once per tax group
  finalise(lines: Line[], net: Money, gstTotal: Money): { roundOff?: Money; final: Money };
}
function getRoundingPolicy(code: RoundingPolicyCode): RoundingPolicy;
```

- **Behaviour:**

| Policy | `line` | `tax` | `finalise` |
| --- | --- | --- | --- |
| `LINE_HALF_UP` (default) | 2 dp HALF_UP | 2 dp HALF_UP, once per group | `final = net + gstTotal`; no round-off line |
| `END_HALF_UP` | full precision | full precision | displayed lines and totals are rounded to 2 dp at the end; if the rounded lines do not sum to the rounded total, `roundOff` = the difference |
| `WHOLE_RUPEE_HALF_UP` | 2 dp HALF_UP | 2 dp HALF_UP | `final` = `net + gstTotal` rounded to 0 dp HALF_UP; `roundOff` = the difference (at most ₹0.50 either way) |

  1. `roundOff`, when present, becomes a line with code `round_off`, section `OTHER`, no tax group (it is not taxed) (CC-08).
  2. After `finalise`, displayed lines plus GST plus `round_off` always sum to `final` (doc 03 §6).

- **Errors:** `RangeError` on an unknown code.
- **Tests:** each policy on a fixed line set; `.005` boundaries; whole-rupee at `.49`, `.50`; invariant "displayed lines sum to final" for all three.

---

## CC-03 `tariff` — In-memory rate card and its lookups

**HLD:**

- **Purpose:** the immutable in-memory form of one rate card (doc 05 §4) and the only code that reads rates, amounts, parameters and tax rules from it.
- **Owns:** `RateCard`, `ParamBag`, the lookup functions, the canonical serialisation used for the checksum.
- **Public interface:**
  - `RateCard`, `Band`, `OwnDamageRate`, `ThirdPartyAmount`, `Parameter`, `TaxRule`
  - `parseRateCard(json)`, `canonicalise(card)`
  - `resolveBand`, `resolveAgeSlab`, `lookupOwnDamageRate`, `lookupThirdPartyAmount`
  - `ParamBag`, `buildParamBag`
  - `RateCardRegistry`
- **Depends on:** CC-01 · **Used by:** CC-04, CC-07, CC-09, CC-10, CC-11, CC-12, AP-04, TAR-01, TAR-04, WEB-03
- **Requirements:** FR-C3, FR-K5, ADR-03, OQ-36 · **Phase:** P1

**LLD:**

- **Files:** `tariff/rate-card.ts`, `tariff/lookup.ts`, `tariff/params.ts`, `tariff/canonical.ts`, `tariff/registry.ts`, `tariff/index.ts`

```ts
interface RateCard {
  rateCardCode: string; validFrom: IsoDate; validTo?: IsoDate;   // [validFrom, validTo)
  checksum: string;                                             // carried, never computed here
  bands: Band[]; ownDamageRates: OwnDamageRate[]; thirdPartyAmounts: ThirdPartyAmount[];
  parameters: Parameter[]; taxRules: TaxRule[];
}
interface Band { vehicleClass: VehicleClass; bandKind: "age" | "engine_capacity" | "power_output"
                 | "gross_vehicle_weight" | "seating_capacity"; bandCode: string; lower: string; upper?: string; }
function resolveBand(card: RateCard, cls: VehicleClass, kind: Band["bandKind"], value: string): string;
function resolveAgeSlab(card: RateCard, cls: VehicleClass, age: VehicleAge): string;
function lookupOwnDamageRate(card: RateCard, key: { cls; zone; powertrain; subclass; ageSlab; band }): { rate: Percent; isReviewRequired: boolean };
function lookupThirdPartyAmount(card: RateCard, key: { cls; component: string; powertrain; subclass; band; tenureYears: number }): { amount: Money; isReviewRequired: boolean };
interface ParamBag { money(key: string): Money; percent(key: string): Percent; int(key: string): number; has(key: string): boolean; }
function buildParamBag(card: RateCard, cls: VehicleClass, overrides?: Parameter[]): ParamBag;
```

- **Behaviour:**
  1. **Immutability.** `parseRateCard` validates shape, converts every number from its decimal string and deep-freezes the result. Lookups are served from maps built once per card (key = the primary key of doc 05 §4).
  2. **Band rule.** Engine, power and weight bands: `lower < value ≤ upper` (`upper` absent = open ended), the tariff wording "exceeding … not exceeding" (doc 03 §7; M-4). Age bands are whole years after rounding up: `lower ≤ years < upper` on integers, with `new` = 0 in the first slab and `over10` in the last.
  3. **Dimension sentinel.** A dimension that does not apply is `'-'`, never null. Callers pass `'-'` for subclass or band when the class has none.
  4. **Powertrain fallback.** OD and TP lookups try the exact powertrain, then `'-'`. No row is duplicated per fuel.
  5. **Parameters.** `buildParamBag` resolves a key as class row, then `'*'` row; `overrides` (insurer parameter overrides already checked by CC-04) replace the base value. A read of a missing key throws; there is no default value in code.
  6. **Tax rules** are exposed as data; resolution is CC-07.
  7. **Canonical serialisation.** `canonicalise` returns a deterministic UTF-8 string (fixed table order, rows sorted by primary key, fixed key order, numbers as their fixed-scale strings). The SHA-256 over it is computed by the caller (AP-06 / TAR-01); calc-core has no hash function.
  8. **Registry.** `RateCardRegistry` is a plain in-memory map keyed by `(rateCardCode, checksum)`; it holds cards handed to it and does no fetching (the browser loads through WEB-03, Node through TAR-04).
- **Errors:** `MissingTariffError` (`tariff_missing`) for an absent rate, amount, band or parameter; `TariffFormatError` from `parseRateCard` (malformed document).
- **Tests:** every band edge (75/76 cc, 150/151, 1000/1001, 1500/1501, 3 kW, 30 kW, 7500/7501 kg, 12000/12001); age 5 vs 6 and 7 vs 8 per class group; powertrain fallback; class then `'*'` parameter order; missing cell throws, never returns zero; canonical output is byte-identical for two differently ordered inputs.

---

## CC-04 `guideline` — Regulatory guideline, insurer overrides, disclosure sections

**HLD:**

- **Purpose:** apply the regulatory guideline to an insurer override card: decide what may be overridden, merge what is allowed, refuse what is not, and map breakdown lines to disclosure sections.
- **Owns:** `RegulatoryGuideline`, `InsurerOverrideCard`, the override check and merge, the disclosure mapping.
- **Public interface:**
  - `RegulatoryGuideline`, `OverrideRule`, `DisclosureRule`, `InsurerOverrideCard`
  - `parseGuideline(json)`, `parseInsurerOverride(json)`, `canonicalise(doc)`
  - `findOverrideRule`, `checkOverride`, `checkOverrideCard`
  - `resolveOwnDamageRate`, `mergeParameters`, `isCapabilityAllowed`
  - `resolveDisclosureSection`
- **Depends on:** CC-01, CC-03 · **Used by:** CC-08, CC-09, CC-10, CC-11, TAR-02, TAR-03, TAR-04, WEB-03
- **Requirements:** FR-C5, FR-C7, OQ-01, doc 03 §7A · **Phase:** P1

**LLD:**

- **Files:** `guideline/guideline.ts`, `guideline/override-card.ts`, `guideline/check.ts`, `guideline/merge.ts`, `guideline/disclosure.ts`, `guideline/index.ts`

```ts
type TargetKind = "own_damage_rate" | "od_discount_percent" | "third_party_amount" | "parameter" | "tax_rule" | "capability";
interface OverrideRule { vehicleClass: VehicleClass | "*"; targetKind: TargetKind; targetKey: string;
                         mutability: "locked" | "bounded" | "overridable"; min?: string; max?: string; }
interface DisclosureRule { vehicleClass: VehicleClass | "*"; premiumLineCode: string;   // or "*"
                           sectionCode: string; sectionLabel: string; sortOrder: number;
                           isMandatory: boolean; isOptionFormRequired: boolean; }
function findOverrideRule(g: RegulatoryGuideline, cls: VehicleClass, kind: TargetKind, key: string): OverrideRule;
function checkOverrideCard(g: RegulatoryGuideline, o: InsurerOverrideCard): Violation[];
function resolveOwnDamageRate(base: Percent, cell: OdCellKey, g: RegulatoryGuideline, o?: InsurerOverrideCard): { rate: Percent; source: "base_tariff" | "insurer_override" };
function mergeParameters(g: RegulatoryGuideline, cls: VehicleClass, o?: InsurerOverrideCard): Parameter[];
function isCapabilityAllowed(g: RegulatoryGuideline, cls: VehicleClass, capabilityKey: string): boolean;
function resolveDisclosureSection(g: RegulatoryGuideline, cls: VehicleClass, lineCode: string): DisclosureRule;
```

- **Behaviour:**
  1. **Rule lookup** for `(class, kind, key)`: `(class, key)`, then `(class, '*')`, then `('*', key)`, then `('*', '*')` within the kind. The order mirrors the tax-rule order of OQ-36; docs 03 and 05 do not state it for override rules *(confirm)*. No rule found means `locked` (fail closed) *(confirm)*.
  2. **Mutability.** `locked`: any override row for the target is a violation. `bounded`: the value must satisfy `min ≤ value ≤ max` (a missing bound is open). `overridable`: accepted.
  3. **Always locked by the seeded guidelines:** `third_party_amount`, `tax_rule`, the presence of the mandatory owner-driver PA cover. NCB slab percentages are market convention since de-notification and are `bounded`, not statutory (doc 03 §7A).
  4. **OD override.** For a cell, find the insurer row by exact key, then by rows whose dimensions are `'-'` wildcards (most specific first: the row with the most non-wildcard dimensions wins; a tie is a card validation error in CC-11). `override_mode = rate_percent` replaces the base rate (checked against the `own_damage_rate` rule). `discount_percent` gives `rate = base × (1 − d/100)` at 3 dp HALF_UP (checked against the `od_discount_percent` rule); whether the insurer discount is folded into the rate or shown as its own line is not stated in doc 03 *(confirm)*. No row → base rate, `source = base_tariff`.
  5. **Parameter merge.** Returns the insurer parameter rows that pass the `parameter` rule for `(class, parameter_key)`; CC-03 `buildParamBag` lays them over the base.
  6. **Capability.** `isCapabilityAllowed` reads `target_kind = 'capability'` rules: a `locked` rule with `max = 0` switches a capability off for the period; a `bounded` rule limits a numeric capability (for example an employee maximum). A guideline can only narrow what CC-05 defines; it cannot add a capability. The encoding of "off" as `max = 0` is this document's choice *(confirm)*.
  7. **Disclosure.** `resolveDisclosureSection`: `(class, line)`, `(class, '*')`, `('*', line)`, `('*', '*')`. The two-section layout (`od` / `tp`) is the `'*'` default of both seeded guidelines; the four-layer sections `section_1_tp` to `section_4_od` are rows for `two-wheeler` and `private-car` only, in the guideline valid from 2026-12-15.
  8. **Runtime check.** `calculate` calls `checkOverride` for every override it actually uses and throws on a violation, so an invalid card that somehow got published still cannot price.
- **Errors:** `GuidelineViolationError` (`guideline_violation`, carries `targetKind`, `targetKey`, the bound); `MissingTariffError` when no disclosure rule resolves; `TariffFormatError` on parse.
- **Tests:** each mutability; bound edges inclusive; lookup order; wildcard OD row precedence; base fallback sets `base_tariff`; four-layer mapping for a private car as-of 2026-12-15 and two-section mapping for the same car as-of 2026-12-14 and for a passenger three-wheeler on any date; capability switched off by a guideline.

---

## CC-05 `capability` — Per-class capability metadata and the form schema

**HLD:**

- **Purpose:** the single typed description of what each vehicle class offers (fields, options, limits, variants, steps). It drives request validation, the pipeline assembly, the form and `GET /vehicle-classes/{slug}/schema`.
- **Owns:** the nine `Capability` objects and the schema derivation. There is no `class_capabilities` table (doc 05 §3, §12).
- **Public interface:**
  - `Capability`, `FeatureSet`, `FieldSchema`, `ClassSchema`
  - `getCapability(cls)`, `allCapabilities()`
  - `effectiveCapability(cls, guideline)`
  - `toClassSchema(capability, card)`
- **Depends on:** CC-01 · **Used by:** CC-06, CC-09, CC-11, CAT-01, WEB-04
- **Requirements:** FR-C2, FR-K11, OQ-07, OQ-09, OQ-12, OQ-13 · **Phase:** P1

**LLD:**

- **Files:** `capability/types.ts`, `capability/classes/<slug>.ts` (nine files), `capability/schema.ts`, `capability/index.ts`

```ts
interface Capability {
  cls: VehicleClass;
  insuredValueBasis: "idv" | "sum_insured";
  zones: Zone[]; fuels: Fuel[];
  ageSlabGroup: "private" | "commercial";              // which age bands of the card apply
  band: null | { nonEv: "engine_capacity"; ev: "power_output"; count: number };
  subclass: null | { options: string[] };
  gvw: boolean; miscdTypes: null | string[];
  variants: PolicyVariant[];
  newTpTenureYears: number;                            // 5 two-wheeler, 3 private-car, 1 otherwise
  features: FeatureSet;                                // see table below
  steps: StepCode[];                                   // subset of the CC-09 order
}
function effectiveCapability(cls: VehicleClass, g: RegulatoryGuideline_Like): Capability; // narrowed by guideline capability rules
function toClassSchema(c: Capability, lists: OptionLists): ClassSchema; // fields, options, limits, dependencies, defaults
```

- **Behaviour:**
  1. One file per class holds a `const` object typed `Capability`; a compile-time check asserts all nine classes exist. The content follows `reference/calc-rules.md` §3 (the applicability matrix) and doc 03 §2.

| Capability | Classes |
| --- | --- |
| Zones `A,B` | two-wheeler, two-wheeler-pcv, private-car, pcv-taxi |
| Zones `A,B,C` | pcv-three-wheeler, pcv-bus, gcv-three-wheeler, gcv-four-wheeler, misc-d |
| Variant `own_damage_only` | two-wheeler, private-car only |
| `newTpTenureYears` | two-wheeler 5; private-car 3; all others 1 |
| Voluntary deductible, pillion PA | two-wheeler |
| `paid_driver` (IMT 28) | two-wheeler-pcv only |
| `ll_employees` max | private-car 1, pcv-taxi 1, gcv-three-wheeler 2, gcv-four-wheeler 5, pcv-three-wheeler 5, pcv-bus 5, misc-d 5 |
| CNG/LPG kit (non-EV) | private-car, pcv-taxi, pcv-three-wheeler, pcv-bus, gcv-three-wheeler, gcv-four-wheeler |
| Accessories | all except two-wheeler, two-wheeler-pcv, misc-d |
| IMT-23 | pcv-three-wheeler, pcv-bus, gcv-three-wheeler, gcv-four-wheeler, misc-d |
| GVW and GVW surcharge | gcv-four-wheeler |
| Misc-D IMT 34/44/46/47 | misc-d |
| Bus OD passenger loading | pcv-bus |

  1. **Invariant:** no class has both `paid_driver` and `ll_employees` (they describe the same people; doc 03 §9). A unit test enforces it.
  2. `steps` is an ordered subset of the CC-09 step list; `buildPipeline` rejects an unknown code or a wrong order at start-up.
  3. `effectiveCapability` removes or narrows features that the guideline switches off or bounds (`isCapabilityAllowed`, CC-04, passed in as a function to keep the dependency CC-05 → CC-01 only).
  4. `toClassSchema` turns the capability into the served schema: field list with type, required-when conditions, option lists and limits. Option lists that are tariff data (NCB list, loading list, voluntary-deductible list, car passenger cover amounts) are passed in from the rate card by the caller (CAT-01); the capability holds only the lists that are structural (zones, fuels, subclass, variants).
  5. Capability is versioned with the engine: any change to a capability file changes `ENGINE_VERSION` (CC-10).

- **Errors:** none at run time; a malformed capability fails the unit tests and `buildPipeline`.
- **Tests:** matrix snapshot per class against `calc-rules.md` §3; the paid-driver/employee invariant; SAOD only on the two classes; schema snapshot per class; guideline narrowing.

---

## CC-06 `request` — `QuoteRequest` type and `validateRequest`

**HLD:**

- **Purpose:** the typed engine input and its validation, driven only by the capability and the rate card's option lists, so the form, the API and the engine reject the same things.
- **Owns:** `QuoteRequest`, `ValidatedRequest`, the field error format.
- **Public interface:**
  - `QuoteRequest`, `ValidatedRequest`, `FieldError`
  - `validateRequest(raw, capability, optionLists)`
- **Depends on:** CC-01, CC-05 · **Used by:** CC-09, CC-10, WEB-04, QUO-01 (through CC-10)
- **Requirements:** FR-K11, doc 03 §2, `calc-rules.md` §7 · **Phase:** P1

**LLD:**

- **Files:** `request/types.ts`, `request/validate.ts`, `request/index.ts`

```ts
interface QuoteRequest {
  vehicle_class: VehicleClass; policy_variant: PolicyVariant; insurer_id?: string;
  inputs: {
    zone?: Zone; fuel?: Fuel; vehicle_age: VehicleAge;
    cc_band?: number; kw_band?: number; subclass?: string; gvw_kg?: number; miscd_type?: string;
    insured_value?: string; ncb_pct?: number; ncb_transfer?: boolean;
    adjustment?: { type: "loading" | "discount"; pct: string };
    voluntary_deductible?: number;
    addons?: Partial<Record<AddonCode, { amount?: string; pct_of_idv?: string; pct_of_od?: string }>>;
    accessories_value?: string;
    cng_lpg_kit?: { type: "none" | "inbuilt" | "external"; kit_value?: string };
    cpa_amount?: string; pillion_pa?: boolean; paid_driver?: boolean;
    passenger_cover?: { required?: boolean; count?: number; pa_sum_insured?: 100000 | 200000 };
    ll_employees?: number; geo_extension?: boolean; imt23?: boolean;
    miscd_imt?: { imt34?: "od" | "net" | "tp"; imt44?: boolean; imt46?: { passengers: number }; imt47?: boolean };
  };
}
type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };
interface FieldError { field: string; code: string; message: string }   // field = "inputs.zone"
function validateRequest(raw: unknown, c: Capability, lists: OptionLists): Result<ValidatedRequest>;
```

- **Behaviour:**
  1. Unknown top-level or `inputs` keys are rejected (no mass assignment). A field the class or variant does not offer is **rejected, not dropped** (`calc-rules.md` §7).
  2. `policy_variant` must be in `capability.variants`.
  3. `zone`: required for `comprehensive` and `own_damage_only`, must be in `capability.zones`; not accepted for `liability_only`. A zone outside the class set is `unsupported_combination`.
  4. `fuel`: required where the capability lists fuels; `bio-fuel` only where listed.
  5. Band: `cc_band` for non-EV, `kw_band` for EV, integer in `1..band.count`; the other must be absent.
  6. `subclass`, `miscd_type`, `gvw_kg` (integer > 0): required exactly when the capability has them.
  7. `insured_value`: decimal > 0 with at most 2 dp, required for `comprehensive` and `own_damage_only`, not accepted for `liability_only`. Missing or zero is an error, never priced as zero OD.
  8. `ncb_pct`: in the card's NCB list; only for `comprehensive` / `own_damage_only` and age ≥ 1, except an enabled, explicitly selected transfer on `new`. Otherwise `new` requires absent or zero NCB (OQ-48).
  9. `adjustment`: one of loading (value in the card's loading list) or discount (decimal 0..100); OD variants only.
  10. `voluntary_deductible`: in the card's list; only where the feature exists and the variant has OD.
  11. `cng_lpg_kit`: only non-EV and where offered; `kit_value` > 0 required for `external` and not accepted otherwise.
  12. `paid_driver`, `ll_employees` (integer `0..max`), `passenger_cover` (shape per class: `required` for two-wheeler-pcv; `count` + `pa_sum_insured` for private-car; `count` ≥ 1 for taxi, three-wheeler, bus), `pillion_pa`, `geo_extension`, `imt23`, `miscd_imt` (IMT 34 and 44 exclusive, tractor types only; `imt34 = tp` only with trailer; IMT 46 only hearse/ambulance with passengers ≥ 1; IMT 47 only construction equipment): each only where the capability offers it.
  13. TP-only fields are not accepted on `own_damage_only`; OD-only fields are not accepted on `liability_only`.
  14. Each add-on carries exactly one of `amount`, `pct_of_idv`, `pct_of_od`; amounts are non-negative with at most 2 dp.
  15. Booleans must be real booleans; money is a decimal string; a JS number for money is rejected.
  16. All errors are collected and returned together, keyed by field path; validation never throws for bad input.
- **Errors:** returned, not thrown: `validation_failed` entries, and `unsupported_combination` for a zone/variant/class combination the capability excludes. CC-10 turns them into `ValidationError` / `UnsupportedCombinationError`.
- **Tests:** one accept and one reject case per rule above per class; "field not offered is rejected"; zone C for two-wheeler gives `unsupported_combination`; all errors reported in one pass.

---

## CC-07 `tax` — Tax-rule resolution and GST per tax group

**HLD:**

- **Purpose:** give every line its tax group from the card's rules and compute GST per group.
- **Owns:** `TaxGroupTotal`, the resolution order.
- **Public interface:**
  - `resolveTaxRule(card, cls, lineCode)`
  - `computeTax(lines, policy)`
- **Depends on:** CC-01, CC-02, CC-03 · **Used by:** CC-09
- **Requirements:** FR-K7, ADR-04, OQ-03, OQ-36 · **Phase:** P1

**LLD:**

- **Files:** `tax/resolve.ts`, `tax/compute.ts`, `tax/index.ts`

```ts
function resolveTaxRule(card: RateCard, cls: VehicleClass, lineCode: string): { group: string; rate: Percent };
interface TaxGroupTotal { group: string; base: Money; rate: Percent; amount: Money }
function computeTax(lines: Line[], policy: RoundingPolicy): { groups: TaxGroupTotal[]; total: Money };
```

- **Behaviour:**
  1. Resolution order (OQ-36): `(class, line)`, `(class, '*')`, `('*', line)`, `('*', '*')`. A complete miss throws; there is never a silent 0% or default.
  2. Tax rules have no dates: they belong to the card. A GST change is a new card (`RC-2025-09` carries goods-carriage TP at its new rate).
  3. `computeTax`: group lines by `tax_group`; `base` = sum of line amounts in the group (negative lines reduce it); `amount = policy.tax(base × rate / 100)`, rounded once per group; `total` = sum of group amounts. Groups are returned in a stable order (by group code).
  4. A group whose lines carry different rates is a card error (two rules give the same group code two rates) and throws `TariffFormatError`; CC-11 reports it at validation time.
  5. The `round_off` line has no tax group and is excluded.
- **Errors:** `MissingTariffError` (`tariff_missing`), `TariffFormatError`.
- **Tests:** each fallback level; miss throws; goods three- and four-wheeler basic TP lands in `GOODS_TP` while CNG TP, CPA, employee liability stay `STD`; passenger three-wheeler all `STD`; per-group single rounding; group with mixed rates rejected.

---

## CC-08 `result` — Lines, totals, meta, disclosure totals, round-off line

**HLD:**

- **Purpose:** the output document of the engine and the arithmetic that makes displayed lines sum exactly to the totals.
- **Owns:** `Line`, `Totals`, `Meta`, `CalcResult`, the label catalogue of line codes.
- **Public interface:**
  - `Line`, `Totals`, `Meta`, `CalcResult`, `DisclosureSectionTotal`
  - `LINE_CODES` (code → default label and section)
  - `makeLine(...)`, `buildTotals(...)`, `serialise(result)`
- **Depends on:** CC-01, CC-02, CC-04 · **Used by:** CC-09, CC-10, WEB-05, QUO-02 (stored shape)
- **Requirements:** FR-K4, FR-K12, doc 03 §8 · **Phase:** P1

**LLD:**

- **Files:** `result/types.ts`, `result/line-codes.ts`, `result/totals.ts`, `result/serialise.ts`, `result/index.ts`

```ts
interface Line { code: string; label: string; section: Section; disclosure_section: string;
                 base?: Money; rate?: Percent; amount: Money; tax_group?: string; is_review_required?: boolean }
interface Totals { total_od: Money; total_tp: Money; disclosure_sections: DisclosureSectionTotal[];
                   net_premium: Money; gst: TaxGroupTotal[]; gst_total: Money; final_premium: Money }
interface Meta { engine: string; rate_card: string; rate_card_checksum: string; guideline: string; guideline_checksum: string;
                 insurer_id: string | null; insurer_override: string | null; insurer_override_checksum: string | null;
                 pricing_source: "base_tariff" | "insurer_override"; as_of: IsoDate; rounding: RoundingPolicyCode; currency: "INR" }
interface CalcResult { meta: Meta; inputs: ValidatedRequest; lines: Line[]; totals: Totals; warnings: string[] }
```

- **Behaviour:**
  1. `makeLine` applies `policy.line` to the amount, resolves `disclosure_section` through CC-04 and takes the default label from `LINE_CODES` (labels are keys for the `strings` catalogue in the client; the engine emits the English default).
  2. `total_od` = sum of `OD` lines; `total_tp` = sum of `TP` lines; `net_premium = total_od + total_tp + Σ OTHER lines except round_off` (loading is `OTHER`, doc 03 step 15); `final_premium = net_premium + gst_total (+ round_off)`.
  3. `disclosure_sections`: one entry per section code present among the premium lines, amount = sum of its lines, ordered by `sortOrder`, with `is_mandatory` and `is_option_form_required` from the rule. The sections sum exactly to `net_premium`.
  4. Under `END_HALF_UP` and `WHOLE_RUPEE_HALF_UP` the `round_off` line from `policy.finalise` is appended (section `OTHER`, disclosure section `payable` (`PAYABLE_SECTION`), no tax group). It belongs to the payable total, not to any premium section, and is shown as "Rounding adjustment" after GST (engine 2.2.0). Quotes saved before 2.2.0 keep their stored sections *(confirm)*.
  5. `pricing_source` is `insurer_override` when any OD rate or parameter used came from the override card, else `base_tariff`.
  6. `serialise` prints money as 2 dp strings and percentages as 3 dp strings; the output is what `quotes.premium_lines` and the API carry. `warnings` holds non-blocking notes only (for example a used cell flagged `is_review_required`); an invalid combination is an error, never a warning.
- **Errors:** `MissingTariffError` when a line code has no disclosure rule.
- **Tests:** section sums equal totals for each policy; `final = net + Σ gst (+ round_off)`; serialise/parse round trip; `pricing_source` both ways; review-flag warning appears once per cell.

---

## CC-09 `pipeline` — Step interface, context, one module per step, `buildPipeline`

**HLD:**

- **Purpose:** the ordered calculation. Order and formulas are code; every number is data (ADR-02).
- **Owns:** `Step`, `Context`, the step modules, `buildPipeline`.
- **Public interface:**
  - `Step`, `Context`, `StepCode`
  - `STEP_ORDER`, `buildPipeline(capability)`, `runPipeline(steps, context)`
- **Depends on:** CC-01 to CC-08, CC-12 · **Used by:** CC-10
- **Requirements:** FR-K1 to FR-K8, FR-K10, ADR-02, doc 03 §4, §9 · **Phase:** P1

**LLD:**

- **Files:** `pipeline/step.ts`, `pipeline/context.ts`, `pipeline/build.ts`, `pipeline/steps/<step_code>.ts` (one per row below), `pipeline/index.ts`

```ts
interface Step { code: StepCode; applies(c: Context): boolean; run(c: Context): void }
interface Context {
  readonly request: ValidatedRequest; readonly capability: Capability;
  readonly card: RateCard; readonly guideline: RegulatoryGuideline; readonly override?: InsurerOverrideCard;
  readonly params: ParamBag; readonly policy: RoundingPolicy; readonly asOf: IsoDate;
  lines: Line[]; warnings: string[];
  acc: { basicOd: Money; odBeforeNcb: Money; odAfterNcb: Money; commercialDiscount: Money; addons: Money;
         totalOd: Money; basicTp: Money; tractorTp: Money; totalTp: Money; net: Money; loading: Money };
  usedOverride: boolean;
}
function buildPipeline(c: Capability): Step[];   // capability.steps mapped onto STEP_ORDER, validated
```

- **Behaviour (general):**
  1. `buildPipeline` returns the capability's steps in `STEP_ORDER`; an unknown code or a step missing its prerequisite (for example `ncb` without `od_rate`) is a start-up error.
  2. `runPipeline` calls `applies` then `run` for each step in order. A step appends lines through `makeLine` (CC-08) and updates accumulators; it never reads a number from anywhere but `params`, the card lookups (CC-03) or the override resolution (CC-04).
  3. "comp" below means `comprehensive` or `own_damage_only` (OD is priced); "TP" steps are skipped for `own_damage_only`; OD steps are skipped for `liability_only`.
  4. A missing rate or parameter throws; no step substitutes zero.

- **Steps, in order:**

| # | Step module | Applies | Run |
| --- | --- | --- | --- |
| 1 | `od_rate` | comp | rate = OD cell `[class, zone, powertrain or '-', subclass, age slab, band]` through `resolveOwnDamageRate` (base or insurer override); `basic_od = insured_value × rate / 100`; line `basic_od` (OD); `acc.basicOd`, `acc.odBeforeNcb` start here |
| 2 | `tp_rate` | `comprehensive`, `liability_only` | TP amount by class key (band, subclass, GVW band, misc-d type); tenure = `capability.newTpTenureYears` when age is `new`, else 1; misc-d `tractor_with_trailer` = tractor + trailer amounts; held in `acc.basicTp` (and `acc.tractorTp`), emitted by step 13 |
| 3 | `voluntary_deductible` | comp, feature present, value > 0 | `min(basic_od × p.voluntary_deductible_percent.<value> / 100, p.voluntary_deductible_cap.<tier>)`; negative OD line; reduces `odBeforeNcb` |
| 4 | `bus_passenger_load` | pcv-bus comp | flat OD line `p.own_damage_passenger_load.<seat band>` chosen by the declared passenger seats (seating band from the card); pre-NCB (doc 03 §9, OQ-10; its position among the pre-NCB steps is not fixed by doc 03 §4 and is immaterial to the sum) |
| 5 | `miscd_imt46_47` | misc-d | hearse + IMT 46: `passengers × p.imt46_hearse` (TP, held for step 13); ambulance + IMT 46: `passengers × p.imt46_ambulance` (TP, held); construction equipment + IMT 47 on comp: `insured_value × p.imt47_percent / 100` → OD line, pre-NCB |
| 6 | `cng_kit` | feature present, non-EV, kit ≠ `none` | `external` on comp: OD line `kit_value × p.cng_own_damage_percent / 100`; `inbuilt` on comp: OD line `basic_od × p.cng_inbuilt_own_damage_percent / 100` *(confirm)*; both pre-NCB. TP `p.cng_third_party` held for step 13 on `comprehensive` and `liability_only` |
| 7 | `accessories` | comp, feature present, value > 0 | OD line `accessories_value × p.accessories_percent / 100`, pre-NCB (EV allowed) |
| 8 | `gvw_surcharge` | gcv-four-wheeler comp | if `gvw_kg > p.gross_vehicle_weight_surcharge_above_kg`: `ceil((gvw_kg − above) / 100) × p.gross_vehicle_weight_surcharge_per_100kg` → OD line, pre-NCB (each 100 kg **or part**) |
| 9 | `imt23` | comp, feature present, selected | `base × p.imt23_percent / 100` → OD line, pre-NCB; base = `basic_od` unless `p.imt23_base` (or a permitted insurer override) says otherwise |
| 10 | `ncb` | comp or SAOD, age ≥ 1 or enabled transfer on `new`, `ncb_pct > 0` | `odBeforeNcb × ncb_pct / 100` → negative OD line; `odBeforeNcb` is the sum of every OD line so far, so it includes accessories, kit OD, GVW, IMT 23/47, bus loading, and is net of the voluntary deductible; sets `acc.odAfterNcb` |
| 11 | `commercial_discount` | comp, adjustment = discount | `odAfterNcb × pct / 100` → negative OD line; sets `acc.commercialDiscount` (when step 10 did not run, `odAfterNcb = odBeforeNcb`) |
| 12 | `addons` | comp, each add-on selected and allowed | per add-on (`zero_dep`, `engine_protector`, `consumable`, `rti`, `towing_rsa`, `ncb_protect`, `ev_battery_protect`): amount from the user `amount`, else user `pct_of_idv` / `pct_of_od`, else the insurer or base parameter `p.addons.<code>.*` (CC-12 helper); one OD line each; not subject to NCB or discount; `acc.totalOd = odAfterNcb − commercialDiscount + addons` |
| 13 | `miscd_imt34_44` | misc-d tractor types, IMT 34 or 44 selected | IMT 34 base `od`: `(odAfterNcb before commercial discount) × p.imt34_percent / 100`; base `net`: `(totalOd + basicTp) × p.imt34_percent / 100`; base `tp` (with trailer only): `(tractorTp + totalOd) × p.imt34_percent / 100`; IMT 44 (`net` only): `(totalOd + basicTp) × p.imt44_percent / 100`; result is a TP amount held for step 14. The amounts and bases are unverified (`reference/tariff-verification.md`) *(confirm)* |
| 14 | `tp_items` | `comprehensive`, `liability_only` | emits the TP lines in a fixed order: `basic_tp`; CNG TP (from 6); IMT 46 (from 5); IMT 34 / 44 (from 13); `cpa` = `cpa_amount` (default `p.cpa_amount` if seeded, else the field is required when CPA is selected); `pillion_pa` = `p.pillion_personal_accident` (two-wheeler); passenger cover by class (bus, taxi, three-wheeler: `count × per-passenger TP` from the card; private-car: `count × p` for the chosen cover amount; two-wheeler-pcv: the single `passenger_required` amount, not multiplied); `ll_employees` = `n × p.legal_liability_per_employee`; `paid_driver` = `p.paid_driver` (two-wheeler-pcv); `geo_extension` = `p.geo_comp` on comprehensive, `p.geo_lo` on liability-only; sets `acc.totalTp` |
| 15 | `net_before_loading` | always | `acc.net = totalOd + totalTp` (no line) |
| 16 | `loading` | comp, adjustment = loading | `totalOd × pct / 100` (the base includes add-ons) → line `loading` (section `OTHER`); added to `acc.net` |
| 17 | `gst` | always | tax group per line through CC-07 `resolveTaxRule`; `computeTax` gives the group totals |
| 18 | `final` | always | `policy.finalise` → optional `round_off` line; `buildTotals` (CC-08) |

  1. Steps 2, 5, 6 and 13 compute TP amounts early because later OD-side steps need them (`miscd_imt34_44`) or because the input lives with an OD input (kit); all TP lines are emitted by `tp_items` so the liability section has one fixed order.
  2. Doc 03 §4 numbers 17 steps and has no row for the bus passenger loading; the table above adds it as its own module, so numbers here run to 18. Step codes, not numbers, are the stable names.

- **Errors:** `MissingTariffError`, `GuidelineViolationError` (propagated from CC-03, CC-04).
- **Tests:** one unit test per step module (applies true/false, formula, section, sign); GVW 12,000 / 12,001 / 15,000 / 15,050 kg; inbuilt vs external kit on comprehensive, SAOD and liability-only; NCB base net of voluntary deductible; add-ons untouched by NCB and discount but inside the loading base; `own_damage_only` emits no TP line and `liability_only` no OD line; pipeline assembly per class matches the capability.

---

## CC-10 `calculate` — Public entry points, error types, engine version

**HLD:**

- **Purpose:** the only way to price: validate, assemble, run, return a result or a typed error. The same function serves the card action in the browser, the server verify and the tests.
- **Owns:** `calculate`, `calculateAll`, `TariffBundle`, `CalcOptions`, the error classes, `ENGINE_VERSION`.
- **Public interface:**
  - `calculate(request, bundle, options)`
  - `calculateAll(request, columns, bundleFor, options)`
  - `TariffBundle`, `CalcOptions`, `ENGINE_VERSION`
  - `CalcError` and its subclasses
- **Depends on:** CC-03 to CC-09 · **Used by:** CC-13, QUO-01, WEB-05
- **Requirements:** FR-K1, FR-K12, FR-Q3, ADR-05, NFR-1, NFR-2 · **Phase:** P1

**LLD:**

- **Files:** `calculate/calculate.ts`, `calculate/compare.ts`, `calculate/errors.ts`, `calculate/version.ts`, `calculate/index.ts`

```ts
interface TariffBundle { rateCard: RateCard; guideline: RegulatoryGuideline; insurerOverride?: InsurerOverrideCard }
interface CalcOptions { asOf: IsoDate; rounding: RoundingPolicyCode }
function calculate(request: QuoteRequest, bundle: TariffBundle, options: CalcOptions): CalcResult;   // pure
interface CompareColumn { insurer_id?: string; overrides?: Partial<QuoteRequest["inputs"]> }
function calculateAll(request: QuoteRequest, columns: CompareColumn[], bundleFor: (insurerId?: string) => TariffBundle,
                      options: CalcOptions): Array<{ ok: true; result: CalcResult } | { ok: false; error: CalcError }>;
abstract class CalcError extends Error { abstract code: string }
class ValidationError extends CalcError { code = "validation_failed"; errors: FieldError[] }
class UnsupportedCombinationError extends CalcError { code = "unsupported_combination" }
class MissingTariffError extends CalcError { code = "tariff_missing" }
class GuidelineViolationError extends CalcError { code = "guideline_violation" }
```

- **Behaviour:**
  1. Check the bundle against `asOf`: `rateCard.validFrom ≤ asOf < validTo`, the same for the guideline and the override; the override's `insurer_id` must equal `request.insurer_id` and its guideline must be the bundle's. A mismatch throws `MissingTariffError` (the caller passed the wrong bundle; nothing is priced on a card that is not in force).
  2. `effectiveCapability(class, guideline)`; `validateRequest`; on failure throw `ValidationError` or `UnsupportedCombinationError`.
  3. Build the `ParamBag` (base + permitted insurer parameters), the rounding policy, the `Context`; `buildPipeline`; `runPipeline`.
  4. Fill `Meta` (engine version, the three codes and checksums, `pricing_source`, `as_of`, `rounding`, `INR`) and return.
  5. **Pure and deterministic:** no clock, no random, no I/O, no global state; equal `(request, bundle checksums, engine version, options)` give byte-equal serialised results. `asOf` is always supplied by the caller (server: today in IST, or the quote's `pricing_on` on recompute).
  6. `calculateAll` runs `calculate` once per column (2 to 4 columns) with that column's insurer bundle and input overrides; one failing column does not fail the others; nothing is shared between columns.
  7. `ENGINE_VERSION` is a semver constant; it changes whenever a step, a capability or a rounding rule changes. It is stored on every quote.
  8. `no_active_rate_card` (503) is not raised here: resolving a bundle for a date is TAR-04 on the server and WEB-03 in the browser.
- **Errors:** the four classes above; anything else is a bug and is not caught.
- **Tests:** end-to-end per class and variant; bundle/date mismatch; determinism (run twice, compare bytes); `calculateAll` with one failing column; target under 5 ms CPU per call (benchmark, not a gate).

---

## CC-11 `tariff-validate` — Rate-card, guideline and override validation rules

**HLD:**

- **Purpose:** decide whether a draft card, guideline or override card may leave `draft`: errors block, warnings are reported for human sign-off. Used by the import API, the seed runner and `db:check-tariff`.
- **Owns:** the rule set and the `ValidationReport` format.
- **Public interface:**
  - `validateRateCard(card, previous?)`
  - `validateGuideline(guideline)`
  - `validateInsurerOverride(override, guideline, baseCard)`
  - `diffRateCards(a, b)`
  - `ValidationReport`, `Finding`
- **Depends on:** CC-01, CC-03, CC-04, CC-05 · **Used by:** AP-04, TAR-01, TAR-02, TAR-03
- **Requirements:** FR-C4, FR-C5, FR-C7, OQ-11, doc 03 §10, doc 09 §2 · **Phase:** P1

**LLD:**

- **Files:** `tariff-validate/rate-card.ts`, `tariff-validate/guideline.ts`, `tariff-validate/override.ts`, `tariff-validate/diff.ts`, `tariff-validate/index.ts`

```ts
interface Finding { rule: string; severity: "error" | "warning"; table: string; key: string; message: string }
interface ValidationReport { ok: boolean; findings: Finding[] }       // ok = no error
function validateRateCard(card: RateCard, previous?: RateCard): ValidationReport;
function validateGuideline(g: RegulatoryGuideline): ValidationReport;
function validateInsurerOverride(o: InsurerOverrideCard, g: RegulatoryGuideline, base: RateCard): ValidationReport;
function diffRateCards(a: RateCard, b: RateCard): Array<{ table: string; key: string; from?: string; to?: string; changePercent?: string }>;
```

- **Behaviour — rate card:**

| Rule | Check | Severity |
| --- | --- | --- |
| `types` | every rate, amount, bound and parameter is a decimal string of the right scale (rates 3 dp in 0..100, money 2 dp ≥ 0, bounds and parameters 3 dp); no NULL | error |
| `references` | every OD/TP row refers to an existing class, age slab and band code | error |
| `bands_contiguous` | per class and band kind the bands are contiguous and non-overlapping under the band rule of CC-03, first band starts at the minimum, last is open ended | error |
| `od_grid_complete` | every `(zone, powertrain or '-', subclass, age slab, band)` the capability requires for comp has an OD rate | error |
| `tp_complete` | every basic and per-passenger TP cell the capability requires exists, including the new-vehicle tenure rows | error |
| `params_complete` | every `p.*` key a step of the class can read exists (class row or `'*'`) | error |
| `tax_rules_resolvable` | a `('*','*')` rule exists, and no group code carries two rates | error |
| `option_lists` | NCB, loading and voluntary-deductible lists are present and each voluntary-deductible value has a percent and a cap | error |
| `monotonic_age_band` | OD% non-decreasing with age slab and with band inside a zone; TP non-decreasing with band | warning (the gazette is itself non-monotonic for goods four-wheeler private-carrier TP) |
| `zone_order` | OD% A ≥ B ≥ C | warning |
| `ev_not_above_non_ev` | EV TP ≤ non-EV TP for the same cell | warning (the e-cart private/public inversion is genuine) |
| `review_flag_coincides` | every warning cell is flagged `is_review_required`, and every flagged cell has a warning or a review note | warning |
| `diff_previous` | when `previous` is given, list each changed cell with the percentage change | report only |

  1. The checksum equality check of doc 09 ("checksum equals the recomputed one") is done by the caller, which hashes `canonicalise(card)` with AP-06; this unit has no hash.
  2. Sanity ranges are derived from the verified card, not typed in code (doc 03 §7).

- **Behaviour — guideline:** `bounded` has a `min` or a `max` and `min ≤ max` (error); a `('*','*')` disclosure rule exists (error); disclosure rules of one section code agree on label, sort order and flags (error); a `capability` rule names a capability key that CC-05 defines (error); `third_party_amount` and `tax_rule` are `locked` (warning if not).
- **Behaviour — insurer override:** the card references this guideline (error); every OD and parameter row passes `checkOverrideCard` (CC-04): target not `locked`, value inside bounds (error); every OD row matches at least one cell of the base card (error); two wildcard rows that match the same cell with equal specificity (error); a parameter key the engine never reads (warning).
- **Errors:** none thrown for bad data; findings are returned. `TariffFormatError` only when the document cannot be parsed.
- **Tests:** a minimal valid card passes with zero findings; one fixture per rule that trips exactly that rule; the seed as it stands yields no error and the expected warnings; override card targeting TP is an error; out-of-bounds OD discount is an error.

---

## CC-12 `helpers` — IDV depreciation helper and add-on percentage helpers

**HLD:**

- **Purpose:** optional conveniences that produce an input value the user may override. They never change a result silently: the value they produce becomes a normal request field or a normal add-on line.
- **Owns:** `suggestIdv`, `priceAddon`.
- **Public interface:**
  - `suggestIdv(exShowroom, ageYears, card)`
  - `priceAddon(code, input, context)`
- **Depends on:** CC-01, CC-03 · **Used by:** CC-09 (`addons` step), WEB-05
- **Requirements:** FR-K9, FR-K10, OQ-04, OQ-06 · **Phase:** P1

**LLD:**

- **Files:** `helpers/idv.ts`, `helpers/addon.ts`, `helpers/index.ts`

```ts
function suggestIdv(exShowroomPrice: Money, age: VehicleAge, card: RateCard, cls: VehicleClass):
  { ok: true; idv: Money; depreciationPercent: Percent } | { ok: false; reason: "age_beyond_schedule" | "helper_not_configured" };
function priceAddon(code: AddonCode, input: { amount?: Money; pctOfIdv?: Percent; pctOfOd?: Percent },
                    ctx: { insuredValue: Money; basicOd: Money; params: ParamBag }): { amount: Money; base?: Money; rate?: Percent; source: "user" | "parameter" };
```

- **Behaviour:**
  1. `suggestIdv`: `idv = exShowroom × (100 − depreciation) / 100`, rounded to 2 dp. The depreciation percentage comes from rate-card parameters by age (the schedule is data, not code). The seed holds no such parameters today; until they are added the helper returns `helper_not_configured` and the form keeps manual entry. The parameter key names (`idv_depreciation_percent.<age band>`) are this document's proposal *(confirm)*.
  2. The schedule stops at five years; an older vehicle returns `age_beyond_schedule` (IDV by agreement) and the user enters the value.
  3. The helper only fills `insured_value`; the request carries the final number, so a recompute does not need the helper.
  4. `priceAddon` precedence: user `amount`; else user `pct_of_idv` (`insuredValue × pct / 100`) or `pct_of_od` (`basicOd × pct / 100`); else the parameter for the add-on (`p.addons.<code>.pct_of_idv`, `.pct_of_od` or `.amount`, after the insurer merge). No value available → the add-on is not priced and CC-06 has already rejected a selected add-on with no amount source.
  5. The result is rounded by the line policy when CC-09 creates the line.
- **Errors:** none thrown; `MissingTariffError` only through `ParamBag` when a declared parameter is malformed.
- **Tests:** precedence order; percentage bases; not-configured and beyond-schedule outcomes; helper output equals the same quote with the value typed by hand.

---

## CC-13 `vectors` — Golden vectors, property generators, snapshot recompute

**HLD:**

- **Purpose:** the proof of NFR-1: hand-verified numbers, invariants over generated inputs, and identical recomputation of a stored quote.
- **Owns:** `packages/calc-core/test/vectors/*.json`, the generators, the three suites.
- **Public interface:** none at run time (test assets). The fixture format is reused by QUO-01 API tests and by the assistant eval set (doc 13 §9).
- **Depends on:** CC-10 · **Used by:** OPS-02 (`npm run check`), QUO-01 tests, WS-06 / WEB-12 evals
- **Requirements:** NFR-1, NFR-7, doc 10 §2, §4, §5 · **Phase:** P1

**LLD:**

- **Files:** `test/vectors/G1.json` … (one per vector), `test/golden.test.ts`, `test/properties.test.ts`, `test/snapshot.test.ts`, `test/generators.ts`, `test/fixtures/` (rate cards, guidelines)

```ts
interface Vector { id: string; as_of: IsoDate; rate_card: string; rounding: RoundingPolicyCode;
                   request: QuoteRequest; expected: { lines: Array<{ code: string; amount: string }>; totals: Record<string, string> } }
```

- **Behaviour:**
  1. **Golden vectors** (doc 10 §2; figures reconcile with the seed as it stands, `LINE_HALF_UP`):

| Id | As-of | Card | Case | Final |
| --- | --- | --- | --- | --- |
| G1 | 2023-06-01 | `RC-2022-23` | passenger three-wheeler, comprehensive, zone C, IMT 23, NCB 25, 3 passengers, 1 employee | 8,634.95 |
| G2 | 2023-06-01 | `RC-2022-23` | private car, comprehensive, zone A, band 2, age 3, IDV 500,000, NCB 25 | 18,314.78 (18,558.16 once the seed corrections of `reference/tariff-verification.md` are confirmed) |
| G3 | 2023-06-01 | `RC-2022-23` | goods four-wheeler private, comprehensive, zone B, GVW 15,000, SI 800,000, NCB 20, goods TP at the pre-2025-09-22 rate | 22,263.36 |
| G4 | 2023-06-01 | `RC-2022-23` | G3 as liability-only | OD 0; basic TP 10,969 taxed in `GOODS_TP`; final stated in the fixture after hand check (doc 10 gives no final) |
| G1b | today | `RC-2025-09` (three-wheeler amounts of `RC-2024-01`) | G1 inputs | 8,153.51 (added when the later cards are confirmed) |
| G3b | today | `RC-2025-09` | G3 inputs, goods TP at the rate from 2025-09-22 | 21,495.53 |

  1. Each fixture asserts every line amount and every total, not only the final. A fixture is changed only together with a hand check recorded in the commit message.
  2. **Rule vectors** (doc 10 §5), one fixture each: inbuilt kit; GVW 15,050 kg; band edges; age edge; card selection across the three cards and `tariff_missing` before 2022-06-01; four-layer sections for two-wheeler and private car from 2026-12-15 and two sections otherwise; liability-only kit TP; bus passenger loading; NCB with `over10`; new two-wheeler-pcv and taxi TP never zero.
  3. **Property invariants** (doc 10 §4) over seeded generators that produce only capability-valid requests:
     - liability-only ⇒ no OD line, `total_od = 0`; own-damage-only ⇒ no TP line, `total_tp = 0`;
     - a higher NCB never raises the premium;
     - a higher insured value never lowers OD;
     - EV TP ≤ non-EV TP unless the cell is flagged;
     - lines per section sum to the reported totals; amounts are 2 dp and rates 3 dp strings;
     - `final = net + Σ gst (+ round_off)`; each GST amount = round(group base × rate);
     - the same request twice gives the same bytes;
     - an invalid combination raises a typed error, never a zero and never an untyped exception.
  4. **Snapshot recompute:** serialise a result, rebuild the bundle from the codes and checksums in `meta`, recompute from `inputs` with `meta.as_of` and `meta.rounding`, and require byte equality.
  5. Generators are seeded (fixed seed in CI, random seed printed locally) so a failure is reproducible.

- **Errors:** not applicable.
- **Tests:** this unit is the tests; coverage target for `calc-core` is ≥ 80% lines (NFR-7), with optional mutation testing on `pipeline/`.

---

## CD-01 `contract-domain` — OpenAPI document for `/api/v1`

**HLD:**

- **Purpose:** the machine-readable source of truth of the domain API. Doc 06 is the prose it is written from; the server, the generated types and the contract tests all read this file.
- **Owns:** `contract-domain/openapi.yaml` and the tool configuration beside it.
- **Public interface:** the OpenAPI 3.1 document (paths, schemas, security schemes, examples).
- **Depends on:** doc 06 · **Used by:** DT-01, OPS-03, AP-05 (route schemas are checked against it)
- **Requirements:** doc 06, doc 13 §6 Surface B, ADR-01 · **Phase:** P0 (skeleton), extended per phase

**LLD:**

- **Files:**

| File | Content |
| --- | --- |
| `contract-domain/openapi.yaml` | the document; large schemas may be split under `contract-domain/components/` and bundled |
| `contract-domain/redocly.yaml` | lint rules (recommended set plus the conventions below as custom rules) |
| `contract-domain/schemathesis.toml` | base URL, auth for each role, checks enabled, endpoints excluded from fuzzing (sign-in challenges, payment recording) |
| `contract-domain/README.md` | how to lint, bundle and run the contract tests in the dev environment |

- **Behaviour (conventions every path follows, doc 06 §1):**
  1. Base path `/api/v1`; JSON; dates `YYYY-MM-DD`; timestamps UTC with `Z`; ids are UUIDs (`format: uuid`).
  2. Errors: `application/problem+json` per RFC 9457, one shared `Problem` schema with the extension members `code`, `errors` (field → messages) and `request_id`; every operation lists its error responses.
  3. Money: `type: string`, `pattern: '^-?\d+\.\d{2}$'`; percentages `'^\d+\.\d{3}$'`; never `number`.
  4. Lists: cursor pagination `page[size]`, `page[after]` → `{ data, meta: { next, total? } }`; filters `filter[field]`; `sort`.
  5. `Idempotency-Key` header parameter on the creating POSTs doc 06 names (`/quotes`, `/policies`, `/payout-batches`).
  6. Security schemes: `cookieSession` (with the CSRF header on unsafe methods) and `bearer`; each operation declares which roles may call it in `x-roles`, the source for the authorisation-matrix test (AP-18).
  7. `ETag` / `If-None-Match` on catalog, schema and tariff bundle reads; `429` with `Retry-After` on challenge endpoints; `403` with `code: step_up_required` on the actions of doc 06 §2.
  8. Mapping from doc 06: one tag per section (§2 auth, §3 catalog and tariff, §4 quotes, §5 partners, §6 policies, §7 finance, §8 admin); each table row is one operation with an `operationId` (`<tag><Verb><Noun>`); stored column names mentioned in doc 06 do not appear in the API schemas.
  9. Changes are additive within `/v1`; a removal needs `Deprecation` and `Sunset` headers first.
  10. Version 3.1 is kept until the lint, type-generation and Schemathesis tools all read 3.2 (doc 06).
- **Errors:** lint failures fail `npm run check`.
- **Tests:** lint; bundle; every example validates against its schema; Schemathesis conformance against the running server (OPS-03).

---

## DT-01 `domain-types` — Types generated from the contract, drift check

**HLD:**

- **Purpose:** one set of request and response types for the client and the server, generated, never hand-written, so a field cannot differ between them.
- **Owns:** `packages/domain-types/src/generated.ts` (generated) and a thin `index.ts` of named aliases.
- **Public interface:**
  - `paths`, `components` (generated)
  - named aliases such as `QuoteResponse`, `Problem`, `PolicyCreateRequest`
- **Depends on:** CD-01 · **Used by:** WEB-02, every backend route module (through AP-05), OPS-03
- **Requirements:** doc 12 §1 (typed end to end), doc 13 C-13 · **Phase:** P0

**LLD:**

- **Files:** `packages/domain-types/package.json`, `src/generated.ts`, `src/index.ts`, `scripts/generate.mjs`

```ts
// src/index.ts (hand-kept, aliases only)
import type { components } from "./generated";
export type Problem = components["schemas"]["Problem"];
export type QuoteResponse = components["schemas"]["Quote"];
```

- **Behaviour:**
  1. **Generation:** `npm run gen -w packages/domain-types` bundles `contract-domain/openapi.yaml` and writes `src/generated.ts`. The generator is an OpenAPI-to-TypeScript type generator (types only, no runtime); the specs name no tool, so the choice is made in P0 *(confirm)*. It runs in the dev environment, never on the host.
  2. **Drift check** (part of `npm run check` and CI): regenerate into a temporary file and compare with the committed `generated.ts`; any difference fails. The committed file is therefore always the contract.
  3. **No runtime code:** the package exports types only (`"types"` entry, `sideEffects: false`), so it adds nothing to the client bundle.
  4. **Validation is separate:** the server validates requests with schemas at the edge (Zod, C-13) whose inferred types must be assignable to the generated types; a compile-time assertion per route (`satisfies`) makes a mismatch a type error.
  5. Money and percentage fields are `string` in the generated types; conversion to `Money` / `Percent` (CC-01) happens in the consumer.
  6. `calc-core` does not import this package (doc 14 §1 rule 1); the engine's `QuoteRequest` (CC-06) and the contract's calculate body are kept equal by a type-level test in `apps/api`.
- **Errors:** generation or drift failure fails the check.
- **Tests:** the drift check; a compile-only test that the aliases exist; the assignability assertions in `apps/api`.
