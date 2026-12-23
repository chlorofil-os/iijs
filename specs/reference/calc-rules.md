# Calculation Rules (reference)

Neutral rule book for the premium calculator. It complements doc 01 (requirements), doc 03 (engine design, pipeline order, tax groups, rounding) and doc 04 (MIS). It does not restate the pipeline table or the rate-card model of doc 03. Numbers for rates and constants live in `tariff-2022-23-seed.json`; value sets and glossary live in `reference-lists.md`. Items marked *(confirm)* are decisions awaiting owner confirmation.

## 1. Definitions

- **Own damage (OD)** is the premium for loss of or damage to the insured vehicle. **Third party (TP)** is the statutory liability premium. A premium is the sum of OD lines and TP lines, plus loading, plus tax.
- **Comprehensive** covers OD and TP. **Liability only** covers TP and the statutory add-ons that attach to it; OD is zero. **Standalone own damage (`own_damage_only`, SAOD)** covers OD and add-ons only; TP is zero; it exists for two-wheeler and private-car only (`OQ-07`). A new two-wheeler or private car on a comprehensive quote is the bundled product: one-year OD with multi-year TP (§6).
- **Insured value** is the declared value on which OD is charged: the insured declared value (IDV) for two-wheeler, two-wheeler-pcv, private-car and pcv-taxi; the sum insured for pcv-three-wheeler, pcv-bus, gcv-three-wheeler, gcv-four-wheeler and misc-d. The user enters it directly or uses the optional ex-showroom + IRDAI age-depreciation helper (`FR-K9`, with user override; OQ-04).
- **Zone** is a tariff region chosen by the user from the class capability `zones` (`A, B` for two-wheeler, two-wheeler-pcv, private-car, pcv-taxi; `A, B, C` for commercial classes). Zone is selected manually in v1, with an optional admin-maintained RTO-prefix/pincode auto-suggest + manual override helper (`FR-C6`, `OQ-09`).
- **Vehicle age** is the age rounded up to whole years (tariff slabs are "not exceeding N years", so 5 years 3 months is 6); `new` is an unregistered vehicle and belongs to the first age slab; `over10` belongs to the last slab. The slab edges are data (`tariff.bands`; `bands` in the seed).
- **Powertrain** (stored `powertrain`; the seed JSON abbreviates `electric` and `non_electric` as `ev` and `non_ev`) is `electric`, `non_electric` or, for the goods four-wheeler TP table only, `bio_fuel`. Non-EV vehicles are banded by engine capacity (cc); EV vehicles are banded by motor power (kW).
- **Add-on** (Zero-Dep, Engine Protect, Consumables, RTI, Towing/RSA, NCB-Protect, EV Battery Protect) means the manual ₹ or parameter/insurer-override `% of IDV` / `% of Base OD` amounts (`FR-K10`, `OQ-06`) that are charged after the no-claim bonus and discount.

## 2. Premium behaviour that applies to every class

1. TP is independent of insured value, zone and NCB. Age affects TP only through the new-vehicle rule of §4.
2. OD does not depend on powertrain in tariff 2022-23: the OD rate is the same for EV and non-EV in the same cell. The EV and non-EV TP tables differ.
3. When insured value is missing or zero on a comprehensive quote, the request is rejected (`validation_failed`) rather than priced with zero OD *(confirm)*.
4. A rate that does not exist for a valid combination is an error, never zero (doc 03 §1).
5. Order of discounts: the NCB percentage is applied to the OD subtotal, then the commercial discount is applied to the remainder, so the two compound. Loading is added on top of the OD total including add-ons. NCB and the commercial discount are never applied to TP or to the add-on group.
6. The commercial discount and the loading are mutually exclusive: the request carries one `adjustment` of type `loading` or `discount`. Loading takes one of the listed values; the discount is any number from 0 to 100.
7. Each enabled add-on (`zero_dep`, `engine_protector`, `consumable`, `rti`, `towing_rsa`, `ncb_protect`, `ev_battery_protect`) is priced from its manual ₹ amount or optional `% of IDV` / `% of Base OD` helper (`p.addons.*` / insurer override; user override wins, `OQ-06`). Disabled add-ons contribute nothing.
8. Every amount shown to the user is a line of the breakdown; the total is the sum of lines. A flat add-on amount is a visible line.
9. The tax group of every line is data (`tax_rules` in the seed). The intended rule is that every line has a group, so that final premium equals net premium plus tax: for goods vehicles (gcv-three-wheeler, gcv-four-wheeler) the basic TP is taxed at the goods-carriage TP rate of the card in force (12% until 2025-09-21, 5% from 2025-09-22) and every other line, including the CNG TP line, CPA, employee liability, geographical extension, passenger covers, IMT TP lines, paid driver and loading, at 18% (`OQ-03`).
10. An unselected optional input contributes nothing; an out-of-range input is rejected, not clamped, except the voluntary deductible clamp of §5.

