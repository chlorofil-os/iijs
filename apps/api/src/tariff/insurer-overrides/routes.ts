// TAR-03 routes (doc 06 §8, role tariff_admin; the access rules are the AP-06 matrix). The sub-paths are this
// unit's reading of doc 06 (confirm). Every route runs in the tariff transaction (module gate, timeline lock,
// database refusals mapped to problems); publication takes the timeline lock exclusively.
import { ROUNDING_POLICIES } from "@calc-v2/calc-core";
import { z } from "zod";
import { isVehicleClass } from "../../catalog/catalog/index.js";
import { accessFor, actorOf, principalOf } from "../../platform/authz/index.js";
import { isoDate, pageOf, pageShape, paginate, problem, route, type Route } from "../../platform/http/index.js";
import { code, idParam, source, transaction, type TariffDeps } from "../card-lifecycle/index.js";
import { rowsFromBody } from "./serialise.js";
import { createOverrideDraft, getOverride, listOverrides, publishOverride, putOverrideRows, validateOverride } from "./service.js";

const PATH = "/tariff/insurer-overrides";
const DETAIL = `${PATH}/:id`;

const create = z.object({ override_code: code, source_reference: source, insurer_id: z.uuid(),
  guideline_id: z.uuid(), rounding_policy: z.enum(ROUNDING_POLICIES).optional() });
const key = z.string().trim().min(1).max(100);
const rows = z.object({
  od: z.array(z.strictObject({
    vehicle_class_code: key.refine(isVehicleClass), registration_zone: z.enum(["-", "A", "B", "C"]).default("-"),
    powertrain: z.enum(["-", "electric", "non_electric", "bio_fuel"]).default("-"),
    tariff_subclass: key.default("-"), vehicle_age_slab: key.default("-"), band_code: key.default("-"),
    override_mode: z.enum(["rate_percent", "discount_percent"]), override_value: z.string().regex(/^\d{1,3}(?:\.\d{1,3})?$/),
  })),
  parameters: z.array(z.strictObject({
    vehicle_class_code: key.refine(v => v === "*" || isVehicleClass(v)), parameter_key: key,
    parameter_value: z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/), value_unit: z.enum(["rupees", "percent", "count", "kg"]),
  })),
});
const list = z.object({ ...pageShape, "filter[status]": z.enum(["draft", "validated", "published"]).optional() });
const period = z.object({ valid_from: isoDate, valid_to: isoDate.optional() });

export function overrideRoutes({ db, events }: TariffDeps): Route[] {
  return [
    route({ method: "GET", path: PATH, access: accessFor("GET", PATH), query: list,
      handler: ({ request, query }) => transaction(db, actorOf(request), async tx => {
        const page = pageOf(query);
        const after = page.after?.["id"];
        if (page.after && !z.uuid().safeParse(after).success) throw problem("bad_request");
        const status = query["filter[status]"];
        const found = await listOverrides(tx, { ...(status ? { status } : {}), ...(after ? { afterId: String(after) } : {}), limit: page.limit });
        return paginate(found, page, r => ({ id: r.id }));
      }) }),
    route({ method: "POST", path: PATH, access: accessFor("POST", PATH), body: create,
      handler: ({ request, body, reply }) => transaction(db, actorOf(request), async tx => {
        const header = await createOverrideDraft(tx, {
          insurerId: body.insurer_id, overrideCode: body.override_code, guidelineId: body.guideline_id,
          ...(body.source_reference ? { sourceReference: body.source_reference } : {}),
          ...(body.rounding_policy ? { roundingPolicy: body.rounding_policy } : {}),
        }, principalOf(request));
        void reply.code(201);
        return header;
      }) }),
    route({ method: "GET", path: DETAIL, access: accessFor("GET", DETAIL),
      handler: ({ request, params }) => transaction(db, actorOf(request), tx => getOverride(tx, idParam(params))) }),
    route({ method: "PUT", path: `${DETAIL}/rows`, access: accessFor("PUT", `${DETAIL}/rows`), body: rows,
      handler: ({ request, params, body, reply }) => transaction(db, actorOf(request), async tx => {
        await putOverrideRows(tx, idParam(params), rowsFromBody(body));
        void reply.code(204);
      }) }),
    route({ method: "POST", path: `${DETAIL}/validate`, access: accessFor("POST", `${DETAIL}/validate`), body: z.object({}),
      handler: ({ request, params }) => transaction(db, actorOf(request), tx => validateOverride(tx, idParam(params), principalOf(request))) }),
    route({ method: "POST", path: `${DETAIL}/publish`, access: accessFor("POST", `${DETAIL}/publish`),
      stepUp: "rate_card_publish", body: period,
      handler: ({ request, params, body }) => transaction(db, actorOf(request), tx =>
        publishOverride(tx, idParam(params), body.valid_from, body.valid_to ?? null, principalOf(request), events), true) }),
  ];
}
