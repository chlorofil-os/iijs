// AP-10 documents, the malware scan (specs/16 "## AP-10", behaviour 3). `virus_scan_status`
// starts `pending`; the AV scan job sets it and publishes `DocumentScanned`. A failed scan
// blocks verification and alerts operations.
//
// The scanner product is not named by the specs (confirm): it is a port. AP-00 registers one;
// in development a pass-through scanner may be registered (`devPassScanner`). With no scanner
// the job fails, is retried and ends in the dead-letter queue (alert), and the document stays
// `pending`: never marked clean without a scan. Operations redrive the dead letters once a
// scanner is configured.
import type { Readable } from "node:stream";

export type ScanOutcome = "clean" | "infected" | "error";

export interface Scanner {
  /** A name for logs. */
  readonly name: string;
  scan(body: Readable, meta: { mediaType: string; sizeBytes: number }): Promise<ScanOutcome>;
}

/**
 * Development only: reads the stream and calls every file clean. AP-00 refuses to register it
 * outside `NODE_ENV=development`. (confirm)
 */
export const devPassScanner: Scanner = {
  name: "dev-pass",
  async scan(body) {
    // Drain the stream so the store's file handle is released.
    for await (const _chunk of body) {
      // nothing to inspect
    }
    return "clean";
  },
};

export class NoScannerError extends Error {
  constructor() {
    super("no malware scanner is registered; the document stays pending");
    this.name = "NoScannerError";
  }
}