## 3. Class applicability

`Y` offered, `-` not offered. Zone sets are per class and enforced by validation.

| Feature | two-wheeler | two-wheeler-pcv | private-car | pcv-taxi | pcv-three-wheeler | pcv-bus | gcv-three-wheeler | gcv-four-wheeler | misc-d |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Insured value basis | IDV | IDV | IDV | IDV | sum insured | sum insured | sum insured | sum insured | sum insured |
| Zones | A,B | A,B | A,B | A,B | A,B,C | A,B,C | A,B,C | A,B,C | A,B,C |
| Powertrain | electric, non_electric | electric, non_electric | electric, non_electric | electric, non_electric | electric, non_electric | electric, non_electric | electric, non_electric | electric, non_electric (+bio_fuel in TP table) | none (equipment type drives TP) |
| Band | cc/kW 1-4 | cc/kW 1-4 | cc/kW 1-3 | cc/kW 1-3 | - | - | - | GVW | - |
| Subclass | - | - | - | - | seat class | public/school | private/public | private/public | equipment type |
| NCB (OD coverage, age 1+ or enabled transfer) | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Loading or discount (comp) | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Zero-dep group (comp) | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Voluntary deductible (comp) | Y | - | - | - | - | - | - | - | - |
| Pillion rider cover | Y | - | - | - | - | - | - | - | - |
| Passenger required (single TP line) | - | Y | - | - | - | - | - | - | - |
| Paid driver (IMT 28) | - | Y | - | - | - | - | - | - | - |
| Passenger count | - | - | cover amount | per-passenger TP | per-passenger TP | per-passenger TP | - | - | IMT-46 passengers |
| Employee liability (IMT 29 / 39 / 40), maximum | - | - | 1 | 1 | 5 | 5 | 2 | 5 | 5 |
| Geographical extension (IMT-1) | - | - | Y | Y | Y | Y | Y | Y | Y |
| IMT-23 | - | - | - | - | Y | Y | Y | Y | Y |
| CNG/LPG kit (non-EV) | - | - | Y | Y | Y | Y | Y | Y | - |
| Kit OD (external kit, comp) | - | - | Y | Y | Y | Y | Y | Y | - |
| Accessories (comp) | - | - | Y | Y | Y | Y | Y | Y | - |
| GVW surcharge | - | - | - | - | - | - | - | Y | - |
| IMT-34, IMT-44, IMT-46, IMT-47 | - | - | - | - | - | - | - | - | Y |

Decisions behind the table:

- Accessories are offered for EV vehicles too; the two-wheeler classes and misc-d have no accessories field.
- The CNG/LPG kit (`IMT 25`) applies to all six non-EV 3W/4W/bus classes incl. `gcv-four-wheeler`: ₹60 TP for `inbuilt` or `external`; on comprehensive/SAOD, 4% of `kit_value` OD (pre-NCB) for an `external` kit and 5% of basic OD for an `inbuilt` kit whose value is not separately known (`OQ-13`; the 5% is the tariff rule *(confirm)*).
- Employee liability for car and taxi is a yes/no choice for exactly one employee.
- Paid driver (`IMT 28` Legal Liability to Paid Driver, ₹50) is offered for `two-wheeler-pcv` only, on single quotes and comparisons alike (`OQ-12`). The other classes use employee liability, which already counts the driver, conductor and cleaner (IMT 40 for passenger commercial vehicles, IMT 39 for goods vehicles, IMT 29 for private cars), so no class offers both.
- Employee liability, passenger covers and CNG kit TP (`₹60`, `STD` 18% GST) also apply to liability-only quotes (`OQ-13`).

