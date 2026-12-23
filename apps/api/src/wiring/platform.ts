// AP-00 wiring: the platform units (specs/16 "## AP-00", behaviour 2). Constructed tier by tier
// (doc 14 §8); each factory receives only the units it lists as dependencies in doc 14 §3.
// Construction does no I/O: queues are defined here, in both roles (a web node enqueues into the
// queues a worker drains), and `jobs.start()` / `jobs.startWorkers()` run in `Server.start()`.
import { audit } from "../platform/audit/index.js";
import type { Config } from "../platform/config/index.js";
import { createCrypto } from "../platform/crypto/index.js";
import type { Crypto, KmsClient } from "../platform/crypto/index.js";
import type { Database } from "../platform/db/index.js";
import { createClamdScanner, createDocuments, devPassScanner } from "../platform/documents/index.js";
import type { Documents } from "../platform/documents/index.js";
import { createEvents } from "../platform/events/index.js";
import type { Events } from "../platform/events/index.js";
import { createHousekeeping } from "../platform/housekeeping/index.js";
import type { Housekeeping, SweepRecorder } from "../platform/housekeeping/index.js";
import { createJobs } from "../platform/jobs/index.js";
import type { Jobs } from "../platform/jobs/index.js";
import { createNotify } from "../platform/notify/index.js";
import type { Notify } from "../platform/notify/index.js";
import { logger } from "../platform/observability/index.js";
import { createPdf } from "../platform/pdf/index.js";
import type { Pdf } from "../platform/pdf/index.js";
import { createSettings } from "../platform/settings/index.js";
import type { Settings } from "../platform/settings/index.js";
import { createStorage } from "../platform/storage/index.js";
import type { Storage } from "../platform/storage/index.js";

export type ProcessRole = "web" | "worker";

export interface PlatformUnits {
  db: Database;
  crypto: Crypto;
  storage: Storage;
  jobs: Jobs;
  events: Events;
  housekeeping: Housekeeping;
  settings: Settings;
  documents: Documents;
  notify: Notify;
  pdf: Pdf;
}

/** AP-20's run summary, written through AP-07 as the system actor: counts, no values. */
function sweepRecorder(db: Database): SweepRecorder {
  return {
    async recordSweep(summary) {
      await db.withTransaction({ kind: "system" }, (trx) =>
        audit(trx, {
          action: "housekeeping.sweep",
          entityType: "housekeeping",
          entityId: summary.purger,
          metadata: {
            outcome: summary.outcome,
            purged: summary.purged,
            started_at: summary.startedAt.toISOString(),
            finished_at: summary.finishedAt.toISOString(),
            job_id: summary.jobId,
          },
        }),
      );
    },
  };
}

/** What an installation supplies to the platform beyond its configuration. */
export interface PlatformOptions {
  /**
   * The KMS behind KEY_DRIVER `kms` (profile M) and `kms-public-key` (profile L), doc 20 §2, §4.
   * Without it those drivers refuse to start (AP-06). (confirm: the specs name no KMS product, so
   * no client ships yet and `main.ts` passes none; profiles M and L need one wired here.)
   */
  kms?: KmsClient;
}

export function buildPlatform(config: Config, db: Database, role: ProcessRole, options: PlatformOptions = {}): PlatformUnits {
  // Tier 1: AP-06 crypto, AP-09 storage, AP-11 settings.
  const crypto = createCrypto(config, options.kms);
  const storage = createStorage(config, crypto);
  const settings = createSettings(db);

  // Tier 2: AP-08 jobs, then AP-16 events and AP-20 housekeeping on top of it.
  const jobs = createJobs(config, db, role);
  const events = createEvents(jobs);
  const housekeeping = createHousekeeping(jobs, sweepRecorder(db));

  // Tier 3: AP-10 documents, AP-13 notify; tier 4: AP-14 pdf.
  const documents = createDocuments({ db, jobs, storage, events });
  housekeeping.registerPurger(documents.purger);
  jobs.schedule("documents.rescan", "25 * * * *", documents.rescanQueue, {});
  if (config.clamd !== undefined) {
    documents.registerScanner(createClamdScanner(config.clamd));
  } else if (config.env === "development") {
    // Without a clamd, development marks files clean;
    // staging and production keep documents pending until a scanner is registered here.
    documents.registerScanner(devPassScanner);
    logger.warn("documents: development pass-through scanner registered; files are not scanned");
  }
  const notify = createNotify({ config, settings, jobs, events });
  const pdf = createPdf({ config, jobs, documents });

  return { db, crypto, storage, jobs, events, housekeeping, settings, documents, notify, pdf };
}
