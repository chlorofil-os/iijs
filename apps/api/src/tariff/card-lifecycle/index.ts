// TAR-01 to TAR-03. A single publication path applies the same maker/checker,
// validation, locking, audit and event requirements to all tariff documents.
import { TariffFormatError, type ValidationReport } from "@calc-v2/calc-core";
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

export { batches, idParam, todayIst } from "./common.js";
export { byId, headers, timeline, type Header } from "./headers.js";

export interface TariffDeps { db: Database; events: Events }
export const code = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9./_-]*$/);
export const source = z.string().trim().min(1).max(300).optional();

interface Lifecycle<T> {
  kind: Family;
  schema: z.ZodType<T>;
  create(tx: Db, input: T, maker: string): Promise<string>;
  content(tx: Db, doc: Header): Promise<object>;
  review(tx: Db, doc: Header, on: string): Promise<{ report: ValidationReport; canonical: string }>;
}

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

async function review<T>(tx: Db, lifecycle: Lifecycle<T>, doc: Header, on: string) {
  try {
    const { report, canonical } = await lifecycle.review(tx, doc, on);
    const { errors, warnings } = splitFindings(report.findings);
    if (errors.length) {
      const fields: Record<string, string[]> = Object.create(null);
      for (const issue of errors) (fields[[issue.table, issue.key].filter(Boolean).join(".") || "content"] ??= []).push(issue.message);
      throw problem("validation_failed", { errors: fields });
    }
    return { errors, warnings, checksum: sha256(canonical) };
  } catch (error) {
    if (error instanceof TariffFormatError) throw problem("validation_failed", { errors: { content: [error.message] } });
    throw error;
  }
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

const list = z.object({ ...pageShape, "filter[status]": z.enum(["draft", "validated", "published"]).optional() });
const open = z.object({ valid_from: isoDate });
const bounded = open.extend({ valid_to: isoDate.optional() });

export function lifecycleRoutes<T>({ db, events }: TariffDeps, lifecycle: Lifecycle<T>): Route[] {
  const kind = lifecycle.kind;
  const { path, id: key } = families[kind];
  const detail = path + "/:id";
  return [
    route({ method: "GET", path, access: accessFor("GET", path), query: list,
      handler: ({ request, query }) => transaction(db, actorOf(request), async tx => {
        const page = pageOf(query);
        const after = page.after?.["id"];
        if (page.after && !z.uuid().safeParse(after).success) throw problem("bad_request");
        const status = query["filter[status]"];
        const rows = await headers(tx, kind, sql`true
          ${status ? sql`and status = ${status}` : sql``}
          ${after ? sql`and ${sql.ref(key)} < ${after}::uuid` : sql``}`, page.limit);
        return paginate(rows, page, r => ({ id: r.id }));
      }) }),
    route({ method: "POST", path, access: accessFor("POST", path), body: lifecycle.schema,
      handler: ({ request, body, reply }) => transaction(db, actorOf(request), async tx => {
        const id = await lifecycle.create(tx, body, principalOf(request).userId);
        await audit(tx, { action: kind + "_created", entityType: kind, entityId: id });
        void reply.code(201);
        return byId(tx, kind, id);
      }) }),
    route({ method: "GET", path: detail, access: accessFor("GET", detail),
      handler: ({ request, params }) => transaction(db, actorOf(request), async tx => {
        // A share lock: a concurrent import (which locks the header for update) cannot interleave.
        const doc = await byId(tx, kind, idParam(params), "share");
        return { ...doc, content: await lifecycle.content(tx, doc) };
      }) }),
    route({ method: "POST", path: detail + "/validate", access: accessFor("POST", detail + "/validate"),
      body: z.object({}),
      handler: ({ request, params }) => transaction(db, actorOf(request), async tx => {
        const doc = await draft(tx, kind, idParam(params));
        const result = await review(tx, lifecycle, doc, todayIst());
        await freeze(tx, kind, doc, result.checksum);
        await audit(tx, { action: kind + "_validated", entityType: kind, entityId: doc.id,
          metadata: { checksum: result.checksum, warnings: result.warnings.length } });
        return result;
      }) }),
    route({ method: "POST", path: detail + "/publish", access: accessFor("POST", detail + "/publish"),
      stepUp: "rate_card_publish", body: kind === "insurer_override" ? bounded : open,
      handler: ({ request, params, body }) => transaction(db, actorOf(request), async tx => {
        const doc = await byId(tx, kind, idParam(params), true);
        const userId = principalOf(request).userId;
        if (doc.status !== "validated") throw cardNotValidated();
        if (doc.created_by_user_id === userId) throw makerCheckerViolation();
        const { valid_from, valid_to } = body as z.infer<typeof bounded>;
        if (valid_to && valid_to <= valid_from) throw problem("validation_failed", { errors: { valid_to: ["Must follow valid_from"] } });
        const result = await review(tx, lifecycle, doc, valid_from);
        if (doc.checksum !== result.checksum) throw checksumMismatch();
        const published = await publish(tx, kind, doc, valid_from, valid_to, userId);
        await audit(tx, { action: kind + "_published", entityType: kind, entityId: doc.id,
          metadata: { checksum: doc.checksum, valid_from, valid_to: valid_to ?? null } });
        await announce(events, tx, kind, doc, valid_from, doc.checksum);
        return published;
      }, true) }),
  ];
}
