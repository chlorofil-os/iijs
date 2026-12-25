/**
 * AP-00 wiring: POL-04 policy-extraction (AI-1). The AP-19 client of this unit gets the document gate
 * (`prepareDocument`): the pdfprep sidecar of PDFPREP_ADDRESS reads the text, POL-04 masks it. Without the
 * sidecar, or without an AP-19 driver, the route answers `403 feature_disabled`; the flags
 * `features.flags.ai_features` and `ai.policy_extraction` stay off by default (OQ-47, OQ-94).
 *
 * Built in both roles, before `jobs.start()`: the web role enqueues, the worker runs the job and is the only
 * process that calls the sidecar and the model. This client counts its own caps, apart from the assistant's
 * (WS-06). (confirm: one shared AP-19 instance once both are offered)
 */
import type { Partners } from "../partners/partners/index.js";
import { ProblemError } from "../platform/http/index.js";
import type { Config } from "../platform/config/index.js";
import { createPdfprepClient } from "../platform/documents/index.js";
import { createLlm } from "../platform/llm/index.js";
import type { Llm, LlmOptions } from "../platform/llm/index.js";
import { logger } from "../platform/observability/index.js";
import { aiPolicyExtraction, featureFlags } from "../platform/settings/index.js";
import { createDocumentPreparer, createPolicyExtraction } from "../policies/policy-extraction/index.js";
import type { PolicyExtraction } from "../policies/policy-extraction/index.js";
import type { PlatformUnits } from "./platform.js";

export interface ExtractionOptions {
  /** Tests: the AP-19 client options (a fake transport). */
  llm?: Omit<LlmOptions, "prepareDocument">;
  /** Tests: the sidecar's fetch. */
  fetch?: typeof fetch;
}

export function buildExtraction(config: Config, { db, jobs, storage, documents, settings }: PlatformUnits, partners: Partners, options: ExtractionOptions = {}): PolicyExtraction & { llm: Llm } {
  const flagsOn = async (): Promise<boolean> => (await settings.getSetting(featureFlags)).ai_features && (await settings.getSetting(aiPolicyExtraction));
  const reader = config.pdfprep === undefined ? undefined : createPdfprepClient(config.pdfprep, options.fetch === undefined ? {} : { fetch: options.fetch });
  const llm = createLlm(config, {
    ...options.llm,
    ...(reader === undefined ? {} : { prepareDocument: createDocumentPreparer({ reader, approved: flagsOn, log: logger.child({ unit: "policy-extraction" }) }) }),
  });
  const extraction = createPolicyExtraction({
    db, jobs, storage, documents, llm, readerConfigured: reader !== undefined, flagsOn,
    selfBookingEnabled: () => partners.selfBookingEnabled(),
    partnerCanBook: async (trx, principal, selfBooking) => {
      if (principal.partnerId === undefined) return false;
      try {
        await partners.assertCanBook(trx, principal.partnerId, principal, selfBooking);
        return true;
      } catch (error) {
        if (error instanceof ProblemError) return false;
        throw error;
      }
    },
  });
  return { ...extraction, llm };
}
