# Tariff Verification Worklist (reference)

Result of checking `tariff-2022-23-seed.json` and the calculation rules against public sources on 2026-12-10. It is the worklist for the pre-launch tariff gate of `OQ-11`: **no value in the seed was changed by this check.** Each row needs the tariff owner to confirm it against the gazette or the tariff text; a confirmed correction is made in the seed before first release (doc 09) and as a new rate card after release.

Sources were mostly secondary reproductions, because the official PDFs could not be read by the checker: the MoRTH Motor Vehicles (Third Party Insurance Base Premium and Liability) Rules, 2022 (G.S.R. 394(E), notified 2022-05-25, in force 2022-06-01) as reproduced by TaxGuru and insurer pages; the amendment G.S.R. 32(E) (in force 2024-01-05) from one summary; the India Motor Tariff own-damage tables, zones and General Regulations from an insurer rating chart; the IMT endorsement wordings from an insurer-hosted copy. Confidence is given per row.

## 1. Third-party amounts that differ from the 2022 Rules

| Class and cell | Seed | 2022 Rules | Confidence | Note |
| --- | --- | --- | --- | --- |
| private-car, non-EV, 1 year, bands 1 / 2 / 3 | 2,072 / 3,221 / 7,890 | 2,094 / 3,416 / 7,897 | high | seed holds the previous year's rates; the 3-year and EV rows are correct, so the card mixes two years |
| pcv-three-wheeler, non-EV, `6to17`, basic | 6,913 | 6,763 | high | |
| pcv-three-wheeler, non-EV, `6to17`, per passenger | 789 | 1,349 | high | |
| pcv-three-wheeler, EV, `upto6`, per passenger | 1,379 | 789 | high | e-rickshaw rate |
| pcv-three-wheeler, non-EV, `gt17`, basic / per passenger | 6,913 / 789 | 15,502 / 948 | medium | above 17 passengers rates as a bus-type vehicle |
| pcv-three-wheeler, EV, `gt17`, basic / per passenger | 5,749 / 1,147 | 13,177 / 806 | medium | |
| pcv-bus, school, non-EV, basic / per passenger | 13,729 / 839 | 12,192 / 745 | high | |
| pcv-bus, school, EV, basic / per passenger | 11,670 / 713 | 10,363 / 633 | medium | |
| pcv-bus, public, EV, basic / per passenger | 14,343 / 877 | 12,192 / 745 | medium | the non-EV public row (14,343 / 877) is correct |
| misc-d, hearse | 1,550 | 1,645 | medium | |

The existing flags "EV exceeds non-EV" (pcv-three-wheeler per passenger) and "identical for EV and non-EV" (public bus) are symptoms of the rows above.

**Flags to remove.** The six flagged gcv-four-wheeler private-carrier cells (band 1 above band 2) follow the gazette's own pattern and are genuine; do not correct them. The e-cart inversion (private above public) is also genuine.

## 2. Third-party changes after 2022 (new cards, not corrections)

| In force from | Change | Card |
| --- | --- | --- |
| 2024-01-05 | G.S.R. 32(E): pcv-three-wheeler up to 6 passengers 2,539 / 1,214 per passenger → 2,371 / 1,134; e-rickshaw 1,648 / 789 → 1,539 / 737 (one secondary source: confirm against the gazette) | `RC-2024-01` |
| 2025-09-22 | GST on third-party insurance of goods carriage 12% → 5% (56th GST Council; Notification 15/2025-Central Tax (Rate)) | `RC-2025-09` |

No later base-premium notification was found up to 2026-12-10; press reported a revision under discussion in 2026. The tariff owner checks the MoRTH legislation page before launch.

## 3. Own-damage rates that differ from the tariff

| Class and cell | Seed | Tariff | Confidence |
| --- | --- | --- | --- |
| private-car zone A, up to 5 years, band 2 | 3.280 | 3.283 | high |
| private-car zone A, 5 to 10 years, bands 1 / 2 / 3 | 3.280 / 3.450 / 3.610 | 3.283 / 3.447 / 3.612 | high |
| private-car zone A, above 10 years, bands 1 / 2 / 3 | 3.360 / 3.530 / 3.700 | 3.362 / 3.529 / 3.698 | high |
| pcv-taxi zone A, 5 to 7 years, band 1 | 3.666 | 3.366 | high |
| pcv-taxi zone B, 5 to 7 years, band 2 | 3.345 | 3.435 | high |
| misc-d zone B, three slabs | 1.220 / 1.251 / 1.281 | 1.202 / 1.232 / 1.262 | high |
| misc-d zone C, three slabs | 1.208 / 1.239 / 1.268 | 1.190 / 1.220 / 1.250 | high |
| pcv-three-wheeler `6to17`, zone B, above 7 years | 1.847 | 1.866 | high |
| pcv-three-wheeler `gt17`, all cells | copy of `6to17` | bus rates (zone A 1.680 / 1.722 / 1.764) plus the seat loading | medium |

