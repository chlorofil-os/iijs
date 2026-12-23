# Quote Flow Rules (reference)

Behaviour specification of the quote journey in the PWA (phone, tablet and desktop widths; there is no native app): screen sequence, field gating and reset rules, field validations, result, save, share and comparison. It complements doc 07 (layout and components), doc 03 §2-3 (request and capability metadata) and `calc-rules.md` (premium rules). Value sets are in `reference-lists.md`. Items marked *(confirm)* are decisions awaiting owner confirmation.

## 1. Screen sequence

1. **Sign-in** with any enabled passwordless method (doc 07 §5.1, `OQ-39`); the default offered to customers and agents is a 10-digit Indian mobile number (`^[6-9][0-9]{9}$`) and a one-time code (doc 01 FR-A1). A number that fails the format is rejected before a code is sent. A first sign-in with a new number creates the account and leads to the profile screen (§8).
2. **Home**: a grid of the nine vehicle classes with name and icon. Footer or menu entries: My Quotes, Profile, Contact us, Terms and conditions, Sign out. Leaving through the system back action while on Home asks for exit confirmation on mobile.
3. **Insurer choice** (optional): a list of insurer cards with logo and name. The choice sets the quote header and the logo on the document, and selects that insurer's published override card when one exists (otherwise the base tariff is used and the result is badged `base_tariff`, `OQ-01`).
4. **Calculator form** for the chosen class (§2 to §4).
5. **Result** with the line breakdown and the final premium (§5).
6. **Save quote** and **share** (§6).
7. **My Quotes** and **Compare** (§7).

## 2. Form behaviour

### 2.1 Progressive disclosure

Controls appear in this order, and a control appears only after the controls before it are answered and only if the class capability offers it:

1. Policy variant (the variants the class capability offers: comprehensive, liability only, stand-alone own damage)
2. Zone (comprehensive and stand-alone own damage; options per class)
3. Fuel (EV or non-EV); for the goods three-wheeler the choice is labelled "E-cart" or "Except E-cart", which map to `ev` and `non_ev`
4. Subclass (private/public, public/school, seat class)
5. Vehicle age
6. Equipment type (misc-d only)
7. Engine band (non-EV) or motor-power band (EV)
8. Insured value (IDV or sum insured; comprehensive and stand-alone own damage) and gross vehicle weight (goods four-wheeler)
9. NCB (comprehensive and stand-alone own damage, age 1 or more or enabled transfer)
10. Additional options (the covers and add-ons the capability offers)

For liability only, zone, insured value, NCB, adjustment, zero-depreciation, accessories and kit OD are hidden and ignored. For stand-alone own damage, every TP control (CPA, pillion, passengers, employee liability, kit TP) is hidden and ignored.

### 2.2 Gating and reset

- Choosing `new` age hides NCB and sets it to 0 unless transfer is enabled and explicitly selected (OQ-48).
- Changing policy variant, fuel, class, subclass or age clears every control after it in the order above and every additional option whose visibility depended on the change. A cleared field returns to its default (empty, 0 or unchecked); no hidden value is submitted.
- Choosing fuel EV hides the CNG/LPG kit and the kit OD value and clears them. Accessories stay available.
- Choosing a kit of `external` reveals the kit value field; choosing `inbuilt`, `none` or the reset control hides and clears it.
- Each add-on (zero depreciation, engine protector, consumables, return to invoice, towing/roadside assistance, NCB protect, EV battery protect) is a tick that reveals its amount input (rupees, or a percentage of IDV or of basic OD where the helper is enabled); unticking hides and clears it.
- Ticking employee liability reveals the employee count for classes with a maximum above 1; for car and taxi it is a fixed single employee.
- The adjustment selector (loading or commercial discount) reveals a list of loading percentages or a numeric discount field; switching clears the other.
- Choosing a passenger count above zero on private-car prompts for the passenger cover amount (100000 or 200000) and requires it before the quote can be calculated.
- Choosing hearse or ambulance (misc-d) and IMT-46 requires the passenger count; the IMT-34 and IMT-44 radios are exclusive and tractor-only; the IMT-34 base choice (`od`, `net`, `tp`) appears after IMT-34 is selected.
- Controls that do not apply are not rendered; they are not disabled and greyed.

### 2.3 Calculation trigger

The displayed result always corresponds to the current inputs. After any input changes, the result is recomputed (after the user pauses typing) or, until recomputed, shown as out of date with its total hidden. A calculation is attempted only when every required control for the current state is answered; otherwise the first missing control is indicated and no total is shown *(confirm: live recomputation versus an explicit Calculate action)*.

## 3. Field validations (inline)

Messages are shown next to the field and describe the correction needed ("Enter the insured declared value", "Enter a number between 0 and 100"). The full rule per field is in `calc-rules.md` §7; the points below are the interaction rules.