## 4. Lookup rules

**OD rate.** Key: class, zone, age slab, plus band (two-wheeler, two-wheeler-pcv, private-car, pcv-taxi), seat class (pcv-three-wheeler) or private/public (goods vehicles). Bus and misc-d have no extra key. The band is the cc band for non-EV and the kW band for EV.

**TP basic amount.**

- two-wheeler: `new` uses the 5-year amount, otherwise the 1-year amount, by powertrain and band.
- private-car: `new` uses the 3-year amount, otherwise the 1-year amount, by powertrain and band.
- two-wheeler-pcv, pcv-taxi, and commercial classes: 1-year amount by powertrain and band/subclass. For a new vehicle the amount follows the class capability `new_tp_tenure` (admin-configurable, default 1 year; never zero, doc 03 step 2, `OQ-07`).
- pcv-bus: by powertrain and public/school; there is no new-vehicle variant.
- pcv-three-wheeler and gcv-three-wheeler: by seat class (or private/public) and powertrain.
- gcv-four-wheeler: by private/public, powertrain and the GVW band. GVW in kilograms is required and has no default. Band 0 is up to 7,500 kg, band 1 up to 12,000, band 2 up to 20,000, band 3 up to 40,000, band 4 above 40,000.
- misc-d: by equipment type. `tractor_with_trailer` is the sum of the tractor amount and the trailer amount; `tractor_without_trailer` is the tractor amount; the other three types have their own amounts.

**Per-passenger TP.** The per-passenger amount is looked up by class and powertrain and then by public/school (bus), band (taxi) or seat class (pcv-three-wheeler), and multiplied by the passenger count. pcv-two-wheeler has a single `passenger required` amount (`493` EV / `580` non-EV) by powertrain and band, charged once and not multiplied by a count (`OQ-12`).

**Age slabs.** two-wheeler, two-wheeler-pcv, private-car: new and 1-5 years, 6-10 years, above 10. All other classes: new and 1-5, 6-7, above 7.

## 5. Voluntary deductible (two-wheeler, comprehensive)

The deductible values are 0, 500, 750, 1000, 1500, 3000 rupees. Each non-zero value maps to a tier percentage and each tier has a rupee cap; both are rows in `parameters` of the seed (`vd.pct.<deductible>`, `vd.cap.<tier>`). The discount is `min(basic OD x tier / 100, cap)`; deductible 0 gives 0. The discount is a negative OD line and the NCB base is net of it. The clamp is therefore data, not code.

## 6. IMT and cover details not fixed elsewhere

- **IMT-23** applies to comprehensive quotes of the classes in §3. Its base defaults to basic OD only (`OQ-08`, configurable via `p.imt23_base` / insurer override); the alternative is basic OD plus accessories, kit OD, GVW surcharge and IMT-47.
- **IMT-34 and IMT-44** (in the tariff: use of a commercial vehicle for both commercial and private purposes, and indemnity to the hirer; the 25% loading and its bases below are carried from the earlier calculator and are unverified, `reference/tariff-verification.md` *(confirm)*) are offered here as alternatives for tractors; the user chooses at most one. IMT-34 has three bases: `od` (OD before the commercial discount), `net` (total OD plus basic TP) and `tp` (tractor TP plus total OD). The `tp` base is offered only for tractor with trailer; tractor without trailer offers `od` and `net` *(confirm)*. IMT-44 has the `net` base only. Both result in a TP line at 25%.
- **IMT-46** is a per-passenger TP line for hearse and ambulance only; the passenger count is required when selected.
- **IMT-47** is a percentage of insured value on OD for construction equipment only, before NCB.
- **Geographical extension (IMT-1)** is a flat TP line: 500 on comprehensive, 100 on liability only.
- **CPA** is the compulsory owner-driver personal accident premium. The amount is a TP line. The default comes from parameters and the user may override it; when no default is configured the field is required once CPA is selected *(confirm, no default value is seeded)*.
- **Pillion rider cover** is a flat line per policy for two-wheeler *(confirm: flat per policy, not per rider)*.
- **Passenger personal accident (private-car)** is charged per passenger at 50 for a 100,000 cover and 100 for a 200,000 cover; the cover amount is required when the passenger count is above zero.
- **Employee liability** is a per-employee line; the count is an integer from 1 to the class maximum.
- **Bus OD passenger loading**: comprehensive bus quotes add a flat OD line chosen by seating capacity (`≤18 / 19–36 / 37–60 / >60` → `₹350 / ₹450 / ₹550 / ₹680`), added to basic OD before NCB (`OQ-10`). The seating capacity is the declared passenger count, not the passenger count plus employees. Amounts come from `od_passenger_load.*` parameters.
- **Multi-year TP**: a new two-wheeler (5 years) or private-car (3 years) is charged the multi-year TP amount while OD stays a one-year charge in the first slab.

