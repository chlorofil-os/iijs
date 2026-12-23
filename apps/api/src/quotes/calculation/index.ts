import { ROUNDING_POLICIES, calculate, CalcError, parseGuideline, parseInsurerOverride, parseRateCard, serialise,
  UnsupportedCombinationError, ValidationError } from "@calc-v2/calc-core";
import type { QuoteInputs } from "@calc-v2/calc-core";
import { z } from "zod";
import { findInsurer, isVehicleClass } from "../../catalog/catalog/index.js";
import { accessFor, actorOf, principalOf, type Principal, type RoleName } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { isoDate, problem, ProblemError, route, toProblem } from "../../platform/http/index.js";
import { publishedBundle, today } from "../../tariff/bundle/index.js";

const fields = z.record(z.string(), z.unknown());
const insurer = z.string().uuid().optional();
export const calculation = z.object({
  vehicle_class: z.string(), policy_variant: z.enum(["comprehensive", "liability_only", "own_damage_only"]),
  inputs: fields, insurer_id: insurer, as_of: isoDate.optional(),
  rounding: z.enum(ROUNDING_POLICIES).optional(),
});
const comparison = calculation.omit({ insurer_id: true }).extend({
  columns: z.array(z.object({ insurer_id: insurer, rounding: calculation.shape.rounding, overrides: fields.optional() })).min(2).max(4),
});

/**
 * The roles that may set an explicit `rounding` (user decision, 2026-12-22): everyone else gets
 * the published policy (insurer → rate card → LINE_HALF_UP) and sees it read-only.
 * (confirm: tariff_admin and super_admin only; operations and finance are not included.)
 */
const ROUNDING_ROLES: readonly RoleName[] = ["tariff_admin", "super_admin"];

export function maySetRounding(principal: Pick<Principal, "roles">): boolean {
  return principal.roles.some((role) => ROUNDING_ROLES.includes(role));
}

const ROUNDING_REFUSED = "Only a tariff admin can set the rounding; leave it out to use the published policy.";

/**
 * Refuses an explicit rounding (top level or per comparison column) from a caller who may not set
 * it: 403 `forbidden` with the offending paths under `errors`.
 */
export function assertRoundingAllowed(principal: Pick<Principal, "roles">,
  body: { rounding?: unknown; columns?: readonly { rounding?: unknown }[] }): void {
  if (maySetRounding(principal)) return;
  const errors: Record<string, string[]> = Object.create(null);
  if (body.rounding !== undefined) errors["rounding"] = [ROUNDING_REFUSED];
  body.columns?.forEach((column, index) => {
    if (column.rounding !== undefined) errors[`columns.${String(index)}.rounding`] = [ROUNDING_REFUSED];
  });
  if (Object.keys(errors).length > 0) throw problem("forbidden", { detail: ROUNDING_REFUSED, errors });
}

export async function pricing(tx: Db, asOf = today()) {
  const { body, rateCardId, guidelineId, overrideIds } = await publishedBundle(tx, asOf);
  const rateCard = parseRateCard(body.rate_card);
  const guideline = parseGuideline(body.guideline);
  return async (input: z.infer<typeof calculation>) => {
    const { vehicle_class, policy_variant, inputs, insurer_id, rounding } = input;
    if (!isVehicleClass(vehicle_class)) throw problem("validation_failed", { errors: { vehicle_class: ["Unknown class"] } });
    if (insurer_id) {
      const record = await findInsurer(tx, insurer_id);
      if (!record?.isActive || !record.linesOfBusiness.includes("motor")) {
        throw problem("validation_failed", { errors: { insurer_id: ["Expected an active motor insurer"] } });
      }
    }
    const doc = insurer_id && body.insurer_overrides[insurer_id];
    const insurerRounding = insurer_id ? body.insurer_rounding[insurer_id] : undefined;
    const bundle = { rateCard, guideline, rateCardRounding: body.rate_card_rounding,
      ncbTransferEnabled: body.ncb_transfer_enabled,
      ...(doc ? { insurerOverride: parseInsurerOverride(doc) } : {}),
      ...(insurerRounding ? { insurerRounding } : {}) };
    try {
      // CC-06 validates every input key, type and range before the pipeline runs.
      const result = calculate({ vehicle_class, policy_variant, inputs: inputs as unknown as QuoteInputs,
        ...(insurer_id ? { insurer_id } : {}) }, bundle, { asOf, ...(rounding ? { rounding } : {}) });
      return { rateCardId, guidelineId, overrideId: insurer_id ? overrideIds.get(insurer_id) : undefined,
        result: serialise(result) };
    } catch (error) {
      if (!(error instanceof CalcError)) throw error;
      const errors: Record<string, string[]> = Object.create(null);
      if (error instanceof ValidationError || error instanceof UnsupportedCombinationError) {
        for (const issue of error.errors) (errors[issue.field || "request"] ??= []).push(issue.message);
      }
      throw problem(error.code, { status: 422, errors });
    }
  };
}

export function calculationRoutes(db: Database) {
  return [
    route({ method: "POST", path: "/quotes/calculate", access: accessFor("POST", "/quotes/calculate"), body: calculation,
      handler: ({ request, body }) => db.withTransaction(actorOf(request), async tx => {
        assertRoundingAllowed(principalOf(request), body);
        const price = await pricing(tx, body.as_of);
        return (await price(body)).result;
      }) }),
    route({ method: "POST", path: "/comparisons/calculate", access: accessFor("POST", "/comparisons/calculate"), body: comparison,
      handler: ({ request, body, requestId }) => db.withTransaction(actorOf(request), async tx => {
        assertRoundingAllowed(principalOf(request), body);
        const price = await pricing(tx, body.as_of);
        const columns = [];
        for (const column of body.columns) {
          try {
            columns.push((await price({ ...body, rounding: column.rounding ?? body.rounding,
              insurer_id: column.insurer_id, inputs: { ...body.inputs, ...column.overrides } })).result);
          } catch (error) {
            if (!(error instanceof ProblemError) || error.status !== 422) throw error;
            columns.push(toProblem(error, requestId));
          }
        }
        return { columns };
      }) }),
  ];
}
