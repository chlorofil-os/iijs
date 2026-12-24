// TAR-01 rate-cards: public interface (specs/17 "## TAR-01"). The only writer of tariff.cards and its five content
// tables. Service: createDraft, importContent, validateCard, diffCards, publishCard, listCards, getCard, loadCard,
// findPublishedOn (createRateCardService). Routes: rateCardRoutes. Event: RateCardPublished. The step-up action
// `rate_card_publish` is registered with IAM-09 by AP-00 (wiring/iam.ts).
// Also used by TAR-04, TAR-03 and QUO-03: rateDocument, publishedRate, rateOn, rateCardCode.
export { createRateCardService, publishedRate, rateCardCode, rateDocument, rateOn } from "./service.js";
export type { CardDiff, CardHeader, CardStatus, DiffCell, DraftInput, RateCardService, TabularFile,
  ValidationReport } from "./service.js";
export type { CardContent } from "./repository.js";
export { rateCardRoutes } from "./routes.js";
