// TAR-01 to TAR-03. A single publication path applies the same maker/checker,
// validation, locking, audit and event requirements to all tariff documents.
import { TariffFormatError, type Finding, type ValidationReport } from "@calc-v2/calc-core";
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, principalOf, requireModule } from "../../platform/authz/index.js";
import { sha256 } from "../../platform/crypto/index.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { isoDate, pageOf, pageShape, paginate, problem, route, type Route } from "../../platform/http/index.js";
import { cardErrors, cardNotDraft, cardNotValidated, checksumMismatch, idParam, makerCheckerViolation,
  splitFindings, todayIst } from "./common.js";
import { byId, families, freeze, headers, publish, timeline, type Family, type Header } from "./headers.js";

// The freeze and publish steps and the card problems, for a family that runs its own publish (TAR-03).
export { batches, cardErrors, cardNotValidated, checksumMismatch, idParam, makerCheckerViolation, splitFindings, todayIst } from "./common.js";
export { byId, freeze, headers, publish, timeline, type Header } from "./headers.js";

export interface TariffDeps { db: Database; events: Events }
export const code = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9./_-]*$/);
export const source = z.string().trim().min(1).max(300).optional();

export interface Lifecycle<T> {
  kind: Family;
  schema: z.ZodType<T>;
  create(tx: Db, input: T, maker: string): Promise<string>;
  content(tx: Db, doc: Header): Promise<object>;
  review(tx: Db, doc: Header, on: string): Promise<{ report: ValidationReport; canonical: string }>;
}

/** The LLD's report: errors block, warnings never do; the checksum only when there is no error. */
export interface Review { errors: Finding[]; warnings: Finding[]; checksum?: string }

export function transaction<T>(db: Database, actor: Actor, work: (tx: Db) => Promise<T>, publishing = false) {
  return cardErrors(() => db.withTransaction(actor, async tx => {
    await requireModule(tx, "calculator");
    await timeline(tx, publishing);
    return work(tx);
  }));
}

export async function draft(tx: Db, kind: Family, id: string) {
  const doc = await byId(tx, kind, id, true);
  if (doc.status !== "draft") throw cardNotDraft();
  return doc;
}

/** The report of a card's content; a malformed card is `validation_failed`. */
async function reviewOf<T>(tx: Db, lifecycle: Lifecycle<T>, doc: Header, on: string): Promise<Review> {
  try {
    const { report, canonical } = await lifecycle.review(tx, doc, on);
    const { errors, warnings } = splitFindings(report.findings);
    return errors.length ? { errors, warnings } : { errors, warnings, checksum: sha256(canonical) };
  } catch (error) {
    if (error instanceof TariffFormatError) throw problem("validation_failed", { errors: { content: [error.message] } });
    throw error;
  }
}

/** A report with errors as the `validation_failed` problem (422) of the HTTP surface. */
function refuseErrors(result: Review): Review & { checksum: string } {
  if (result.errors.length || result.checksum === undefined) {
    const fields: Record<string, string[]> = Object.create(null);
    for (const issue of result.errors) (fields[[issue.table, issue.key].filter(Boolean).join(".") || "content"] ??= []).push(issue.message);
    throw problem("validation_failed", { errors: fields });
  }
  return { ...result, checksum: result.checksum };
}

/**
 * Validates a draft (TAR-01 behaviour 5): with any error the card stays a draft and the report is returned;
 * without, the checksum is stored and the card becomes `validated`. Warnings are returned, never stored.
 */
export async function validateDraft<T>(tx: Db, lifecycle: Lifecycle<T>, id: string): Promise<Review> {
  const kind = lifecycle.kind;
  const doc = await draft(tx, kind, id);
  const result = await reviewOf(tx, lifecycle, doc, todayIst());
  if (result.checksum === undefined) return result;
  await freeze(tx, kind, doc, result.checksum);
  await audit(tx, { action: kind + "_validated", entityType: kind, entityId: doc.id,
    metadata: { checksum: result.checksum, warnings: result.warnings.length } });
  return result;
}

/**
 * Publishes a validated card (TAR-01 behaviour 8) under the exclusive timeline lock: validated only, the checker
 * is not the maker, the checksum is taken again and compared, an open predecessor is closed at `validFrom`, then
 * the audit entry and the event. The step-up and the role are the route's guards.
 */
export async function publishValidated<T>(tx: Db, events: Events, lifecycle: Lifecycle<T>, id: string, userId: string,
  validFrom: string, validTo?: string): Promise<Header> {
  const kind = lifecycle.kind;
  await timeline(tx, true);
  const doc = await byId(tx, kind, id, true);
  if (doc.status !== "validated") throw cardNotValidated();
  if (doc.created_by_user_id === userId) throw makerCheckerViolation();
  if (validTo && validTo <= validFrom) throw problem("validation_failed", { errors: { valid_to: ["Must follow valid_from"] } });
  const result = refuseErrors(await reviewOf(tx, lifecycle, doc, validFrom));
  if (doc.checksum !== result.checksum) throw checksumMismatch();
  const published = await publish(tx, kind, doc, validFrom, validTo, userId);
  await audit(tx, { action: kind + "_published", entityType: kind, entityId: doc.id,
    metadata: { checksum: doc.checksum, valid_from: validFrom, valid_to: validTo ?? null } });
  await announce(events, tx, kind, doc, validFrom, doc.checksum);
  return published;
}

