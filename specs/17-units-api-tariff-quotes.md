# 17 — Unit Designs: catalog, tariff, quotes

HLD and LLD of the units `CAT-01`, `TAR-01` to `TAR-04` and `QUO-01` to `QUO-03` of [doc 14](14-module-dependency.md) §3.4. The rules themselves stay in docs 03 (engine), 05 §3–5 (tables), 06 §3–4 (API) and 09 (seed); where this document differs from them, they win and this document is corrected.

Code layout: `apps/api/src/<module>/<unit>/` (`catalog/catalog`, `tariff/rate-cards`, `tariff/guidelines`, `tariff/insurer-overrides`, `tariff/bundle`, `quotes/calculation`, `quotes/quotes`, `quotes/quote-documents`). Each unit exports only through its `index.ts`; routes are registered by `AP-00`. "base" means `AP-01`, `AP-02`, `AP-05`, `AP-07`, `AP-15`, `AP-18` (doc 14 §3). Every write runs inside `withTransaction(actor, fn)` of `AP-02`, with its `platform.audit_log` row in the same transaction.

---

## CAT-01 `catalog` — Insurers, vehicle classes, lookups and the class schema endpoint

**HLD:**

- **Purpose:** the one master of insurers for calculator and MIS, the nine vehicle classes, and the read-only lists the client needs to render forms. Holds no rates.
- **Owns:** `catalog.insurers`, `catalog.vehicle_classes`.
- **Public interface:**
  - Service: `listInsurers`, `getInsurer`, `getInsurerBySlug`, `createInsurer`, `updateInsurer`, `listVehicleClasses`, `assertVehicleClass`, `getClassSchema`, `getLookup`, `resolveInsurerAlias` (used by imports).
  - Routes (doc 06 §3): `GET /insurers` (any signed-in user), `GET /vehicle-classes`, `GET /vehicle-classes/{slug}/schema`, `GET /lookups/{set}`; admin `POST /insurers`, `PATCH /insurers/{id}`, `POST /insurers/{id}/logo` (role `tariff_admin` or `super_admin`; doc 06 lists the Admin "Insurers" screen but no route for it *(confirm)*).
  - Events: none published; none handled.
  - Ports: none.
- **Depends on:** CC-05, AP-10, base · **Used by:** TAR-03, QUO-01, POL-02, POL-03, POL-04, COM-02, RPT-01
- **Requirements:** FR-C1, FR-C2, FR-C6 (candidate), FR-K11, OQ-26, OQ-37 · **Phase:** P1

**LLD:**

- **Files:** `catalog/catalog/index.ts`, `service.ts`, `repository.ts`, `routes.ts`, `lookups.ts`, `schema-endpoint.ts`, `schema-endpoint.test.ts`, `catalog.test.ts`.

```ts
interface Insurer {
  insurerId: string; slug: string; insurerName: string;
  linesOfBusiness: ("motor" | "health" | "non_motor")[];
  logoUrl: string | null; isActive: boolean;
}
type LookupSet = "zones" | "fuels" | "ncb-options" | "loading-options"
  | "cover-types" | "document-types" | "states";
function listInsurers(tx: Tx, f?: { lob?: string; includeInactive?: boolean }): Promise<Insurer[]>;
function getClassSchema(slug: string): { schema: ClassSchema; etag: string }; // CC-05 with the constant option lists, no DB
function classSchemas(published?: PublishedOptions): (slug: VehicleClass, on?: string) => Promise<{ schema: ClassSchema; etag: string }>;
interface PublishedOptions {                    // injected by AP-00 from TAR-04, so CAT-01 does not import it
  tagOn(on?: string): Promise<string | undefined>;                                   // bundle tag; undefined = nothing in force
  bundleOn(on?: string): Promise<{ tag: string; bundle: TariffBundle } | undefined>;
}
function getLookup(set: LookupSet, bundle?: TariffBundle): unknown;            // code constants; NCB/loading lists read from the card when a bundle is passed
function resolveInsurerAlias(tx: Tx, text: string): Promise<Insurer | null>;
```

- **Behaviour:**
  1. `GET /insurers` returns active rows only; staff may pass `include_inactive=true`. Columns map `insurer_id → id`, `insurer_name → name`, `lines_of_business → lobs` (doc 06 §3). `logo_url` is a short-lived signed URL built by AP-10/AP-09 from `logo_object_key`; the key itself is never returned.
  2. A rename changes `insurer_name` and keeps `slug` and `insurer_id` (doc 09, `reference-lists.md` §11). A merged insurer stays as a row with `is_active = false`; it is never deleted (policies reference it).
  3. `aliases` and `merged_into_insurer_id` are planned columns (doc 05 §3). Until they exist `resolveInsurerAlias` matches `slug` and case-insensitive `insurer_name` only *(confirm: alias storage)*.
  4. `vehicle_classes` is seeded by migration 0003 and is read-only at runtime; `assertVehicleClass(code)` throws `validation_failed` for an unknown slug.
  5. `GET /vehicle-classes/{slug}/schema?on=` serves the capability object of CC-05 (fields, options, limits, dependencies, defaults, steps) for the IST date `on` (today in IST when absent; a malformed date is `validation_failed`). The schema is a function of (engine version, slug, the published tariff options on the date): the option lists come from the rate card in force (`optionsFor`) and the guideline's capability rules (`target_kind = 'capability'`) are applied through `effectiveCapability`, the same controls as a device preview. CAT-01 reads the tariff through `PublishedOptions`, injected by AP-00 from TAR-04: first the bundle tag of the date (TAR-04 `publishedTag`, header rows only, memoised per process and re-read at most every `TAG_MAX_AGE_MS` = 3 s *(confirm: the age)*), and only on a tag it has not seen the parsed bundle. Each process keeps the schemas by (bundle tag, slug) for the last few tags, so an unchanged tag neither rebuilds nor re-parses the bundle. `ETag` = hash of `(engine version, slug, bundle tag)`, stable across identical requests; `If-None-Match` answers `304`. When no rate card or guideline is in force on the date (`no_active_rate_card` / `no_active_guideline` of TAR-04), the schema is served from the constant option lists (`reference-lists.md` §8) with `ETag` = hash of `(engine version, slug)`, not a 503 *(confirm: serving constant lists rather than the misconfiguration error)*. A disabled `calculator` module still answers `module_unavailable` (403), as TAR-04 does.
  6. `GET /lookups/{set}` is served from calc-core and code constants (zones per class, fuels, cover types, document types, states with GST code). NCB and loading option lists come from the published card's parameters when the caller passes `?on=`; otherwise from today's bundle (via the route handler, which asks TAR-04 through a function injected by `AP-00`, so CAT-01 does not import TAR-04).
  7. Zone helper (FR-C6, candidate): not built in v1. Reserved lookup set `zone-suggest?rto=` returning a suggested zone from an admin-maintained RTO-prefix map in `platform.settings`; the user's manual choice always wins.
  8. Insurer writes are audited (`insurer_created`, `insurer_updated`) with before/after of non-PII fields. Logo upload goes through AP-10 (MIME sniff, size cap, scan).
