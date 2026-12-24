// TAR-01 rate-cards, the routes (specs/17 "## TAR-01"; doc 06 §3, §8): the shared lifecycle routes (list, create,
// read, validate, publish with the `rate_card_publish` step-up), plus `published?on=`, import and diff. Each runs in
// one transaction through the service; database refusals become problems in `transaction`.
import { z } from "zod";
import { accessFor, actorOf, principalOf } from "../../platform/authz/index.js";
import type { Documents } from "../../platform/documents/index.js";
import { isoDate, route } from "../../platform/http/index.js";
import { idParam, lifecycleRoutes, todayIst, transaction, type TariffDeps } from "../card-lifecycle/index.js";
import { createRateCardService, publishedRate, rateCardLifecycle } from "./service.js";

export function rateCardRoutes(deps: TariffDeps & { documents: Pick<Documents, "readUpload"> }) {
  const { db, documents } = deps;
  const service = createRateCardService(deps);
  const active = "/rate-cards/published";
  const upload = "/rate-cards/:id/import";
  const changes = "/rate-cards/:id/diff";
  return [
    ...lifecycleRoutes(deps, rateCardLifecycle),
    route({ method: "GET", path: active, access: accessFor("GET", active), query: z.object({ on: isoDate.optional() }),
      handler: ({ request, query }) => transaction(db, actorOf(request), tx => publishedRate(tx, query.on ?? todayIst())) }),
    route({ method: "POST", path: upload, upload: true, access: accessFor("POST", upload),
      handler: async ({ request, params }) => {
        const id = idParam(params);
        const file = await documents.readUpload(request);
        return transaction(db, actorOf(request), tx => service.importContent(tx, id, file, principalOf(request)));
      } }),
    route({ method: "GET", path: changes, access: accessFor("GET", changes), query: z.object({ against: z.uuid() }),
      handler: ({ request, params, query }) => transaction(db, actorOf(request), tx =>
        service.diffCards(tx, idParam(params), query.against)) }),
  ];
}
