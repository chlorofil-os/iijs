// TAR-02 guidelines: the service (specs/17 "## TAR-02" HLD and LLD). The lifecycle (states, frozen content,
// checksum, maker ≠ checker, closing the open predecessor) is the shared `tariff/card-lifecycle` path of
// TAR-01 rules 1, 4, 5, 6 and 8 (behaviour 1); this file adds what is particular to a guideline: its rule
// tables, the guideline review on top of CC-11 (behaviour 3) and the as-of read.
import {
  canonicaliseGuideline, parseGuideline, validateGuideline as validateWithCore,
  type Finding, type RegulatoryGuideline, type ValidationReport as CoreReport,
} from "@calc-v2/calc-core";
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import {
  byId, code, createDocument, draft, headers, listDocuments, publishDocument, source, validateDocument,
  type Header, type Lifecycle,
} from "../card-lifecycle/index.js";
import { insertDraft, replaceRules, selectRules, type GuidelineRules } from "./repository.js";
import { guidelineDocument } from "./serialise.js";

export type GuidelineHeader = Header;

/** The LLD's report (TAR-01 shape): errors block, warnings are for human sign-off; `checksum` once validated. */
export interface ValidationReport {
  errors: Finding[];
  warnings: Finding[];
  checksum?: string;
}

export interface GuidelineDraftInput {
  guidelineCode: string;
  sourceReference?: string | null;
}

const ANY = "*";
const OVERRIDE_TABLE = "guideline_override_rules";
const DISCLOSURE_TABLE = "guideline_disclosure_rules";

const same = (a: string | undefined, b: string | undefined) => (a ?? null) === (b ?? null);

/**
 * Behaviour 3: CC-11's guideline rules, with the two differences this unit's LLD states.
 *
 * - `third_party_amount` or `tax_rule` not `locked` is an **error** here (MoRTH rules and GST law, doc 03 §7A);
 *   CC-11 reports it as a warning, so its `statutory_locked` finding is raised to an error.
 * - A class-specific row identical to the `'*'` row of the same target (override: same kind and key, same
 *   mutability and bounds; disclosure: same line, same section, label, order and flags) is a warning
 *   (`same_as_default`). (confirm) `rule_note` is free text the engine never reads, so it is not compared.
 *
 * Kept as CC-11 has them: `bounded` needs a `min` or a `max` (the migration's `ck_guideline_override_rules_bounds`
 * allows a one-sided bound and CC-04 treats a missing bound as open), `min ≤ max`, a `('*','*')` disclosure row
 * (which also makes every `(class, line)` pair resolvable), consistent sections and known capability keys.
 */
export function reviewGuideline(guide: RegulatoryGuideline): CoreReport {
  const findings: Finding[] = validateWithCore(guide).findings.map(f =>
    f.rule === "statutory_locked" ? { ...f, severity: "error" as const } : f);

  for (const r of guide.overrideRules) {
    if (r.vehicleClass === ANY) continue;
    const base = guide.overrideRules.find(d => d.vehicleClass === ANY && d.targetKind === r.targetKind && d.targetKey === r.targetKey);
    if (base && base.mutability === r.mutability && same(base.min, r.min) && same(base.max, r.max)) {
      findings.push({ rule: "same_as_default", severity: "warning", table: OVERRIDE_TABLE,
        key: [r.vehicleClass, r.targetKind, r.targetKey].join("/"), message: "the class row repeats the '*' row" });
    }
  }
  for (const r of guide.disclosureRules) {
    if (r.vehicleClass === ANY) continue;
    const base = guide.disclosureRules.find(d => d.vehicleClass === ANY && d.premiumLineCode === r.premiumLineCode);
    if (base && base.sectionCode === r.sectionCode && base.sectionLabel === r.sectionLabel && base.sortOrder === r.sortOrder &&
      base.isMandatory === r.isMandatory && base.isOptionFormRequired === r.isOptionFormRequired) {
      findings.push({ rule: "same_as_default", severity: "warning", table: DISCLOSURE_TABLE,
        key: [r.vehicleClass, r.premiumLineCode].join("/"), message: "the class row repeats the '*' row" });
    }
  }
  return { ok: !findings.some(f => f.severity === "error"), findings };
}

/** The lifecycle hooks of a guideline card for the shared card path (routes and service alike). */
export const guidelineLifecycle: Lifecycle<GuidelineDraftInput> = {
  kind: "guideline",
  // The service input; the routes keep the snake_case body of doc 06 and map it (routes.ts).
  schema: z.object({ guidelineCode: code, sourceReference: source.nullable() }),
  create: (tx, input, maker) => insertDraft(tx, input, maker),
  content: (tx, doc) => selectRules(tx, doc.id),
  async review(tx, doc) {
    const guide = parseGuideline(await guidelineDocument(tx, doc));
    return { report: reviewGuideline(guide), canonical: canonicaliseGuideline(guide) };
  },
};