- **Errors:** `validation_failed` (422: unknown class, bad LOB, duplicate slug, bad `on`), `not_found` (404), `forbidden` (403).
- **Tests:** list hides inactive rows; rename keeps id and slug; schema endpoint returns the CC-05 object byte-for-byte and honours `If-None-Match`; the same bundle tag gives the same `ETag` without a second bundle build; no card in force serves the constant option lists; unknown slug is 404; lookups contain exactly the value sets of `reference-lists.md`; a partner or agent cannot write insurers.

---

## TAR-01 `rate-cards` — Rate-card header and content: import, validate, checksum, diff, publish

**HLD:**

- **Purpose:** the life of an immutable, effective-dated rate card from draft to published. The only writer of the card tables.
- **Owns:** `tariff.cards`, `tariff.bands`, `tariff.own_damage_rates`, `tariff.third_party_amounts`, `tariff.parameters`, `tariff.tax_rules`.
- **Public interface:**
  - Service: `createDraft`, `importContent`, `validateCard`, `diffCards`, `publishCard`, `listCards`, `getCard`, `loadCard(rateCardId): RateCard`, `findPublishedOn(date)`.
  - Routes (doc 06 §3, §8; role `tariff_admin` unless stated): `GET /rate-cards` (staff), `POST /rate-cards`, `GET /rate-cards/{id}`, `GET /rate-cards/published?on=` (staff), `POST /rate-cards/{id}/import`, `POST /rate-cards/{id}/validate`, `GET /rate-cards/{id}/diff?against=`, `POST /rate-cards/{id}/publish`.
  - Events published: `RateCardPublished {rateCardId, rateCardCode, validFrom, checksum}`.
  - Ports: registers step-up action `rate_card_publish` with IAM-09.
- **Depends on:** CC-03, CC-11, AP-06, AP-17, IAM-09, base · **Used by:** TAR-04, AP-04 (seed uses the same import and validate code paths), WEB-09 (over HTTP)
- **Requirements:** FR-C3, FR-C4, FR-K5, FR-K7, ADR-03, ADR-04, OQ-02, OQ-03, OQ-11, OQ-36 · **Phase:** P1

**LLD:**

- **Files:** `tariff/rate-cards/index.ts`, `service.ts`, `repository.ts`, `routes.ts`, `import.ts` (file → rows), `serialise.ts` (canonical form), `diff.ts`, `rate-cards.test.ts`.

```ts
type CardStatus = "draft" | "validated" | "published";
interface CardHeader {
  rateCardId: string; rateCardCode: string; status: CardStatus;
  validDuring: { from: string; to: string | null } | null;   // IST dates, [from, to)
  checksum: string | null; sourceReference: string | null;
  createdByUserId: string; approvedByUserId: string | null;
}
interface ValidationReport { errors: Finding[]; warnings: Finding[]; checksum?: string }
function importContent(tx: Tx, id: string, file: TabularFile, actor: Principal): Promise<{ rows: number }>;
function validateCard(tx: Tx, id: string, actor: Principal): Promise<ValidationReport>;
function diffCards(tx: Tx, id: string, againstId: string): Promise<CardDiff>;   // added / removed / changed cells with % change
function publishCard(tx: Tx, id: string, validFrom: string, actor: Principal): Promise<CardHeader>;
function loadCard(tx: Tx, id: string): Promise<RateCard>;                         // CC-03 in-memory document
```

