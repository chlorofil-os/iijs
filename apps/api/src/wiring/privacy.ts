// AP-00 wiring: the IAM-10 ports (doc 14 §6). Every module that holds PII of a user registers its `Anonymiser`
// (PRT-01, PRT-02, POL-01, QUO-02, WS-05, WS-07) and every module that holds data of a user its `DataExporter` (PRT-01,
// POL-01, QUO-02, COM-06, WS-05, WS-07) on the privacy unit AP-00 built in `buildIam`. Called in both process roles,
// before `start()`. WS-05 removes what is the user's own before WS-07 archives the user's workspaces.
import type { DataExporter, Privacy } from "../iam/privacy/index.js";
import { kycAnonymiser } from "../partners/kyc/index.js";
import { partnerAnonymiser, partnerExporter } from "../partners/partners/index.js";
import type { Partners } from "../partners/partners/index.js";
import type { Database } from "../platform/db/index.js";
import { policyholderAnonymiser, policyholderExporter } from "../policies/policyholders/index.js";
import { quoteAnonymiser, quoteExporter } from "../quotes/quotes/index.js";
import { workspaceAnonymiser, workspaceExporter } from "../workspace/directory/index.js";
import { createEngagementRepository, engagementAnonymiser, engagementExporter } from "../workspace/engagement/index.js";

export interface PrivacyPorts {
  db: Database;
  partners: Pick<Partners, "findByUser">;
  /** COM-06, built by `buildCommission`. */
  statementExporter: DataExporter;
}

export function registerPrivacyPorts(privacy: Pick<Privacy, "registerAnonymiser" | "registerDataExporter">, { db, partners, statementExporter }: PrivacyPorts): void {
  // WS-05: the anonymiser runs in the caller's transaction (the repository's own actor is not used), the exporter as `system`.
  const engagement = createEngagementRepository(db);
  privacy.registerAnonymiser(partnerAnonymiser(partners));
  privacy.registerAnonymiser(kycAnonymiser(partners));
  privacy.registerAnonymiser(policyholderAnonymiser(partners));
  privacy.registerAnonymiser(quoteAnonymiser());
  privacy.registerAnonymiser(engagementAnonymiser(engagement));
  privacy.registerAnonymiser(workspaceAnonymiser());
  privacy.registerDataExporter(partnerExporter(db, partners));
  privacy.registerDataExporter(policyholderExporter(db, partners));
  privacy.registerDataExporter(quoteExporter(db));
  privacy.registerDataExporter(statementExporter);
  privacy.registerDataExporter(workspaceExporter(db));
  privacy.registerDataExporter(engagementExporter(engagement));
}
