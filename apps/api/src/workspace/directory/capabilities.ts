// WS-07 directory: what `GET /capabilities` declares (contract schema Capabilities). Only what
// this server implements: AP-00 passes the levels whose routes it mounted and the auth schemes
// its session layer accepts (a level is advertised only when its routes are wired).
import { DOCUMENT_LIMITS } from "../store/index.js";

/**
 * Minimum interval the client may poll the L0 document at (contract Limits.pollMinSeconds); the
 * client's own default is 30 s, this only stops a faster configuration.
 * (confirm: no spec names a value.)
 */
const POLL_MIN_SECONDS = 5;

export type Level = "L0" | "L1" | "L2" | "L3" | "L4" | "L5";

/** Contract AuthScheme. */
export interface AuthScheme {
  type: "none" | "bearer" | "cookie";
  loginUrl?: string;
  cookieName?: string;
  csrf?: { cookie?: string; header: string };
}

export interface CapabilityOptions {
  levels: readonly Level[];
  auth: readonly AuthScheme[];
  /** Contract features (`streamTicket` with L3). */
  features?: Readonly<Record<string, boolean>>;
  /** With L3: the longest a stream stays open before the server ends it (the client reconnects). */
  streamMaxSeconds?: number;
  /** Further contract Limits of an offered feature (WS-06: `assistantMaxRequestBytes`, `assistantMaxTools`). */
  limits?: Readonly<Record<string, number>>;
  /** With feature `notifications`: contract NotificationsInfo (WS-05 connectors, `webPush`). */
  notifications?: Readonly<Record<string, unknown>>;
}

/** The levels and auth of the first slice (the handlers' own tests): L0–L2, auth none. */
export const DEFAULT_CAPABILITIES: CapabilityOptions = { levels: ["L0", "L1", "L2"], auth: [{ type: "none" }] };

/**
 * The capabilities document.
 * - auth: `cookie` with the CSRF cookie and header of IAM-04 / AP-05 (WS-07 behaviour 4); the
 *   development stand-in adds `none` outside production (AP-00).
 * - conflictPolicy `client`: a stale document write is a 412 and a stale push mutation a
 *   conflict, both resolved by the client.
 * - features: only those served (no PUT …/schemas, export, import, activity or history yet);
 *   `notifications` with the WS-05 member AP-00 passes.
 */
export function capabilities(options: CapabilityOptions = DEFAULT_CAPABILITIES): Record<string, unknown> {
  return {
    levels: [...options.levels],
    auth: options.auth.map((scheme) => ({ ...scheme })),
    conflictPolicy: "client",
    limits: {
      maxDocumentBytes: DOCUMENT_LIMITS.maxDocumentBytes,
      maxCardDataBytes: DOCUMENT_LIMITS.maxCardDataBytes,
      maxDepth: DOCUMENT_LIMITS.maxDepth,
      maxPushMutations: DOCUMENT_LIMITS.maxPushMutations,
      maxPullLimit: DOCUMENT_LIMITS.maxPullLimit,
      tombstoneRetentionSeconds: DOCUMENT_LIMITS.tombstoneRetentionSeconds,
      mutationIdRetentionSeconds: DOCUMENT_LIMITS.mutationIdRetentionSeconds,
      pollMinSeconds: POLL_MIN_SECONDS,
      ...(options.streamMaxSeconds === undefined ? {} : { streamMaxSeconds: options.streamMaxSeconds }),
      ...(options.limits ?? {}),
    },
    features: { ...(options.features ?? {}) },
    ...(options.notifications === undefined ? {} : { notifications: structuredClone(options.notifications) }),
  };
}