/** `WHERE status = 'published' AND valid_during @> :date` (TAR-01 rule 10); at most one row by the exclusion. */
export async function findPublishedGuidelineOn(tx: Db, date: string): Promise<GuidelineHeader | null> {
  const [doc] = await headers(tx, "guideline", sql`status = 'published' and valid_during @> ${date}::date`, 1);
  return doc ?? null;
}

/** The guideline in force on `on` for TAR-04; none is a misconfiguration (503). */
export async function publishedGuideline(tx: Db, on: string): Promise<GuidelineHeader> {
  const doc = await findPublishedGuidelineOn(tx, on);
  if (!doc?.checksum) throw problem("no_active_guideline", { status: 503 });
  return doc;
}

/** The guideline an insurer override card references (TAR-03): it must be published. */
export async function referenceGuideline(tx: Db, id: string): Promise<GuidelineHeader> {
  const reference = await byId(tx, "guideline", id);
  if (reference.status !== "published") throw problem("validation_failed", { errors: { guideline_id: ["Expected a published guideline"] } });
  return reference;
}

/** The CC-04 in-memory document of a stored guideline. */
export async function loadGuideline(tx: Db, id: string): Promise<RegulatoryGuideline> {
  return parseGuideline(await guidelineDocument(tx, await byId(tx, "guideline", id)));
}

export async function listGuidelines(tx: Db,
  options: { status?: "draft" | "validated" | "published"; after?: string; limit?: number } = {}): Promise<GuidelineHeader[]> {
  return listDocuments(tx, "guideline", options);
}

/** The header and both rule tables; a share lock keeps a concurrent `putGuidelineRules` out. */
export async function getGuideline(tx: Db, id: string): Promise<GuidelineHeader & { content: Awaited<ReturnType<typeof selectRules>> }> {
  const doc = await byId(tx, "guideline", id, "share");
  return { ...doc, content: await selectRules(tx, doc.id) };
}

export async function createGuidelineDraft(tx: Db, input: GuidelineDraftInput, actor: Principal): Promise<GuidelineHeader> {
  return createDocument(tx, guidelineLifecycle, input, actor.userId);
}

/** Behaviour 2: replaces both rule tables of a draft in the caller's transaction. */
export async function putGuidelineRules(tx: Db, id: string, r: GuidelineRules, _actor: Principal): Promise<void> {
  await draft(tx, "guideline", id);
  await replaceRules(tx, id, r);
  await audit(tx, { action: "guideline_rules_imported", entityType: "guideline", entityId: id,
    metadata: { overrides: r.override.length, disclosures: r.disclosure.length } });
}

/** Behaviour 1 and 3: errors keep the draft (`validation_failed`); else the checksum is stored and it is `validated`. */
export async function validateGuideline(tx: Db, id: string, _actor: Principal): Promise<ValidationReport> {
  return validateDocument(tx, guidelineLifecycle, id);
}

export interface Guidelines {
  createGuidelineDraft: typeof createGuidelineDraft;
  putGuidelineRules: typeof putGuidelineRules;
  validateGuideline: typeof validateGuideline;
  /**
   * Behaviour 1 and 7: maker ≠ checker, checksum recomputed, the open predecessor closed at `validFrom`,
   * `GuidelinePublished` in the same transaction. The step-up (`rate_card_publish`) is the route's guard.
   */
  publishGuideline(tx: Db, id: string, validFrom: string, actor: Principal): Promise<GuidelineHeader>;
  listGuidelines: typeof listGuidelines;
  getGuideline: typeof getGuideline;
  loadGuideline: typeof loadGuideline;
  findPublishedGuidelineOn: typeof findPublishedGuidelineOn;
}

/**
 * The service of the HLD. Only `publishGuideline` needs a port (the events of AP-16), so the factory takes it.
 * (confirm) The HLD lists the functions without saying how the event port reaches them.
 */
export function createGuidelines(deps: { events: Events }): Guidelines {
  return {
    createGuidelineDraft, putGuidelineRules, validateGuideline, listGuidelines, getGuideline, loadGuideline,
    findPublishedGuidelineOn,
    publishGuideline: (tx, id, validFrom, actor) => publishDocument(tx, deps.events, guidelineLifecycle, id, actor.userId, validFrom),
  };
}
