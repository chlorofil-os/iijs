# Reference Lists

Lookup values, enumerations and glossary used by the calculator, booking and commission. Codes are what is stored and sent; labels are what is shown. Where two vocabularies exist for the same thing, the mapping is given. Items marked *(confirm)* are decisions awaiting owner confirmation.

## 1. Vehicle classes

| Code | Keyword | Label | Insured value basis |
| --- | --- | --- | --- |
| `two-wheeler` | `private-2w` | Two Wheeler | IDV |
| `two-wheeler-pcv` | `pcv-2w` | Two Wheeler PCV | IDV |
| `private-car` | `private-car` | Private Car | IDV |
| `pcv-taxi` | `pcv-taxi` | PCV Taxi | IDV |
| `pcv-three-wheeler` | `pcv-3w` | PCV Three Wheeler | sum insured |
| `pcv-bus` | `pcv-bus` | PCV Bus | sum insured |
| `gcv-three-wheeler` | `gcv-3w` | GCV Three Wheeler | sum insured |
| `gcv-four-wheeler` | `gcv-4w` | GCV Four Wheeler | sum insured |
| `misc-d` | `misc-d` | Misc-D | sum insured |

Booking and commission use the same codes. Commission setups that name a vehicle by a shorter label map as: 2w to `two-wheeler`; pcv3w to `pcv-three-wheeler`; gcv3w to `gcv-three-wheeler`; gcv to `gcv-four-wheeler`; car to `private-car`; taxi to `pcv-taxi`; bus to `pcv-bus`; school-bus to `pcv-bus` with subtype `school`; misd to `misc-d`; tractor to `misc-d` with subtype `tractor_with_trailer` or `tractor_without_trailer`.

## 2. Policy variants and packages

| Concept | Code | Label |
| --- | --- | --- |
| Calculator variant | `comprehensive` | Comprehensive Package |
| Calculator variant | `liability_only` | Liability Only |
| Calculator variant | `own_damage_only` | Stand-alone Own Damage (classes whose capability offers it) |
| Booking package | `comprehensive` | COMP |
| Booking package | `liability_only` | SATP (stand-alone third party) |
| Booking package | `own_damage_only` | SAOD (stand-alone own damage; two-wheeler and private-car) |

## 3. Powertrain and fuel

| Use | Values |
| --- | --- |
| Tariff powertrain (stored `powertrain`; the seed JSON abbreviates `electric` and `non_electric` as `ev` and `non_ev`) | `electric`, `non_electric`, `bio_fuel` (goods four-wheeler TP table only) |
| Calculator fuel choice | `ev`, `non_ev`; the goods three-wheeler labels them "E-cart" and "Except E-cart" |
| Booking and commission fuel (stored `fuel_type`) | two-wheeler: `petrol`, `electric`; other classes: `petrol`, `diesel`, `cng_lpg`, `electric` |

The booking fuels `petrol`, `diesel` and `cng_lpg` map to tariff `non_electric`; `electric` maps to `electric`. A bio-fuel goods vehicle selects `bio_fuel` where the class offers it *(confirm)*.

## 4. Zones

| Class | Zones |
| --- | --- |
| two-wheeler, two-wheeler-pcv, private-car, pcv-taxi | A, B |
| pcv-three-wheeler, pcv-bus, gcv-three-wheeler, gcv-four-wheeler, misc-d | A, B, C |

Zone A is the metropolitan registration zone (8 metros for private vehicles; 4 metros for commercial) and Zone B the rest of the country (or other state capitals for commercial); Zone C is the third zone defined for the commercial classes listed above (`OQ-09`: user picks manually per class capability, with optional admin-maintained `FR-C6` helper + manual override).

## 5. Age options and slabs

| Class group | Slabs (codes) | Years |
| --- | --- | --- |
| two-wheeler, two-wheeler-pcv, private-car | `upto5`, `5to10`, `above10` | new and 1-5, 6-10, above 10 |
| all other classes | `upto5`, `5to7`, `above7` | new and 1-5, 6-7, above 7 |

Age input values: `new`, 1 to 10, `over10`; the age is rounded up to whole years. Slab edges are in the seed `bands` table.

## 6. Bands

