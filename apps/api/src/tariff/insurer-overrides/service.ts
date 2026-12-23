// TAR-03 service (specs/17 "## TAR-03"). Insurer overrides are scoped to one published guideline: a card can change
// eligible own-damage and parameter rows, never TP amounts or tax rules (there is no row type for them). The
// lifecycle draft → validated → published, the freeze, the checksum and maker ≠ checker are those of TAR-01 and
// run on the shared card lifecycle of the tariff module.
import { canonicaliseGuideline, parseGuideline, parseInsurerOverride, TariffFormatError, validateInsurerOverride,
  type Finding, type InsurerOverrideCard, type RoundingPolicyCode } from "@calc-v2/calc-core";
import { sql } from "kysely";
import { findInsurer, listInsurers } from "../../catalog/catalog/index.js";
import { audit } from "../../platform/audit/index.js";
import type { Principal } from "../../platform/authz/index.js";
import { sha256 } from "../../platform/crypto/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import { byId, draft, headers, timeline, todayIst, type Header } from "../card-lifecycle/index.js";
// (confirm) The card lifecycle is a module-internal helper of the tariff units, not a unit of doc 14; its
// freeze and publish steps and its problems are not re-exported by its index.
import { cardNotValidated, checksumMismatch, makerCheckerViolation, splitFindings } from "../card-lifecycle/common.js";
import { freeze, publish } from "../card-lifecycle/headers.js";
import { guidelineDocument, referenceGuideline } from "../guidelines/index.js";
import { rateOn } from "../rate-cards/index.js";
import { insertCard, readRows, replaceRows } from "./repository.js";
import { odRecord, overrideJson, parameterRecord } from "./serialise.js";

const KIND = "insurer_override";

/** One OD override row. `'-'` in a key dimension is a wildcard / not applicable. */
export interface OdOverrideRow {
  vehicleClassCode: string; registrationZone: string; powertrain: string; tariffSubclass: string;
  vehicleAgeSlab: string; bandCode: string;
  overrideMode: "rate_percent" | "discount_percent";
  /** numeric(7,3) as a decimal string. */
  overrideValue: string;
}
export interface ParameterOverrideRow { vehicleClassCode: string | "*"; parameterKey: string; parameterValue: string; valueUnit: string }
export interface OverrideRows { od: OdOverrideRow[]; parameters: ParameterOverrideRow[] }

export type OverrideHeader = Header;

/**
 * The answer of a validation, as TAR-01 and TAR-02 answer it: the findings split by severity and the checksum the
 * card was frozen with. (confirm) The LLD names it `ValidationReport`, the name calc-core gives its own report.
 */
export interface OverrideValidation { errors: Finding[]; warnings: Finding[]; checksum: string }

async function activeMotor(tx: Db, id: string) {
  const insurer = await findInsurer(tx, id);
  if (!insurer?.isActive || !insurer.linesOfBusiness.includes("motor")) {
    throw problem("validation_failed", { errors: { insurer_id: ["Expected an active motor insurer"] } });
  }
}

/** The stored card as the calc-core document, its guideline named by code. */
export async function overrideDocument(tx: Db, doc: Header, guidelineCode: string) {
  return overrideJson(doc, await readRows(tx, doc.id), guidelineCode);
}

/** Findings → `{ "<table>.<row key>": [messages] }`, so the problem names the offending rows. */
function byRow(findings: readonly Finding[]): Record<string, string[]> {
  const fields: Record<string, string[]> = Object.create(null);
  for (const f of findings) (fields[[f.table, f.key].filter(Boolean).join(".") || "content"] ??= []).push(f.message);
  return fields;
}

/**
 * Behaviour 3: every row against the rule CC-04 resolves for its target, and against the base card in force (CC-11).
 * `on` is the date the card is checked for: today at validation, `valid_from` at publication.
 */
async function review(tx: Db, doc: Header, on: string): Promise<OverrideValidation> {
  if (!doc.guideline_id || !doc.insurer_id) throw problem("not_found");
  await activeMotor(tx, doc.insurer_id);
  const ref = await referenceGuideline(tx, doc.guideline_id);
  // Behaviour 5 (confirm): a valid_from outside the referenced guideline's valid_during is refused.
  if (doc.status === "validated" && (!ref.valid_from || on < ref.valid_from || (ref.valid_to && on >= ref.valid_to))) {
    throw problem("validation_failed", { errors: { valid_from: ["Outside the referenced guideline period"] } });
  }
  try {
    const guide = parseGuideline(await guidelineDocument(tx, ref));
    const base = await rateOn(tx, on < guide.validFrom ? guide.validFrom : on);
    const override = parseInsurerOverride(await overrideDocument(tx, doc, ref.code));
    const { errors, warnings } = splitFindings(validateInsurerOverride(override, guide, base).findings);
    const violations = errors.filter(f => f.rule === "guideline_check");
    if (violations.length) {
      throw problem("guideline_violation", { status: 422, detail: "Rows break a rule of the referenced guideline", errors: byRow(violations) });
    }
    if (errors.length) throw problem("validation_failed", { errors: byRow(errors) });
    return { errors, warnings, checksum: sha256(canonicaliseGuideline(override, doc.rounding_policy)) };
  } catch (error) {
    if (error instanceof TariffFormatError) throw problem("validation_failed", { errors: { content: [error.message] } });
    throw error;
  }
}