## 7. Validation of the request

| Field | Rule |
| --- | --- |
| `vehicle_class`, `policy_variant`, `fuel` | in the value sets of `reference-lists.md`; fuel applies only where §3 lists a powertrain |
| `zone` | required for comprehensive; must be in the class zone set; not required for liability only |
| `subclass` | must belong to the class (a school bus is not a goods carrier) |
| `vehicle_age` | `new`, 1 to 10 or `over10` |
| `cc_band`/`kw_band` | integer within the class band count; cc for non-EV, kW for EV |
| insured value | decimal above zero, comprehensive only |
| `gvw_kg` | integer above zero, goods four-wheeler only |
| NCB | Listed percentage on comprehensive or stand-alone own damage at age 1 or more. For `new`, require the enabled transfer capability and explicit transfer selection for a positive percentage (OQ-48). |
| loading | one of the listed values |
| discount | decimal, 0 to 100 |
| voluntary deductible | one of the listed values, two-wheeler comprehensive only |
| employee count | integer, 1 to class maximum, only when employee liability is selected |
| passenger count | integer, 1 or more, when passengers are selected; required for taxi, pcv-three-wheeler and bus when per-passenger TP is charged |
| cover amount (car passengers) | 100000 or 200000 |
| kit | `none`, `inbuilt`, `external`; kit value required for `external` and must be above zero |
| money amounts typed by the user | non-negative decimals with at most 2 decimals |
| booleans | explicit true or false; no string flags |

A field that is not offered for the class or variant is rejected, not silently dropped.

## 8. Comparison

A comparison is N independent calculations of the same request over the selected insurers. Every field that the single calculator accepts is accepted and honoured in a comparison (no field is dropped). A column uses its insurer's published override card when one exists and the base tariff otherwise (doc 01 A4, FR-C5); columns without an override show identical figures and are badged `base_tariff`.

## 9. Reference vectors (tariff 2022-23, LINE_HALF_UP)

Computed from the seed **as it stands**, each with the as-of date that selects the card. They supplement doc 10. The seed is under verification: `reference/tariff-verification.md` §5 gives the figures these vectors take once the corrections are confirmed.

| # | Inputs | Result |
| --- | --- | --- |
| A | as-of 2023-06-01 (`RC-2022-23`); pcv-three-wheeler, comprehensive, zone C, non_ev, seat class upto6, sum insured 100000, age 2, NCB 25, IMT-23, 3 passengers, 1 employee | OD 1260.00, IMT-23 189.00, NCB -362.25, total OD 1086.75; basic TP 2539 + passengers 3 x 1214 + employee 50 = 6231.00; net 7317.75; GST 1317.20; final 8634.95 |
| B | as-of 2023-06-01 (`RC-2022-23`); private-car, comprehensive, zone A, non_ev, cc band 2, age 3, IDV 500000, NCB 25 | OD 16400.00, NCB -4100.00; TP 3221.00; net 15521.00; GST 2793.78; final 18314.78 |
| C | as-of 2023-06-01 (`RC-2022-23`); gcv-four-wheeler, comprehensive, private, zone B, non_ev, age 2, GVW 15000, sum insured 800000, NCB 20 | OD 9760.00, GVW surcharge 810.00, NCB -2114.00, total OD 8456.00; TP (band 2) 10969.00; net 19425.00; GST 8456 x 18% + 10969 x 12% = 2838.36; final 22263.36 |

Vector C taxes basic TP at 12% and total OD at 18%, the rule before 2025-09-22; as-of today (`RC-2025-09`, 5%) the GST is 1,522.08 + 548.45 = 2,070.53 and the final 21,495.53.