| Kind | Class | Code: range |
| --- | --- | --- |
| cc | two-wheeler, two-wheeler-pcv | 1: up to 75; 2: above 75 to 150; 3: above 150 to 350; 4: above 350 |
| kW | two-wheeler, two-wheeler-pcv | 1: up to 3; 2: above 3 to 7; 3: above 7 to 16; 4: above 16 |
| cc | private-car, pcv-taxi | 1: up to 1000; 2: above 1000 to 1500; 3: above 1500 |
| kW | private-car, pcv-taxi | 1: up to 30; 2: above 30 to 65; 3: above 65 |
| GVW (kg) | gcv-four-wheeler | 0: up to 7500; 1: up to 12000; 2: up to 20000; 3: up to 40000; 4: above 40000 |
| Seat class | pcv-three-wheeler | `upto6`: up to 6 passengers; `6to17`: 7 to 17; `gt17`: over 17 *(confirm boundary)* |
| Seating (bus OD loading) | pcv-bus | `upto18`, `19to36`, `37to60`, `over60` |

## 7. Subclasses and equipment types

| Class | Subclass values |
| --- | --- |
| gcv-three-wheeler, gcv-four-wheeler | `private`, `public` |
| pcv-bus | `public`, `school` |
| pcv-three-wheeler | `upto6`, `6to17`, `gt17` |
| misc-d equipment type | `tractor_with_trailer`, `tractor_without_trailer`, `hearse`, `ambulance`, `construction_equipment` |
| TP amount subclass for misc-d | `tractor`, `trailer`, `hearse`, `ambulance`, `construction_equipment` |

## 8. Percentage and amount lists

| Item | Values |
| --- | --- |
| NCB (%) | 0, 20, 25, 35, 45, 50 (the tariff slabs; 55 and 65 exist only for holders carried over from before 2002 and are offered only if the rate card lists them) |
| Loading (%) | 0, 10, 15, 20, 25 |
| Commercial discount (%) | any number 0 to 100 |
| Voluntary deductible (rupees, two-wheeler) | 0, 500, 750, 1000, 1500, 3000 |
| Private-car passenger cover amount (rupees) | 100000, 200000 |
| Employee liability maximum | goods three-wheeler 2; goods four-wheeler, pcv-three-wheeler, pcv-bus, misc-d 5; private-car and pcv-taxi 1 |
| CNG/LPG kit | `none`, `inbuilt`, `external` |
| Adjustment type | `loading`, `discount` |
| Misc-D IMT-34 base | `od`, `net`, `tp` |

The same lists are in the seed `option_lists`; constants such as the kit TP amount or the geographical-extension amount are in `parameters`.

## 9. Add-on and IMT glossary

| Term | Meaning |
| --- | --- |
| NCB | No-claim bonus, a percentage reduction of OD for claim-free years |
| CPA | Compulsory owner-driver personal accident cover (TP line) |
| LL to employees | Legal liability to paid driver, conductor, cleaner or employees, ₹50 each (TP line): IMT 29 for private cars and two-wheelers, IMT 39 for goods vehicles, IMT 40 for passenger commercial vehicles |
| Zero depreciation group | Zero-depreciation amount or percentage of IDV, engine protector, consumable cover, towing cover |
| Accessories | Electrical and electronic fittings, charged at 4% of their declared value (IMT 24) |
| Pillion rider cover | Personal accident cover for a two-wheeler pillion rider |
| Paid driver cover | IMT 28, legal liability to a paid driver (offered for two-wheeler PCV; other classes use LL to employees) |
| IMT-1 | Geographical extension |
| IMT-23 | Cover for lamps, tyres, tubes, mudguards, bonnet, side parts, bumpers, headlights and paintwork of damaged portion, as an OD loading for commercial classes |
| IMT-34, IMT-44 | In the tariff: IMT 34 is use of a commercial vehicle for both commercial and private purposes, IMT 44 indemnity to the hirer. Used here as 25 percent loadings for tractors on the chosen base *(unverified, confirm)* |
| IMT-46 | Passenger cover for hearse and ambulance |
| IMT-47 | Cover for construction equipment, a percentage of insured value |
| GVW surcharge | Charge per 100 kg of gross vehicle weight above 12000 kg (goods four-wheeler, comprehensive) |

## 10. Lines of business and booking lists