**Flags to remove.** pcv-taxi zone A, 5 to 7 years, bands 2 and 3 (3.534, 3.703) are correct.

## 4. Structure and rules to confirm

| Item | Seed or spec today | Finding | Confidence |
| --- | --- | --- | --- |
| Engine and power band edges | half-open `[lower, upper)`: "below 1000", "75-150" | the tariff says "not exceeding": up to 75, above 75 to 150; up to 1000, above 1000 to 1500; up to 3 kW, up to 30 kW. A 150 cc, 1000 cc, 1500 cc, 3 kW or 30 kW vehicle lands one band too high. Rule adopted in doc 03 §7: a band is "exceeding lower, not exceeding upper" | high |
| Age slab edge | age in completed years, `upto5` = 0 to 5 | slabs are "not exceeding 5 years / exceeding 5": a vehicle of 5 years 3 months belongs to the second slab. Rule adopted in doc 03 §2: `vehicle_age` is the age rounded **up** to whole years | medium |
| two-wheeler-pcv age slabs | 5to10 / above10 | the class sits in the commercial tariff, whose slabs are up to 5 / 5 to 7 / above 7 | low to medium |
| GVW surcharge | proportional to kilograms | ₹27 "for each 100 kg or part thereof" above 12,000 kg: 15,050 kg gives 31 × 27 = 837. Adopted in doc 03 §4 | high |
| CNG/LPG inbuilt kit | ₹60 TP only | where the kit value is not separately known the tariff adds 5% to the OD premium. Adopted in doc 03 §4 *(confirm)* | high |
| NCB list | 0, 20, 25, 35, 45, 50, 65 | slabs are 20 / 25 / 35 / 45 / 50; 55 and 65 remain only for holders carried over from before 2002 | high |
| NCB on a new vehicle | off by default, optional transfer (OQ-48) | NCB belongs to the insured and can move to a new or substitute vehicle (`OQ-48`) | medium |
| Accessories | 4% of declared value | 4% is the rate for electrical and electronic fittings; non-electrical accessories take the vehicle's own OD rate; two-wheelers may also declare electrical fittings | medium |
| IMT-34, IMT-44 | "tractor and trailer loadings of 25 percent" | IMT 34 is use of a commercial vehicle for both commercial and private purposes; IMT 44 is indemnity to the hirer. Neither is tractor-specific (trailers of agricultural and miscellaneous vehicles are IMT 48). The 25% and its three bases were not found in any source | high for the meaning; amounts unverified |
| Legal liability covers | `paid_driver` ₹50 (IMT 28) and `ll_employees` ₹50 each | IMT 28 covers paid driver, conductor and cleaner; employees are IMT 29 (private cars and two-wheelers), IMT 39 (goods vehicles) and IMT 40 (passenger commercial vehicles). For passenger commercial classes the two inputs describe the same people. Adopted in doc 03 §4: never both for one class | medium |
| Voluntary deductible | two-wheeler only | the tariff also offers it for private cars (product decision, doc 03 §9) | low |
| Geographical extension | not offered for two-wheelers | IMT 1 is not limited by class; the ₹500 / ₹100 amounts are unverified | low |
| Unverified amounts | IMT-23 15%, IMT-47 0.5%, IMT-46 ₹115 / ₹60, car passenger PA ₹50 per ₹1 lakh, pillion ₹70 | covers confirmed, amounts not found in a source | — |
| Not modelled | anti-theft, automobile-association, handicapped and vintage discounts; hybrid TP discount; tractor up to 6 HP (1,645) and its trailer (910); `bio_fuel` appears in no table seen | owner decides whether any is in scope | — |

## 5. Effect on the reference vectors

The vectors of doc 10 §2 and `calc-rules.md` §9 reconcile exactly with the seed **as it stands**. With the corrections above they become:

| Vector | Today (seed as it stands) | After correction |
| --- | --- | --- |
| G1 / A (as-of before 2024-01-05) | final 8,634.95 | unchanged |
| G1 / A (as-of today) | — | TP 2,371 + 3 × 1,134 + 50 = 5,823; net 6,909.75; GST 1,243.76; final 8,153.51 |
| G2 / B | final 18,314.78 | OD 16,415.00; NCB 4,103.75; TP 3,416; net 15,727.25; GST 2,830.91; final 18,558.16 |
| G3 / C (as-of before 2025-09-22) | final 22,263.36 | unchanged |
| G3 / C (as-of today) | — | GST 1,522.08 + 548.45 = 2,070.53; final 21,495.53 |