/** Behaviour 2: the insurer must exist and be an active motor insurer, the guideline must be published. */
export async function createOverrideDraft(tx: Db, a: { insurerId: string; overrideCode: string; guidelineId: string;
  sourceReference?: string; roundingPolicy?: RoundingPolicyCode }, actor: Principal): Promise<OverrideHeader> {
  await activeMotor(tx, a.insurerId);
  await referenceGuideline(tx, a.guidelineId);
  const id = await insertCard(tx, { overrideCode: a.overrideCode, insurerId: a.insurerId, guidelineId: a.guidelineId,
    sourceReference: a.sourceReference ?? null, roundingPolicy: a.roundingPolicy ?? null, createdBy: actor.userId });
  await audit(tx, { action: "insurer_override_created", entityType: KIND, entityId: id });
  return byId(tx, KIND, id);
}

/** Replaces the rows of a draft; a card past draft is `card_not_draft`. */
export async function putOverrideRows(tx: Db, id: string, rows: OverrideRows): Promise<void> {
  await draft(tx, KIND, id);
  await replaceRows(tx, id, rows.od.map(odRecord), rows.parameters.map(parameterRecord));
  await audit(tx, { action: "insurer_override_imported", entityType: KIND, entityId: id,
    metadata: { od: rows.od.length, parameters: rows.parameters.length } });
}

/** Validation gate (doc 03 §7A): a card with any error stays a draft; a clean one is frozen with its checksum. */
export async function validateOverride(tx: Db, id: string, _actor: Principal): Promise<OverrideValidation> {
  const doc = await draft(tx, KIND, id);
  const result = await review(tx, doc, todayIst());
  await freeze(tx, KIND, doc, result.checksum);
  await audit(tx, { action: "insurer_override_validated", entityType: KIND, entityId: doc.id,
    metadata: { checksum: result.checksum, warnings: result.warnings.length } });
  return result;
}

/**
 * Behaviour 5: `valid_during = [validFrom, validTo)`; the insurer's previous open override is closed at
 * `validFrom` in the same transaction (confirm). Overlap with another published override of the insurer is
 * `validity_overlap` (the exclusion constraint is the backstop). The checker must not be the maker; step-up
 * (`rate_card_publish`) is the route's guard. Publishes `InsurerOverridePublished` in the same transaction.
 */
export async function publishOverride(tx: Db, id: string, validFrom: string, validTo: string | null, actor: Principal,
  events: Events): Promise<OverrideHeader> {
  await timeline(tx, true);
  const doc = await byId(tx, KIND, id, true);
  if (doc.status !== "validated") throw cardNotValidated();
  if (doc.created_by_user_id === actor.userId) throw makerCheckerViolation();
  if (validTo && validTo <= validFrom) throw problem("validation_failed", { errors: { valid_to: ["Must follow valid_from"] } });
  const result = await review(tx, doc, validFrom);
  if (doc.checksum !== result.checksum) throw checksumMismatch();
  const published = await publish(tx, KIND, doc, validFrom, validTo ?? undefined, actor.userId);
  await audit(tx, { action: "insurer_override_published", entityType: KIND, entityId: doc.id,
    metadata: { checksum: doc.checksum, valid_from: validFrom, valid_to: validTo ?? null } });
  if (!doc.insurer_id) throw new Error("Override without an insurer");
  await events.publish(tx, { name: "InsurerOverridePublished", insurerOverrideId: doc.id, insurerId: doc.insurer_id,
    overrideCode: doc.code, validFrom, checksum: result.checksum });
  return published;
}

/** Newest first, keyset on the id. */
export async function listOverrides(tx: Db, q: { status?: Header["status"]; afterId?: string; limit: number }): Promise<OverrideHeader[]> {
  return headers(tx, KIND, sql`true
    ${q.status ? sql`and status = ${q.status}` : sql``}
    ${q.afterId ? sql`and insurer_override_id < ${q.afterId}::uuid` : sql``}`, q.limit);
}

/** The header and its rows. A share lock: a concurrent row import cannot interleave with the read. */
export async function getOverride(tx: Db, id: string) {
  const doc = await byId(tx, KIND, id, "share");
  return { ...doc, content: await readRows(tx, doc.id) };
}

/** The card as calc-core's `InsurerOverrideCard`. */
export async function loadOverride(tx: Db, id: string): Promise<InsurerOverrideCard> {
  const doc = await byId(tx, KIND, id);
  if (!doc.guideline_id) throw problem("not_found");
  const guide = await byId(tx, "guideline", doc.guideline_id);
  try {
    return parseInsurerOverride(await overrideDocument(tx, doc, guide.code));
  } catch (error) {
    if (error instanceof TariffFormatError) throw problem("validation_failed", { errors: { content: [error.message] } });
    throw error;
  }
}

/** Every published override in force on the IST date `on`, whatever its insurer or guideline (TAR-04 pairs them). */
export async function findPublishedOverridesOn(tx: Db, on: string): Promise<OverrideHeader[]> {
  return headers(tx, KIND, sql`status = 'published' and valid_during @> ${on}::date`);
}

/**
 * The published overrides on `on` that reference `guidelineId` and whose insurer is an active motor insurer
 * (behaviour 7, TAR-04 behaviour 4). Kept for TAR-04, which reads the bundle through it.
 */
export async function applicableOverrides(tx: Db, on: string, guidelineId: string) {
  const candidates = (await findPublishedOverridesOn(tx, on)).filter(row => row.guideline_id === guidelineId);
  if (!candidates.length) return [];
  const active = new Set((await listInsurers(tx, { lob: "motor" })).map(i => i.insurerId));
  return candidates.filter((row): row is Header & { insurer_id: string } => !!row.insurer_id && active.has(row.insurer_id));
}