- **Behaviour:**
  1. **States.** `draft → validated → published`; no other transition and no way back. "Scheduled", "active" and "retired" are derived from `valid_during` against the IST date; there is no activate or retire call (doc 06 §8).
  2. **Create.** `POST /rate-cards {rate_card_code, source_reference}` inserts a `draft` header with `created_by_user_id` = actor. `rate_card_code` is unique.
  3. **Import.** Draft only. AP-17 reads the CSV or XLSX as a stream; `import.ts` maps the sheets to the five content tables (extraction-format keys and abbreviated codes are expanded to stored values, as the seed runner does, doc 09). The import replaces the whole content of the draft in one transaction (delete then insert), so a re-import is idempotent. Amounts are decimal strings end to end; a non-numeric cell is a row error and nothing is written.
  4. **Frozen content.** The `tariff.assert_rate_card_draft()` trigger rejects any content write once the card has left `draft`; the service checks first and answers `card_not_draft`.
  5. **Validate.** Loads the draft as a `RateCard` and runs CC-11 (doc 03 §10: completeness per capability, types and scales, contiguous bands, monotonicity, zone order, EV ≤ non-EV, tax-rule coverage). Any **error** keeps the card `draft` and returns the report. With no errors the service computes `checksum = SHA-256` (AP-06) over `serialise(card)` and sets `status = 'validated'`. **Warnings** never block; they are returned and recomputed on demand, not stored (doc 05 §4).
  6. **Canonical serialisation.** Card code, then each content table with rows sorted by primary key and columns in a fixed order, numbers as fixed-scale decimal strings (rate 3 dp, amount 2 dp, band bounds and parameters 3 dp), UTF-8, `\n` separators. `valid_during`, status and user ids are excluded, so the checksum identifies content only. The seed runner and this unit share `serialise.ts`.
  7. **Diff.** `GET /rate-cards/{id}/diff?against=` compares two cards cell by cell on primary key and returns added, removed and changed cells with absolute and percentage change, for human sign-off (doc 03 §10 item 5). Allowed in any status.
  8. **Publish.** `POST /rate-cards/{id}/publish {valid_from}`: requires `status = 'validated'`, role `tariff_admin`, actor ≠ `created_by_user_id` (also `ck_cards_published`), and a fresh step-up (`rate_card_publish`, IAM-09). In one transaction: (a) recompute the checksum and compare with the stored one; (b) if a published card has an open upper bound, close it at `valid_from` (the one mutation `platform.allow_close_only()` permits); (c) set `status = 'published'`, `valid_during = [valid_from, )`, `approved_by_user_id`; (d) audit `rate_card_published`; (e) publish `RateCardPublished`. Design decision, the specs do not say who closes the previous card *(confirm)*. `valid_from` must be later than the start of the card being closed; a publish that would overlap any other published card fails on `ex_cards_published_no_overlap`.
  9. **Timeline of record** (doc 09): `RC-2022-23` `[2022-06-01, 2024-01-05)`, `RC-2024-01` `[2024-01-05, 2025-09-22)`, `RC-2025-09` `[2025-09-22, )`. A GST change is a new card because `tariff.tax_rules` rows belong to the card and carry no dates of their own. A date before 2022-06-01 has no card.
  10. **Read.** `findPublishedOn(date)` = `WHERE status = 'published' AND valid_during @> :date` (at most one row by the exclusion constraint). `loadCard` reads the header and five tables in one repeatable-read transaction and builds the CC-03 document.
  11. AI-2 (doc 13 §9): a backend job may fill a **draft** through `importContent`; it never validates or publishes.
- **Errors:** `validation_failed` (422, row and cell errors), `card_not_draft` (409), `card_not_validated` (409), `checksum_mismatch` (409), `maker_checker_violation` (403), `step_up_required` (403), `validity_overlap` (409), `not_found` (404).
- **Tests:** content write on a validated card is refused by service and by trigger; re-import gives the same checksum; changing one cell changes the checksum; validate with an incomplete OD grid stays draft; publish by the creator is refused; publish without step-up is 403; publishing a successor closes the predecessor at the same date and leaves no gap or overlap; two concurrent publishes: one fails on the exclusion constraint; `findPublishedOn` returns the three seeded cards on 2023-06-01, 2024-06-01 and today, and nothing on 2022-05-31.

---

## TAR-02 `guidelines` — Regulatory guideline cards with override and disclosure rules

**HLD:**

- **Purpose:** the common, effective-dated regulatory configuration: what an insurer may never, within bounds, or freely override, and how premium lines are grouped into disclosure sections per vehicle class.
- **Owns:** `tariff.guideline_cards`, `tariff.guideline_override_rules`, `tariff.guideline_disclosure_rules`.
- **Public interface:**
  - Service: `createGuidelineDraft`, `putGuidelineRules`, `validateGuideline`, `publishGuideline`, `listGuidelines`, `getGuideline`, `loadGuideline(id): RegulatoryGuideline`, `findPublishedGuidelineOn(date)`.
  - Routes (doc 06 §8, role `tariff_admin`): `GET/POST /tariff/guidelines`, `GET /tariff/guidelines/{id}`, `PUT /tariff/guidelines/{id}/rules` (draft), `POST /tariff/guidelines/{id}/validate`, `POST /tariff/guidelines/{id}/publish`. Doc 06 names the resource and the three actions in one row; the sub-paths here are this unit's reading of it *(confirm)*.
  - Events published: `GuidelinePublished {guidelineId, guidelineCode, validFrom, checksum}`.
  - Ports: uses step-up action `rate_card_publish` (the same named action, doc 06 §8).
- **Depends on:** CC-04, CC-11, AP-06, IAM-09, base · **Used by:** TAR-03, TAR-04, AP-04
- **Requirements:** FR-C7, FR-Q4, OQ-01, ADR-03 · **Phase:** P1

**LLD:**

- **Files:** `tariff/guidelines/index.ts`, `service.ts`, `repository.ts`, `routes.ts`, `serialise.ts`, `guidelines.test.ts`.

```ts
interface OverrideRule {
  vehicleClassCode: string | "*";
  targetKind: "own_damage_rate" | "od_discount_percent" | "third_party_amount" | "parameter" | "tax_rule" | "capability";
  targetKey: string | "*";
  mutability: "locked" | "bounded" | "overridable";
  minValue: string | null; maxValue: string | null; ruleNote: string | null;
}
interface DisclosureRule {
  vehicleClassCode: string | "*"; premiumLineCode: string | "*";
  disclosureSectionCode: string; disclosureSectionLabel: string;
  sortOrder: number; isMandatory: boolean; isOptionFormRequired: boolean;
}
function putGuidelineRules(tx: Tx, id: string, r: { override: OverrideRule[]; disclosure: DisclosureRule[] }, actor: Principal): Promise<void>;
function validateGuideline(tx: Tx, id: string, actor: Principal): Promise<ValidationReport>;
function publishGuideline(tx: Tx, id: string, validFrom: string, actor: Principal): Promise<GuidelineHeader>;
```