async function announce(events: Events, tx: Db, kind: Family, doc: Header, validFrom: string, checksum: string) {
  const common = { validFrom, checksum };
  if (kind === "rate_card") {
    await events.publish(tx, { name: "RateCardPublished", rateCardId: doc.id, rateCardCode: doc.code, ...common });
  } else if (kind === "guideline") {
    await events.publish(tx, { name: "GuidelinePublished", guidelineId: doc.id, guidelineCode: doc.code, ...common });
  } else {
    if (!doc.insurer_id) throw new Error("Override without an insurer");
    await events.publish(tx, { name: "InsurerOverridePublished", insurerOverrideId: doc.id, overrideCode: doc.code,
      insurerId: doc.insurer_id, ...common });
  }
}

/** Create (TAR-01 rule 2): a `draft` header whose maker is `maker`, audited. */
export async function createDocument<T>(tx: Db, lifecycle: Lifecycle<T>, input: T, maker: string): Promise<Header> {
  const id = await lifecycle.create(tx, input, maker);
  await audit(tx, { action: lifecycle.kind + "_created", entityType: lifecycle.kind, entityId: id });
  return byId(tx, lifecycle.kind, id);
}

/** The headers of one family, newest first, optionally by status and after a keyset id. */
export async function listDocuments(tx: Db, kind: Family,
  options: { status?: "draft" | "validated" | "published"; after?: string; limit?: number } = {}): Promise<Header[]> {
  const key = families[kind].id;
  return headers(tx, kind, sql`true
    ${options.status ? sql`and status = ${options.status}` : sql``}
    ${options.after ? sql`and ${sql.ref(key)} < ${options.after}::uuid` : sql``}`, options.limit);
}

/** A validation that passed: no error, the stored checksum. */
export type ReviewResult = Review & { checksum: string };

/**
 * Validate for a service that answers with a problem (TAR-02, TAR-03): `validateDraft`, with any error
 * refused as `validation_failed` (the card stays a draft).
 */
export async function validateDocument<T>(tx: Db, lifecycle: Lifecycle<T>, id: string): Promise<ReviewResult> {
  return refuseErrors(await validateDraft(tx, lifecycle, id));
}

/** Publish (TAR-01 rule 8) under the name the TAR-02 and TAR-03 services use. */
export const publishDocument = publishValidated;

const list = z.object({ ...pageShape, "filter[status]": z.enum(["draft", "validated", "published"]).optional() });
const open = z.object({ valid_from: isoDate });
const bounded = open.extend({ valid_to: isoDate.optional() });

export function lifecycleRoutes<T>({ db, events }: TariffDeps, lifecycle: Lifecycle<T>): Route[] {
  const kind = lifecycle.kind;
  const { path } = families[kind];
  const detail = path + "/:id";
  return [
    route({ method: "GET", path, access: accessFor("GET", path), query: list,
      handler: ({ request, query }) => transaction(db, actorOf(request), async tx => {
        const page = pageOf(query);
        const after = page.after?.["id"];
        if (page.after && !z.uuid().safeParse(after).success) throw problem("bad_request");
        const status = query["filter[status]"];
        const rows = await listDocuments(tx, kind, { ...(status ? { status } : {}), ...(after ? { after: String(after) } : {}), limit: page.limit });
        return paginate(rows, page, r => ({ id: r.id }));
      }) }),
    route({ method: "POST", path, access: accessFor("POST", path), body: lifecycle.schema,
      handler: ({ request, body, reply }) => transaction(db, actorOf(request), async tx => {
        const created = await createDocument(tx, lifecycle, body, principalOf(request).userId);
        void reply.code(201);
        return created;
      }) }),
    route({ method: "GET", path: detail, access: accessFor("GET", detail),
      handler: ({ request, params }) => transaction(db, actorOf(request), async tx => {
        // A share lock: a concurrent import (which locks the header for update) cannot interleave.
        const doc = await byId(tx, kind, idParam(params), "share");
        return { ...doc, content: await lifecycle.content(tx, doc) };
      }) }),
    route({ method: "POST", path: detail + "/validate", access: accessFor("POST", detail + "/validate"),
      body: z.object({}),
      handler: ({ request, params }) => transaction(db, actorOf(request), async tx =>
        refuseErrors(await validateDraft(tx, lifecycle, idParam(params)))) }),
    route({ method: "POST", path: detail + "/publish", access: accessFor("POST", detail + "/publish"),
      stepUp: "rate_card_publish", body: kind === "insurer_override" ? bounded : open,
      handler: ({ request, params, body }) => transaction(db, actorOf(request), async tx => {
        const { valid_from, valid_to } = body as z.infer<typeof bounded>;
        return publishValidated(tx, events, lifecycle, idParam(params), principalOf(request).userId, valid_from, valid_to);
      }, true) }),
  ];
}
