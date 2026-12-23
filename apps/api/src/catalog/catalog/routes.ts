// CAT-01 catalog, the routes (specs/17 "## CAT-01"; doc 06 §3 and §8 "Insurers"):
// `GET /insurers`, `GET /vehicle-classes`, `GET /vehicle-classes/{slug}/schema`,
// `GET /lookups/{set}` for any signed-in user; the insurer admin routes for tariff_admin and
// super_admin. Registered by AP-00 (wiring/tariff.ts).
import { Readable } from "node:stream";
import { z } from "zod";
import type { RateCard, TariffBundle } from "@calc-v2/calc-core";
import { accessFor, actorOf, isStaff, principalOf } from "../../platform/authz/index.js";
import { sha256 } from "../../platform/crypto/index.js";
import type { Database } from "../../platform/db/index.js";
import { sniffMediaType } from "../../platform/documents/index.js";
import type { Documents } from "../../platform/documents/index.js";
import { etag, etagOf, filterShape, filtersOf, isoDate, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { DOCUMENT_URL_TTL_SECONDS } from "../../platform/storage/index.js";
import type { Storage } from "../../platform/storage/index.js";
import { getLookup, isLookupSet, needsCard } from "./lookups.js";
import { classSchemas, type PublishedOptions } from "./schema-endpoint.js";
import {
  LINES_OF_BUSINESS,
  createInsurer,
  getInsurer,
  isVehicleClass,
  listInsurers,
  listVehicleClasses,
  setInsurerLogo,
  updateInsurer,
} from "./service.js";
import type { Insurer, LineOfBusiness } from "./service.js";

export interface CatalogRoutesDeps {
  db: Database;
  storage: Storage;
  documents: Pick<Documents, "readUpload">;
  /**
   * The published rate card on an IST date (today when absent), for the NCB and loading lists.
   * AP-00 hands in TAR-04 here, so CAT-01 does not import it (behaviour 6). Throws the
   * `no_active_rate_card` problem when none is in force.
   */
  bundleOn?: (on?: string) => Promise<TariffBundle>;
  /**
   * The published tariff for the class schema (behaviour 5): a cheap tag read and the bundle build.
   * Absent, or nothing in force on the date: the schema comes from the constant option lists.
   */
  publishedOptions?: PublishedOptions;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idParam(params: Readonly<Record<string, string>>): string {
  const id = params["id"] ?? "";
  if (!UUID.test(id)) throw problem("not_found");
  return id.toLowerCase();
}

const lob = z.enum(LINES_OF_BUSINESS as [LineOfBusiness, ...LineOfBusiness[]]);
const name = z.string().trim().min(1).max(200);
const aliases = z.array(z.string().trim().min(1).max(200)).max(50);

const listQuery = z.object({
  ...pageShape,
  ...filterShape({ lob }),
  include_inactive: z.enum(["true", "false"]).optional(),
});

const createBody = z.object({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Expected lower-case words joined by hyphens").max(100),
  name,
  lobs: z.array(lob).min(1).max(3),
  aliases: aliases.optional(),
  is_active: z.boolean().optional(),
});

const patchBody = z.object({
  name: name.optional(),
  lobs: z.array(lob).min(1).max(3).optional(),
  aliases: aliases.optional(),
  is_active: z.boolean().optional(),
  merged_into_insurer_id: z.uuid().nullable().optional(),
});

const lookupQuery = z.object({ on: isoDate.optional() });

/** Logos are images only (AP-10 sniffing; a PDF is refused). */
const LOGO_MEDIA_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg"]);

export function catalogRoutes(deps: CatalogRoutesDeps): Route[] {
  const { db, storage } = deps;
  const classSchemaOn = classSchemas(deps.publishedOptions);

  /** The short-lived signed URL of a logo; the key itself is never returned (behaviour 1). */
  async function logoUrl(insurer: Insurer): Promise<string | undefined> {
    if (insurer.logoObjectKey === null) return undefined;
    return (await storage.store.signedGetUrl(insurer.logoObjectKey, DOCUMENT_URL_TTL_SECONDS)).url;
  }

  /** doc 06 §3: `insurer_id → id`, `insurer_name → name`, `lines_of_business → lobs`. */
  async function insurerJson(insurer: Insurer, admin: boolean, withActive = admin): Promise<Record<string, unknown>> {
    const url = await logoUrl(insurer);
    const body: Record<string, unknown> = {
      id: insurer.insurerId,
      name: insurer.insurerName,
      slug: insurer.slug,
      ...(url === undefined ? {} : { logo_url: url }),
      lobs: insurer.linesOfBusiness,
    };
    if (withActive) body["is_active"] = insurer.isActive;
    if (admin) {
      body["aliases"] = insurer.aliases;
      body["merged_into_insurer_id"] = insurer.mergedIntoInsurerId;
      body["created_at"] = insurer.createdAt;
      body["updated_at"] = insurer.updatedAt;
    }
    return body;
  }

  return [
    route({
      method: "GET",
      path: "/insurers",
      query: listQuery,
      access: accessFor("GET", "/insurers"),
      handler: async ({ request, reply, query }) => {
        const staff = isStaff(principalOf(request));
        const includeInactive = query.include_inactive === "true";
        // Behaviour 1: only staff may ask for inactive insurers.
        if (includeInactive && !staff) throw problem("forbidden", { detail: "include_inactive is for staff" });
        const page = pageOf(query);
        const after = page.after?.["slug"];
        const filters = filtersOf(query);
        const rows = await db.withTransaction(actorOf(request), (trx) =>
          listInsurers(trx, {
            includeInactive,
            limit: page.limit,
            ...(filters.lob === undefined ? {} : { lob: filters.lob }),
            ...(typeof after === "string" ? { afterSlug: after } : {}),
          }),
        );
        const body = paginate(await Promise.all(rows.map((row) => insurerJson(row, false, includeInactive))), page, (row) => ({ slug: row["slug"] as string }));
        // The signed logo URLs change on every call: the tag covers the catalogue fields only.
        const tag = etagOf(JSON.stringify(rows.map((row) => [row.insurerId, row.insurerName, row.linesOfBusiness, row.isActive, row.logoObjectKey !== null])));
        if (etag(request, reply, tag)) return undefined;
        return body;
      },
    }),

    route({
      method: "GET",
      path: "/insurers/:id",
      access: accessFor("GET", "/insurers/:id"),
      handler: async ({ request, params }) => {
        const insurer = await db.withTransaction(actorOf(request), (trx) => getInsurer(trx, idParam(params)));
        return insurerJson(insurer, true);
      },
    }),

    route({
      method: "POST",
      path: "/insurers",
      body: createBody,
      access: accessFor("POST", "/insurers"),
      handler: async ({ request, reply, body }) => {
        const insurer = await db.withTransaction(actorOf(request), (trx) =>
          createInsurer(trx, {
            slug: body.slug,
            insurerName: body.name,
            linesOfBusiness: body.lobs,
            ...(body.aliases === undefined ? {} : { aliases: body.aliases }),
            ...(body.is_active === undefined ? {} : { isActive: body.is_active }),
          }),
        );
        void reply.code(201);
        return insurerJson(insurer, true);
      },
    }),

    route({
      method: "PATCH",
      path: "/insurers/:id",
      body: patchBody,
      access: accessFor("PATCH", "/insurers/:id"),
      handler: async ({ request, params, body }) => {
        const insurer = await db.withTransaction(actorOf(request), (trx) =>
          updateInsurer(trx, idParam(params), {
            ...(body.name === undefined ? {} : { insurerName: body.name }),
            ...(body.lobs === undefined ? {} : { linesOfBusiness: body.lobs }),
            ...(body.aliases === undefined ? {} : { aliases: body.aliases }),
            ...(body.is_active === undefined ? {} : { isActive: body.is_active }),
            ...(body.merged_into_insurer_id === undefined ? {} : { mergedIntoInsurerId: body.merged_into_insurer_id }),
          }),
        );
        return insurerJson(insurer, true);
      },
    }),

    // Behaviour 8: the logo goes through AP-10's upload reading (size cap) and content sniffing;
    // the bytes are kept in AP-09 storage under a random key. (confirm: the AP-10 scan job is
    // for owner documents and is not run on logos; the previous logo object is kept)
    route({
      method: "POST",
      path: "/insurers/:id/logo",
      upload: true,
      access: accessFor("POST", "/insurers/:id/logo"),
      handler: async ({ request, params }) => {
        const id = idParam(params);
        const upload = await deps.documents.readUpload(request);
        const mediaType = sniffMediaType(upload.bytes);
        if (mediaType === undefined || !LOGO_MEDIA_TYPES.has(mediaType)) {
          throw problem("validation_failed", { errors: { file: ["Expected a PNG or JPEG image"] } });
        }
        // The insurer must exist before bytes are stored.
        await db.withTransaction(actorOf(request), (trx) => getInsurer(trx, id));
        const key = storage.newKey("logos");
        await storage.store.put(key, Readable.from(Buffer.from(upload.bytes)), {
          mediaType,
          sizeBytes: upload.bytes.byteLength,
          sha256: sha256(upload.bytes),
        });
        const insurer = await db.withTransaction(actorOf(request), (trx) => setInsurerLogo(trx, id, key));
        return insurerJson(insurer, true);
      },
    }),

    route({
      method: "GET",
      path: "/vehicle-classes",
      query: z.object({ ...pageShape }),
      access: accessFor("GET", "/vehicle-classes"),
      handler: async ({ request, reply, query }) => {
        const classes = await db.withTransaction(actorOf(request), (trx) => listVehicleClasses(trx));
        const page = pageOf(query);
        const after = page.after?.["sort"];
        const rows = typeof after === "number" ? classes.filter((c) => c.sort > after) : classes;
        const body = paginate(rows.slice(0, page.limit), page, (row) => ({ sort: row.sort }));
        if (etag(request, reply, etagOf(JSON.stringify(body)))) return undefined;
        return body;
      },
    }),

    route({
      method: "GET",
      path: "/vehicle-classes/:slug/schema",
      query: z.object({ on: isoDate.optional() }),
      access: accessFor("GET", "/vehicle-classes/:slug/schema"),
      handler: async ({ request, reply, params, query }) => {
        const slug = params["slug"];
        if (!isVehicleClass(slug)) throw problem("not_found");
        const { schema, etag: tag } = await classSchemaOn(slug, query.on);
        if (etag(request, reply, tag)) return undefined;
        return schema;
      },
    }),

    route({
      method: "GET",
      path: "/lookups/:set",
      query: lookupQuery,
      access: accessFor("GET", "/lookups/:set"),
      handler: async ({ request, reply, params, query }) => {
        const set = params["set"];
        if (!isLookupSet(set)) throw problem("not_found");
        let card: RateCard | undefined;
        if (needsCard(set) && deps.bundleOn !== undefined) card = (await deps.bundleOn(query.on)).rateCard;
        const body = { data: getLookup(set, card) };
        if (etag(request, reply, etagOf(JSON.stringify(body)))) return undefined;
        return body;
      },
    }),
  ];
}