| Item | Values |
| --- | --- |
| Line of business | `motor`, `health`, `non_motor` |
| Health product | `individual`, `floater`, `personal_accident` |
| Non-motor product | `sfp`, `cpm`, `car`, `ear`, `wcec` |
| Payment type | `online`, `cut_and_pay` (cut-n-pay: the partner keeps the commission out of collected premium; no payout) |
| Partner type | `sales_person` (default), `dealer`, `advisor` |
| Partner status | `draft`, `pending_kyc`, `rejected`, `active`, `inactive`, `suspended`, `terminated` |
| Payout batch status | `draft`, `approved`, `paid`, `reconciled`, `failed`, `reversed`, `cancelled` |
| Commission entry kind | `accrual`, `no_rule`, `reversal`, `adjustment` |
| Commission basis | `own_damage_third_party`, `net_premium` |
| Settlement method | `payout`, `cut_and_pay` |
| Partner document type | `aadhaar`, `pan`, `licence`, `bank_passbook` |
| Policy document type | `current_policy`, `prior_policy`, `rc`, `vehicle_photo` |
| Document status | `pending`, `verified`, `rejected` |
| TDS category | `individual`, `company`, `huf`, `other` |
| Profession | `Customer`, `Insurance Professional` |
| Roles | customer, agent, partner, operations, finance, tariff_admin, super_admin |
| Commission engine range (two-wheeler bike petrol) | up to 100, 100-125, 125-150, above 150 cc |
| Commission engine range (private-car, pcv-taxi) | up to 1000, 1000-1500, above 1500 cc |
| Commission seat range (bus) | up to 10, above 10 |
| Commission make (misc-d) | `jcb`, `others` |
| Commission subtype (misc-d) | `excavator`, `loader`, `others`, `tractor_with_trailer`, `tractor_without_trailer` |
| Commission subtype (two-wheeler) | `scooter`, `bike` |

The state and union-territory list with the 2-digit GST state code and short code is a code constant seeded from the official GST state code list (doc 04 §10); it is not enumerated here. Country list: India.

## 11. Insurers

The insurer master is one admin-configurable list for the calculator and the MIS (`FR-C1`, `OQ-26`) with `is_active`, `lines_of_business`, logo, and optional aliases/merged-target metadata.

**Motor calculator insurers (26):** Acko General; Bajaj General *(formerly Bajaj Allianz General, renamed October 2025)*; Bharti AXA General *(inactive — merged into ICICI Lombard General)*; Cholamandalam MS General; Generali Central *(formerly Future Generali India, renamed 2025)*; Go Digit General; HDFC ERGO General; ICICI Lombard General; IFFCO Tokio General; Liberty General; Kiwi General *(registered March 2026)*; Magma General *(formerly Magma HDI General)*; Navi General *(formerly DHFL General)*; National Insurance; Raheja QBE General; IndusInd General *(formerly Reliance General, renamed September 2025)*; Royal Sundaram General; SBI General; Shriram General; Tata AIG General; New India Assurance; Oriental Insurance; United India Insurance; Universal Sompo General; Zuno General *(formerly Edelweiss General)*; Zurich Kotak General *(formerly Kotak Mahindra General)*.

**Additional insurers in the booking master (11):** Aditya Birla Health; Agriculture Insurance Company of India (`non_motor`); Apollo Munich Health *(inactive — merged into HDFC ERGO General)*; Care Health *(formerly Religare Health)*; DHFL General *(inactive legacy alias — renamed Navi General)*; ECGC (`non_motor`); ManipalCigna Health *(formerly Cigna TTK)*; Niva Bupa Health *(formerly Max Bupa Health)*; Prudential HCL Health *(registered June 2026)*; Reliance Health *(inactive)*; Star Health and Allied.

A renamed insurer keeps its slug and takes the new name (the old name becomes an alias); a merged insurer stays as an inactive row. The list was checked against public sources on 2026-12-10 and is re-checked before launch (`OQ-26`). Admins can add new insurers (e.g. Kshema General, Galaxy Health, Narayana Health), rename display names, update LOBs/logos, and toggle `is_active` in the Admin Insurers UI without code edits.

## 12. Display formats

- Money: Indian digit grouping, rupee sign, two decimals (`1,23,456.00`); stored and transmitted as decimal strings.
- Dates: stored as date or UTC timestamp; shown in IST as `DD-MM-YYYY`; a quote document uses the long form (for example "12 March 2026").
- Registration number: upper case, no spaces.
- Mobile number: 10 digits, shown with +91 prefix where space allows.
- Partner code: 6 digits, zero-padded, from `001000`.