- Numeric inputs accept digits and one decimal point only; amounts accept at most 2 decimals; a pasted value is cleaned before validation. A malformed value never causes a failure of the screen.
- Insured value and the sum insured must be above zero when comprehensive is chosen. All other money inputs may be empty (treated as not selected) or a non-negative number.
- Gross vehicle weight is a whole number of kilograms and is required for the goods four-wheeler.
- Passenger count and employee count are whole numbers; the employee count cannot exceed the class maximum, and the control offers only valid counts.
- Commercial discount is between 0 and 100; NCB and loading are chosen from lists, never typed.
- Zone options shown are exactly the class zone set; a stale zone from another class is cleared on class change.
- The insured name accepts letters, spaces, hyphen and full stop. The vehicle registration number is upper-cased on input and spaces are removed before the format check (`^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$`, or the Bharat series `^\d{2}BH\d{4}[A-Z]{1,2}$`); both are optional on a quote and appear on the document only when provided.
- A required control that is empty shows a short "required" hint only after the user leaves it or presses the save action, not while the form is being first filled.

## 4. Option sets presented

Option sets and their labels are in `reference-lists.md` §3 to §9. The age options are shown as "New", "1 to 5 years" (or "0 to 5 years" for commercial classes), "6 to 10 years" (or "6 to 7 years"), "Above 10 years" (or "Above 7 years"); the underlying values are the age numbers of `calc-rules.md` §1, not the label text. Values are matched by code, never by label text.

## 5. Result presentation

1. The result is a list of lines grouped by the disclosure sections of the guideline in force (doc 03 §7A; the default layout is **A. Own Damage** and **B. Liability**), followed by total premium (A + B), tax, and total including tax. When a loading applies it is shown as a line below the sections before the tax.
2. Line labels carry a sign prefix: a charge shows "(+)" and a deduction shows "(-)". Standard labels: Basic Own Damage, (-) Voluntary Deductible, (+) Electrical and Non-Electrical Accessories, (+) Own Damage CNG Kit, (+) Weight Surcharge, (+) IMT-23, (+) IMT-47, (-) No Claim Bonus, (-) Commercial Discount, (+) Zero Depreciation and each add-on, Total Own Damage; Basic Third Party, (+) CNG/LPG Kit, (+) Owner-Driver Personal Accident, (+) Pillion Rider, (+) Passengers, (+) Employee Liability, (+) Geographical Extension, (+) IMT-34, IMT-44, IMT-46, Paid Driver, Total Liability; Loading; Net Premium; GST by group; Total Premium.
3. The lines shown add up exactly to the totals displayed (doc 03 §8); no line used in the total is omitted.
4. Amounts show Indian digit grouping with two decimals and the rupee sign. The persistent bar on mobile shows "Final Premium" and the figure, and expands to the breakdown.
5. A warning list (for example an unsupported combination that the capability rejected) appears above the lines, not instead of them.
6. Differences between the on-device preview and the server result are surfaced as a notice; the server result governs (doc 07 §1).

## 6. Save, document and share

1. **Get Quotation** opens a short form for the insured name and the vehicle registration number, both optional (§3). Confirming sends the request and the server recomputes; the saved record contains the inputs, the rate-card id and checksum, the engine version, the line breakdown and the totals (doc 01 FR-Q1).
2. Calculating alone saves nothing. Pressing Get Quotation after editing creates a new quote and does not modify the earlier one (doc 05 §5).
3. The quote document is a single page with, in order: insurer logo and name, "Quotation for {Comprehensive Package | Liability Only | Stand-alone Own Damage}", the date of generation, the insured name, the registration number (upper case), vehicle class, vehicle type or seating, gross vehicle weight where applicable, passengers where applicable, the insured value, the lines of each disclosure section, total premium, tax, total including tax, the disclaimer, and the contact line of the issuer.
4. Disclaimer text: "Premium shown is for illustration purpose only, not giving any guarantee of insurance cover. Final premium may change because of change in NCB, IDV or any other cover."
5. The document is generated on demand, kept private, and opened by an expiring signed link; the rupee sign must render.
6. Sharing offers: WhatsApp (asks for a recipient mobile number, then opens a message containing the signed link), the system share sheet and e-mail. Printing prints the on-screen breakdown.
7. A downloaded document has a unique file name (it contains the quote id); two saved quotes never overwrite each other.

## 7. History and comparison

1. My Quotes lists the user's own quotes, newest first, with insured name, registration number, class, variant, total premium and date. Search matches insured name and registration number. A quote can be hidden (soft delete) and opened to see its full breakdown and document.
2. Comparison starts from a first insurer; the user adds one to three more and then the policy class. All insurers receive the same form and the same inputs; the result shows one column per insurer with the lines side by side.
3. A comparison persists nothing until the user saves it; saving a column creates one quote through the normal save; the comparison card links its quote cards (doc 01 FR-Q3; there is no comparison table). Calculating a comparison never writes a document.

## 8. Profile

Collected after the first sign-in and editable later: name, e-mail (optional), organisation, state, PIN code (6 digits), profession (Customer or Insurance Professional), location (optional). A profile is not required to calculate a quote; it is required before saving a quote *(confirm)*. A user can delete the account (doc 01 FR-A5).

## 9. Application settings

The application shows, from administered settings: a home banner image, the support contact, the terms and conditions text and the minimum supported client version. When the loaded client is below the minimum, it reloads to the current version before continuing (doc 01 FR-R3).