- **Behaviour:**
  1. Same lifecycle, freeze trigger, checksum rule (SHA-256 over the canonical serialisation of code + both rule tables, set at `validated`), maker ≠ checker and step-up as TAR-01 rules 1, 4, 5, 6, 8.
  2. `putGuidelineRules` replaces both rule tables of a draft in one transaction.
  3. **Validation (CC-11).** Errors: `bounded` without `min_value` or `max_value`; `min_value > max_value`; a `(class, line)` pair that resolves to no disclosure section (there must be a `('*','*')` or a complete set of class rows); an unknown `premium_line_code`, `target_kind`, parameter key or capability name (checked against calc-core's own lists); `third_party_amount` or `tax_rule` not `locked` (they are MoRTH rules and GST law, doc 03 §7A). Warnings: a class-specific row identical to the `'*'` row.
  4. **Resolution order** used by CC-04 and mirrored in validation: exact `(class, key)`, then `(class, '*')`, then `('*', key)`, then `('*', '*')`. The same order for disclosure rules on `(class, premium_line_code)`.
  5. **Disclosure layouts.** `IRDAI-BASE-2022` `[2022-06-01, 2026-12-15)`: every class groups into `od` (A. Own Damage) and `tp` (B. Liability). `IRDAI-2026-4LAYER` `[2026-12-15, )`: four-layer rows (`section_1_tp`, `section_2_occupant_ll`, `section_3_pa`, `section_4_od`) exist **only** for `two-wheeler` and `private-car`; all other classes keep the two-section rows under `'*'`. The four-layer rows carry `is_mandatory` and `is_option_form_required` so the PDF can mark the chosen optional sections.
  6. **Locked set** seeded in both guidelines: `third_party_amount '*'`, `tax_rule '*'`, and the presence of the mandatory owner-driver PA cover. NCB slab percentages, OD rate and OD discount are `bounded` (market convention since de-notification; the bounds are the intermediary's policy).
  7. **Publish** closes the previous open guideline at `valid_from` in the same transaction, like TAR-01 rule 8 *(confirm)*; `ex_guideline_cards_published_no_overlap` is the backstop. One guideline is in force on any date.
  8. Publishing a new guideline does **not** re-validate already published insurer override cards. An override card references the guideline it was validated against; TAR-04 only pairs an override with the guideline it references (TAR-04 rule 4). The specs are silent on overrides that outlive their guideline *(confirm)*.
- **Errors:** `validation_failed` (422), `card_not_draft` (409), `card_not_validated` (409), `checksum_mismatch` (409), `maker_checker_violation` (403), `step_up_required` (403), `validity_overlap` (409), `not_found` (404).
- **Tests:** a `bounded` rule without bounds fails validation; an unlocked `third_party_amount` rule fails; a guideline with no default disclosure row fails; resolution order picks the most specific row; on 2026-12-14 and 2026-12-15 `findPublishedGuidelineOn` returns the two seeded guidelines; in the 2026 guideline `pcv-three-wheeler` resolves to `od`/`tp` and `private-car` to Sections I–IV; publish by the creator or without step-up is refused.

---

## TAR-03 `insurer-overrides` — Insurer override cards validated against a guideline

**HLD:**

- **Purpose:** optional per-insurer pricing (OD rates or discounts, add-on and loading parameters) that stays inside what the referenced guideline allows. Gives "Compare" its meaning (OQ-01).
- **Owns:** `tariff.insurer_override_cards`, `tariff.insurer_own_damage_overrides`, `tariff.insurer_parameter_overrides`.
- **Public interface:**
  - Service: `createOverrideDraft`, `putOverrideRows`, `validateOverride`, `publishOverride`, `listOverrides`, `getOverride`, `loadOverride(id): InsurerOverrideCard`, `findPublishedOverridesOn(date)`.
  - Routes (doc 06 §8, role `tariff_admin`): `GET/POST /tariff/insurer-overrides`, `GET /tariff/insurer-overrides/{id}`, `PUT /tariff/insurer-overrides/{id}/rows` (draft), `POST …/{id}/validate`, `POST …/{id}/publish` (sub-paths are this unit's reading of doc 06 *(confirm)*).
  - Events published: `InsurerOverridePublished {insurerOverrideId, insurerId, overrideCode, validFrom, checksum}`.
- **Depends on:** TAR-02, CAT-01, CC-04, CC-11, AP-06, IAM-09, base · **Used by:** TAR-04
- **Requirements:** FR-C5, FR-K10, OQ-01, OQ-06, OQ-08 · **Phase:** P2

**LLD:**

- **Files:** `tariff/insurer-overrides/index.ts`, `service.ts`, `repository.ts`, `routes.ts`, `serialise.ts`, `insurer-overrides.test.ts`.

```ts
interface OdOverrideRow {
  vehicleClassCode: string; registrationZone: string; powertrain: string; tariffSubclass: string;
  vehicleAgeSlab: string; bandCode: string;                 // '-' = wildcard / not applicable
  overrideMode: "rate_percent" | "discount_percent"; overrideValue: string;   // numeric(7,3)
}
interface ParameterOverrideRow { vehicleClassCode: string | "*"; parameterKey: string; parameterValue: string; valueUnit: string }
function createOverrideDraft(tx: Tx, a: { insurerId: string; overrideCode: string; guidelineId: string; sourceReference?: string }, actor: Principal): Promise<OverrideHeader>;
function validateOverride(tx: Tx, id: string, actor: Principal): Promise<ValidationReport>;
function publishOverride(tx: Tx, id: string, validFrom: string, validTo: string | null, actor: Principal): Promise<OverrideHeader>;
```

- **Behaviour:**
  1. Lifecycle, freeze, checksum, maker ≠ checker and step-up (`rate_card_publish`) as TAR-01. `override_code` is unique.
  2. A draft names an insurer (must exist and be active, CAT-01) and a guideline (must be `published`, TAR-02).
  3. **Validation.** For each row CC-04 resolves the guideline rule (TAR-02 rule 4) for its target: OD row with `rate_percent` → `own_damage_rate`; OD row with `discount_percent` → `od_discount_percent`; parameter row → `parameter` + key. `locked` → error; `bounded` and value outside `[min_value, max_value]` → error; `overridable` → accepted. A row whose class, zone, slab or band does not exist in calc-core's capability, or whose parameter key is unknown, is an error. There is no row type for TP amounts or tax rules, so those cannot be overridden by construction. The card cannot leave `draft` with any error (doc 03 §7A validation gate).
  4. **Wildcards.** A `'-'` in an OD override key matches any value of that dimension; lookup order at calculation time is exact row first, then rows with more wildcards (CC-04). Two rows that would match the same cell with equal specificity are a validation error.
  5. **Publish.** `valid_during = [valid_from, valid_to)`, `valid_to` optional. The service refuses a `valid_from` outside the referenced guideline's `valid_during` *(confirm: the specs only require compliance with the referenced guideline)*. `EXCLUDE (insurer_id WITH =, valid_during WITH &&) WHERE status = 'published'` forbids two published overrides of one insurer on one date. Publishing closes that insurer's previous open override at `valid_from` in the same transaction, like TAR-01 rule 8 *(confirm)*.
  6. An insurer with no published override on a date is priced from the base rate card and the result is flagged `pricing_source = "base_tariff"` (doc 03 §7A).
  7. Deactivating an insurer in CAT-01 does not touch its override cards; TAR-04 skips overrides of inactive insurers.
- **Errors:** `validation_failed` (422), `guideline_violation` (422, with the offending rows), `card_not_draft` (409), `card_not_validated` (409), `checksum_mismatch` (409), `maker_checker_violation` (403), `step_up_required` (403), `validity_overlap` (409), `not_found` (404).
- **Tests:** a row that sets an OD discount above the guideline maximum fails with `guideline_violation`; a parameter the guideline marks `locked` fails; an `overridable` add-on parameter passes; two published overrides of one insurer cannot overlap, two insurers can; an override referencing a draft guideline cannot be created; ambiguous wildcard rows are rejected.

---

## TAR-04 `bundle` — As-of resolution of card, guideline and overrides, process cache, `/tariff/bundle`

**HLD:**

- **Purpose:** answer one question for every consumer: which rate card, guideline and insurer overrides are in force on an IST date. Loads them once per process and serves the same document to the client preview.
- **Owns:** no tables. Owns the in-memory bundle cache.
- **Public interface:**
  - Service: `getBundle(date?): ResolvedBundle`, `bundleFor(date, insurerId?): TariffBundle` (the CC-10 input), `bundleEtag(date)`, `invalidate()`.
  - Routes (doc 06 §3): `GET /tariff/bundle?on=` (any signed-in user), with `ETag`.
  - Events handled: `RateCardPublished`, `GuidelinePublished`, `InsurerOverridePublished` → `invalidate()`.
- **Depends on:** TAR-01, TAR-02, TAR-03, CC-03, CC-04 · **Used by:** QUO-01, WEB-03 (over HTTP), CAT-01 lookups (injected by AP-00)
- **Requirements:** FR-C3, FR-C5, FR-C7, FR-K12, ADR-03, ADR-05, NFR-2 · **Phase:** P1

**LLD:**

- **Files:** `tariff/bundle/index.ts`, `resolver.ts`, `cache.ts`, `routes.ts`, `bundle.test.ts`.

```ts
interface ResolvedBundle {
  on: string;                                   // IST date YYYY-MM-DD
  rateCard: RateCard;                           // CC-03
  guideline: RegulatoryGuideline;               // CC-04
  insurerOverrides: Record<string, InsurerOverrideCard>;   // by insurer_id, only those valid on `on`
  etag: string;                                 // hash of the three checksum sets
}
function getBundle(on?: string): Promise<ResolvedBundle>;
function bundleFor(on: string, insurerId?: string): Promise<TariffBundle>;   // picks the insurer's override or none
function invalidate(): void;
```

- **Behaviour:**
  1. **Date.** `on` is an IST calendar date; the default is today in IST, computed in application code (never from the database session time zone, doc 05 §0). A malformed date is `validation_failed`.
  2. **Resolve.** In one read-only transaction as the `system` actor: `TAR-01.findPublishedOn(on)`, `TAR-02.findPublishedGuidelineOn(on)`, `TAR-03.findPublishedOverridesOn(on)`; then load each as its calc-core document.
  3. **Missing.** No published rate card or no published guideline for the date → `no_active_rate_card` (503). This covers dates before 2022-06-01 and any gap in either timeline. It is a misconfiguration alert (AP-15), not a user error. The engine's own `tariff_missing` (422) is a different case: the card exists but lacks a cell.
  4. **Override pairing.** An override is included only if it is published, valid on `on`, its insurer is active, and it references the guideline resolved for `on`. An override that references another guideline is skipped and logged as a warning; that insurer then prices from the base tariff *(confirm, see TAR-02 rule 8)*.
  5. **Cache.** Per process, keyed by `on`; each entry stores the three checksum sets and the built documents. Entries are immutable. At most a small number of dates are kept (today plus recently requested past dates, least-recently-used) *(confirm: the size is not specified)*. A new IST day is simply a new key.
  6. **Invalidation.** Each `web` and `worker` process drops its own cache, and its memo of the published tags (CAT-01), on NOTIFY `tariff_change`. Statement triggers on `tariff.cards`, `tariff.guideline_cards`, `tariff.insurer_override_cards` and `catalog.insurers` send it (migration 0058); PostgreSQL delivers it at commit, never for a rollback, so a change published or an insurer switched off through one process is in force in every process as soon as it commits (doc 14 §5 "every node"). The rows of a published card cannot change, so these four header tables cover every change in force. Each process LISTENs through AP-02 `listen`. The three publish events still call `invalidate()` in the process that runs their job, and as a backstop each entry is re-checked against the stored checksums after `BUNDLE_MAX_AGE_MS` = 3 s *(confirm: the age)*.
  7. **ETag.** `etag = SHA-256(rate card checksum ‖ guideline checksum ‖ sorted override checksums)` (doc 06 §3). `GET /tariff/bundle` answers `304` on `If-None-Match`, else the whole document as JSON with decimal strings. `Cache-Control: private, no-cache` so the client always revalidates.
  8. The response contains only published tariff data (no user ids, no drafts), so it is safe for every signed-in role; it is not public.
  9. `bundleFor(on, insurerId)` returns `{rateCard, guideline, insurerOverride?}`; an unknown or inactive `insurerId` is the caller's validation error (QUO-01).
- **Errors:** `no_active_rate_card` (503), `validation_failed` (422, bad `on`).
- **Tests:** resolves the right card on 2023-06-01, 2024-06-01 and today, and the right guideline on 2026-12-14 and 2026-12-15; a date before 2022-06-01 is 503; second call does not hit the database; a publish event causes a reload and a new ETag; an override tied to a superseded guideline is skipped; `If-None-Match` returns 304; two overrides of different insurers both appear.

---

## QUO-01 `calculation` — Stateless `/quotes/calculate` and `/comparisons/calculate`

**HLD:**

- **Purpose:** run calc-core on the server for a request and a date, without persisting anything. The same function is the first step of a quote save (QUO-02).
- **Owns:** no tables.
- **Public interface:**
  - Service: `calculateQuote(input, principal): CalcResult`, `calculateComparison(input, principal): ComparisonResult`.
  - Routes (doc 06 §4, any signed-in user): `POST /quotes/calculate`, `POST /comparisons/calculate`.
  - Events: none.
- **Depends on:** TAR-04, CAT-01, CC-10, base · **Used by:** QUO-02
- **Requirements:** FR-K1 to FR-K12, FR-Q3, ADR-05, NFR-2, OQ-01 · **Phase:** P2

**LLD:**

- **Files:** `quotes/calculation/index.ts`, `service.ts`, `routes.ts`, `error-map.ts`, `calculation.test.ts`.

```ts
interface CalculateInput {
  vehicleClass: string; policyVariant: "comprehensive" | "liability_only" | "own_damage_only";
  insurerId?: string; asOf?: string;                       // IST date, default today
  rounding?: RoundingPolicyCode;                           // resolve per insurer and card (doc 03 §6)
  inputs: Record<string, unknown>;                         // validated by calc-core against the capability
}
interface ComparisonInput extends Omit<CalculateInput, "insurerId"> {
  columns: { insurerId?: string; overrides?: Record<string, unknown> }[];   // 2..4
}
interface ComparisonResult { columns: ({ ok: true; result: CalcResult } | { ok: false; problem: Problem })[] }
function calculateQuote(i: CalculateInput, p: Principal): Promise<CalcResult>;
function calculateComparison(i: ComparisonInput, p: Principal): Promise<ComparisonResult>;
```

- **Behaviour:**
  1. Request shape is checked by the route schema (allow-listed fields, AP-05); field rules are checked by calc-core's `validateRequest` (CC-06) from the capability, so there is one rule list.
  2. `asOf` defaults to today IST. A future date is allowed only if a card covers it; otherwise TAR-04 answers 503. Whether non-staff callers may pass a past `as_of` is not specified *(confirm)*; the default allows it because results are not persisted.
  3. `insurerId`, when given, must be an active insurer serving `motor` (CAT-01); else `validation_failed` on `insurer_id`.
  4. `bundle = TAR-04.bundleFor(asOf, insurerId)`; `result = CC-10.calculate(request, bundle, {asOf, rounding})`. No I/O after the bundle is loaded; no database write, no audit row (nothing changed).
  5. `result.meta.pricing_source` is `insurer_override` when the bundle carried an override for that insurer, else `base_tariff`; `disclosure_sections[]` come from the guideline in the bundle (doc 03 §8).
  6. **Comparison.** 2 to 4 columns. Each column is one independent calculation of the shared request with the column's `insurerId` and optional per-column cover or add-on overrides merged over `inputs` (doc 06 §4). All columns use the same `asOf`, rate card and guideline. A column that fails validation returns its problem in place; the other columns still return (the HTTP status is 200 when at least the request shape was valid) *(confirm: doc 06 does not say whether one bad column fails the whole call)*. Nothing is persisted; saving a column is a normal `POST /quotes`.
  7. **Error map** (doc 03 §11): `ValidationError → 422 validation_failed` with `errors{field:[msg]}` keyed by capability field names; `UnsupportedCombinationError → 422 unsupported_combination`; `MissingTariffError → 422 tariff_missing`; `GuidelineViolationError → 422 guideline_violation`; TAR-04 `no_active_rate_card → 503`. Any other throw is a 500 with no internals.
  8. Money in the response is 2-dp strings; rates 3-dp strings. The route is rate-limited per user (AP-05).
  9. Target: p95 under 150 ms (NFR-2); the calculation itself is CPU-only (doc 03 §12).
- **Errors:** `validation_failed`, `unsupported_combination`, `tariff_missing`, `guideline_violation` (all 422), `no_active_rate_card` (503).
- **Tests:** golden vectors G1–G4 through the route equal the calc-core fixtures; the same request on three as-of dates uses three cards; zone C for a two-wheeler is 422 `unsupported_combination`; unknown insurer is 422; comparison of 1 or 5 columns is 422; a column with an override shows `insurer_override` and one without shows `base_tariff`; nothing is written to any table.

---

## QUO-02 `quotes` — Verified, immutable quote records: persist, list, hide, convert prefill

**HLD:**

- **Purpose:** the system of record for quotes. Recalculates on the server, stores the immutable snapshot, and serves history.
- **Owns:** `quotes.quotes`, `quotes.subjects`.
- **Public interface:**
  - Service: `saveQuote`, `getQuote`, `listQuotes`, `hideQuote`, `convertPrefill`, `getQuoteForPolicy(quoteId)` (read used by POL-02).
  - Routes (doc 06 §4): `POST /quotes`, `GET /quotes`, `GET /quotes/{id}`, `DELETE /quotes/{id}` (any signed-in user, own rows; staff all), `POST /quotes/{id}/convert` (operations, super_admin, enabled active partner).
  - Events published: `QuoteSaved {quoteId, ownerUserId}`.
  - Ports implemented: `Purger` (AP-20), `Anonymiser` and `DataExporter` (IAM-10).
- **Depends on:** QUO-01, AP-11, base · **Used by:** QUO-03, POL-02, RPT-01 (read views)
- **Requirements:** FR-Q1, FR-Q2, FR-Q6, FR-K12, ADR-05, NFR-1, OQ-27, OQ-33, S16 · **Phase:** P2

**LLD:**

- **Files:** `quotes/quotes/index.ts`, `service.ts`, `repository.ts`, `routes.ts`, `convert.ts`, `ports.ts`, `quotes.test.ts`.

```ts
interface SaveQuoteInput extends CalculateInput {
  clientRequestId: string; sourceWorkspaceId: string; sourceCardId: string;   // client-minted UUIDs
  insuredName?: string; vehicleNo?: string;
}
interface QuoteRecord {
  id: string; rateCardId: string; rateCardChecksum: string; guidelineId: string; guidelineChecksum: string;
  insurerId: string | null; insurerOverrideId: string | null; insurerOverrideChecksum: string | null;
  engineVersion: string; roundingPolicy: RoundingPolicyCode; pricingOn: string;
  lines: Line[]; totalOd: string; totalTp: string; disclosureSections: DisclosureSection[];
  netPremium: string; gstTotal: string; finalPremium: string;
  pdf: { status: "pending" | "ready" | "failed" }; createdAt: string;
}
function saveQuote(i: SaveQuoteInput, p: Principal): Promise<{ quote: QuoteRecord; created: boolean }>;
function listQuotes(p: Principal, f: QuoteFilter, page: Page): Promise<Paged<QuoteSummary>>;
function hideQuote(id: string, p: Principal): Promise<void>;
function convertPrefill(id: string, p: Principal): Promise<PolicyPrefill>;
```

- **Behaviour:**
  1. **Save.** `POST /quotes` (`Idempotency-Key` accepted, AP-05). The server calls `QUO-01.calculateQuote` with the request; totals or lines sent by the client are not in the schema and are ignored (S16).
  2. **Idempotency.** `SELECT … WHERE owner_user_id = :me AND client_request_id = :id` first; if found, return that quote with `200` and `created = false`. Otherwise insert; a concurrent duplicate fails on `UNIQUE (owner_user_id, client_request_id)` and the service re-reads and returns the winner. A repeat with a different body still returns the original (the key, not the body, identifies the request).
  3. **One transaction**, actor from the session: insert `quotes.quotes` (id = server UUID v7; `cover_type` = `policy_variant`; `pricing_on` = `as_of`; `calculation_inputs` = the validated request echo; `premium_lines` = `lines[]`; the five promoted totals; the ids and checksums of card, guideline and override from `meta`); insert `quotes.subjects` only when `insured_name` or `vehicle_no` is present (registration normalised to upper case without spaces, patterns of doc 04 §2.2); audit `quote_saved`; publish `QuoteSaved`. `ck_quotes_final_premium` re-checks `final = net + gst`.
  4. **Immutability.** No update or delete of a quote row: grants and `platform.forbid_mutation()` enforce it. Pressing Get Quotation again on an edited card sends a new `client_request_id` and creates a new row with the same `source_workspace_card_id`.
  5. **Read.** `GET /quotes/{id}` returns the full snapshot (stored lines, never recomputed). Disclosure sections are stored inside `premium_lines`/the snapshot, since `quotes.quotes` has no separate column for them *(confirm: doc 05 §5 does not name where `disclosure_sections` is stored)*. RLS scopes rows to `owner_user_id`; a row that is not the caller's is `404`, not `403`.
  6. **List.** Own quotes (staff: all), `hidden_at IS NULL`, newest first on `(owner_user_id, created_at desc)`, cursor pagination; filters `vehicle_class`, `cover_type`, `from`, `to`, `q`. `q` matches `quotes.subjects.insured_name` and `vehicle_registration_number` (case-insensitive prefix or substring *(confirm)*).
  7. **Hide.** `DELETE /quotes/{id}` sets `hidden_at = now()` (the one column-granted mutable field) and audits `quote_hidden`; repeating it is a no-op.
  8. **Convert prefill** (FR-Q6). Allowed when the global toggle in `platform.settings` is on and the caller is operations, super_admin, or an `active` partner with `is_self_booking_enabled` (the partner check comes from the `Principal`, built by IAM-04 with PRT-01's enricher; QUO-02 does not import PRT). If `pricing_on + quote_validity_days` (AP-11, default 15) is before today IST the answer is `quote_expired`: the user recalculates first. The result is a draft DTO (class, cover type, insurer, OD/TP split, net premium, insured name, registration) plus `source_quote_id`; nothing is written. POL-02 performs the booking and stores `policies.source_quote_id`.
  9. **PDF status** in responses is read from QUO-03's document row through a function injected by `AP-00` (QUO-02 does not import QUO-03).
  10. **Ports.** `Purger`: delete `quotes.subjects` rows whose quote is older than 2 years (doc 05 §11.1); quotes themselves are kept 7 years, and their deletion after that is not designed yet *(confirm with counsel)*. `Anonymiser`: on user anonymisation delete that user's `quotes.subjects` rows; quote rows stay (they hold no PII). `DataExporter`: the user's quotes with subjects.
- **Errors:** `validation_failed`, `unsupported_combination`, `tariff_missing`, `guideline_violation` (422, from QUO-01), `no_active_rate_card` (503), `not_found` (404), `forbidden` (403, convert not permitted), `conversion_disabled` (403), `quote_expired` (409).
- **Tests:** client-sent totals do not affect the stored figures; two concurrent saves with one `client_request_id` leave one row and both get the same id; stored quote recomputed from its `meta` and inputs equals the stored lines (snapshot integrity, doc 10 §4); update and delete are refused for `calc_app`; another user's quote is 404; hidden quotes leave the list but stay readable by id *(confirm)*; convert is refused when either toggle is off and when the quote is past validity; the purger removes subjects older than 2 years and nothing else.

---

## QUO-03 `quote-documents` — Quote PDF, share and QR verification

**HLD:**

- **Purpose:** everything that leaves the system about a saved quote: the PDF, the share message, and the optional public authenticity check.
- **Owns:** no tables of its own. Writes `platform.documents` rows with `quote_id` through AP-10.
- **Public interface:**
  - Service: `createQuoteDocuments(deps)` gives `requestPdf(trx, quoteId)`, `pdfStatus(trx, quoteId)`, the queue `quotes.pdf` and the routes.
  - Routes (doc 06 §4): `GET /quotes/{id}/pdf` (owner or staff), `POST /quotes/{id}/share` (owner or staff), `GET /quotes/verify?t=` (no auth, only when enabled).
  - Events handled: none. QUO-02 calls `requestPdf` through its `QuoteDocumentsPort` in the transaction that saves the quote: one queue hop instead of two (NFR-2), and a saved quote always has a job.
  - Ports implemented: `DocumentOwnerPolicy` (AP-10) for owner kind `quote`.
- **Depends on:** QUO-02, AP-06, AP-10, AP-11, AP-13, AP-14 · **Used by:** WEB-05 (over HTTP), QUO-02 (status, injected)
- **Requirements:** FR-Q4, FR-Q5, OQ-30, OQ-33, ADR-09, S9, NFR (quote to PDF under 5 s p95) · **Phase:** P2

**LLD:**

- **Files:** `quotes/quote-documents/index.ts` (job, routes, document policy), `snapshot.ts` (what is printed), `verify.ts` (the QR token), `quote-documents.test.ts`. The template is AP-14's `pdf/templates/quote.ts`.

```ts
function renderQuotePdf(job: { quoteId: string; eventId: string }): Promise<void>;       // worker role
function getQuotePdf(id: string, p: Principal): Promise<{ status: 200; url: string; expiresAt: string } | { status: 202 }>;
function shareQuote(id: string, a: { channel: "whatsapp" | "email"; to: string }, p: Principal): Promise<{ deepLink?: string; sent?: boolean }>;
function issueVerifyToken(quoteId: string): string;                                        // signed, no PII
function verifyQuote(token: string): Promise<{ valid: boolean; expired: boolean; quoteDate?: string; validUntil?: string;
  vehicleClass?: string; rateCardChecksum?: string; finalPremium?: string }>;
```

- **Behaviour:**
  1. **Job.** Saving a quote enqueues one PDF job (queue `quotes.pdf`, `exclusive`, singleton key = quote id: a second open job of the quote is dropped). The payload is `{quoteId}`; the insured's name never enters the queue. If a `pdf` document already exists for the quote the handler exits.
  2. **Render.** The worker loads the quote through QUO-02 as the `system` actor and renders the HTML template with AP-14 (Playwright `page.pdf()`). The template uses only the stored snapshot: lines, totals, `disclosure_sections`, ids and checksums. It never recalculates, so a re-render is identical.
  3. **Layout** (doc 07 §4): one A4 portrait page; insurer logo and name (or the brand when no insurer); "Quotation for {Comprehensive Package | Liability Only | Stand-alone Own Damage}"; date; class and zone; insured block (name and registration from `quotes.subjects` when present); breakdown grouped by the snapshot's disclosure sections (A. Own Damage / B. Liability, or Sections I–IV with mandatory or optional marks for two-wheeler and private car from 2026-12-15); net premium, GST per group, total including GST; disclaimer text of doc 07 §3; brand and contact line from `platform.settings`; quote id, rate-card code and validity date (`pricing_on + quote_validity_days`, from the setting at rendering). A logo that cannot be read is left out; the insurer's name is always printed. Embedded font subset containing `₹`; target under 80 KB. Amounts in Indian digit grouping.
  4. **Store.** The bytes go to private storage through AP-10 as a `platform.documents` row with `quote_id`, `document_type = 'pdf'`, `version_number = 1`, content hash and size. A re-render after a template fix creates the next version; the highest version is current.
  5. **Failure.** AP-08 retries with backoff; after the last attempt the job is dead-lettered and `pdfStatus` is `failed`. A backlog never blocks `calculate` or `POST /quotes` (doc 08 §5).
  6. **Download.** `GET /quotes/{id}/pdf`: caller must be the owner or staff (`DocumentOwnerPolicy`, plus RLS on the quote). Current document present → `200 {url, expires_at}` with a signed URL valid 10 minutes; absent → `202` (and the job is re-enqueued if none is left), or `409 pdf_failed` when the newest job failed for good; redriving `quotes.pdf.dead` makes it pending again. No client-supplied path is ever used.
  7. **Share.** `whatsapp`: returns a `wa.me` deep link whose text contains a fresh signed PDF link; nothing is sent by the server. `email`: sends through AP-13 with the signed link. `to` is validated (Indian mobile or e-mail) and is not stored beyond the delivery log. Because the signed URL lasts 10 minutes, a link meant to be opened later needs a longer-lived share token; the specs give no lifetime for it *(confirm; doc 13 §2 names L4 share links as the replacement for public PDF URLs)*. A link sent by **SMS** must be a tagged template variable on a whitelisted domain (TRAI rules, doc 07 §7); SMS is not a share channel in doc 06.
  8. **QR verification** (OQ-33). Off unless `platform.settings` enables it. When on, the PDF carries a QR code of `/quotes/verify?t=<token>`; the token is the quote id and the printed validity date with an HMAC made with AP-06, so the answer agrees with the paper when the setting changes later; it holds no PII. The page at that path is WEB-05's `quote-verify`, which needs no sign-in. `verifyQuote` checks the signature in constant time, then returns only `valid`, `expired`, `quote_date`, `valid_until`, `vehicle_class`, `rate_card_checksum`, `final_premium`. A bad token returns `{valid: false}` with status 200 and the same timing; the route is rate-limited per IP (30 per minute, IAM-03 counter) *(confirm)*. When the setting is off the route answers 404. Turning the setting on does not add a QR to PDFs already rendered.
  9. Audit: `quote_pdf_rendered` (system), `quote_shared` (channel, never the recipient in clear), `quote_pdf_downloaded` is not audited (read) *(confirm)*.
- **Errors:** `not_found` (404), `forbidden` (403), `validation_failed` (422, bad `to` or channel), `pdf_failed` (409, when the job is dead-lettered and the caller asks for the PDF).
- **Tests:** one job delivered twice yields one document; the rendered PDF's text contains every line amount of the snapshot and the totals add up; `₹` renders; a second render of the same quote has the same text; non-owner gets 404; signed URL expires; share returns a WhatsApp link and never a public URL; verify returns no name or registration, rejects a tampered token, reports `expired` after the validity date, and is 404 when the setting is off.
