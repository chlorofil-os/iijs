// WS-01 store: the types of the workspace store and its repository port (specs/19 "## WS-01").
// The store serves contract levels L0 (one document per workspace) and L1 (the card tree). The
// card rows are the truth: the L0 document is built from them on read and written into them on
// PUT (contract putDocument: "At L1+ the server derives card records from `tree`, tombstones cards
// missing from the new tree"). Only `ui` is kept beside the cards.
import type { Actor, Db } from "../../platform/db/index.js";

/**
 * Limits the store enforces and `/capabilities` declares (WS-01 behaviour 6). Values follow the
 * framework's reference server (contract/fake/server.mjs) unless noted.
 * - maxDocumentBytes: 4 MiB, the persisted size doc 13 §3 names for the client-side warning.
 *   (confirm: doc 13 names a 4 MB client warning, not a server limit; the same figure is used.)
 * - maxCardDataBytes 1 MiB, maxDepth 64, maxPushMutations 500, maxPullLimit 1000.
 * - tombstoneRetentionSeconds 30 days, mutationIdRetentionSeconds 1 day. (confirm: no purge job
 *   exists yet, so both are kept longer than declared; the purge comes with AP-20's Purger.)
 */
export const DOCUMENT_LIMITS = {
  maxDocumentBytes: 4_194_304,
  maxCardDataBytes: 1_048_576,
  maxDepth: 64,
  maxPushMutations: 500,
  maxPullLimit: 1000,
  tombstoneRetentionSeconds: 2_592_000,
  mutationIdRetentionSeconds: 86_400,
} as const;

/** One row of `workspace.workspaces` as the contract's `Workspace` needs it. */
export interface WorkspaceRecord {
  /** Client-minted UUID, lower case. */
  id: string;
  title: string;
  /** Revision of the document, decimal string; "0" while the workspace has no root card. */
  rev: string;
  /** ISO 8601 UTC instants. */
  createdAt: string;
  updatedAt: string;
}

/** Contract CardCapabilities: missing keys default to true. */
export type CardCapabilities = Record<string, boolean>;
/** Contract TileSpan. */
export interface TileSpan {
  cols: number;
  rows: number;
}
/** Contract Binned. */
export interface Binned {
  bin: "trash" | "archive";
  from: string;
  index: number;
  at: string;
}

/** The writable content of a live card (contract CardFields without id and deleted). */
export interface CardContent {
  /** null only for the root. */
  parentId: string | null;
  /** Fractional index, compared bytewise (column COLLATE "C"). */
  orderKey: string;
  type: string;
  title: string;
  autoTitle: boolean;
  /** Opaque JSON, stored as received; the server never interprets it. */
  data: unknown;
  capabilities: CardCapabilities;
  tile?: TileSpan | undefined;
  binned?: Binned | undefined;
}

/** A live card row (specs/19 WS-01 CardRow). */
export interface CardRow extends CardContent {
  /** `root` or a lower-case UUID. */
  id: string;
  /** Position of the card's last write in the workspace change feed; the contract rev. */
  rev: string;
  createdAt: string;
  updatedAt: string;
}

/** What a permanent delete leaves (WS-01 behaviour 4) so that sync can tell other devices. */
export interface TombstoneRow {
  id: string;
  rev: string;
  deletedAt: string;
}

/** One entry of the change feed: the latest state of a card, live or tombstoned. */
export type ChangeRow = { kind: "card"; card: CardRow } | { kind: "tombstone"; tombstone: TombstoneRow };

/** A page of the change feed after a sequence. */
export interface ChangePage {
  /** Oldest first, at most `limit` + 1 entries (the extra one tells `hasMore`). */
  changes: ChangeRow[];
  /** The workspace's current change sequence (the checkpoint of an exhausted feed). */
  sequence: string;
}

/** A processed push mutation, kept for replay (WS-02). */
export interface StoredOutcome {
  outcome: "applied" | "conflicts" | "rejected";
  /** The entry of the PushResponse array, returned again on replay. */
  entry: Record<string, unknown>;
}

/**
 * Which current revision a write accepts.
 *   absent   only while no document exists (If-None-Match: *)
 *   any      any existing document (If-Match: *)
 *   oneOf    an existing document whose rev is one of these (If-Match: "<rev>", …)
 */
export type RevCondition = { kind: "absent" } | { kind: "any" } | { kind: "oneOf"; revs: string[] };

/**
 * What the writes that follow in a transaction were (WS-05 activity, OQ-87): the client tool call
 * that made them (contract WriteMeta) or a whole-document replace.
 */
export interface WriteNote {
  meta?: { tool: string; auditId?: string; caller: string };
  operation?: "replace";
}

export type WriteOutcome<T> =
  | { outcome: "done"; value: T }
  | { outcome: "missing" }
  /** The condition did not hold; currentRev is null when no document exists. */
  | { outcome: "stale"; currentRev: string | null };

/**
 * One workspace inside one transaction. The workspace row is locked for the whole transaction
 * when it was opened for writing, so writes on one workspace are serialised and the change
 * sequence they draw commits in order (WS-02 behaviour 2: pulls never see gaps that later fill).
 */
export interface WorkspaceTx {
  readonly workspaceId: string;
  /** True when this transaction inserted the workspace row (`transact` with `create`). */
  readonly created: boolean;
  /** Document revision as the transaction opened ("0" without a root card). */
  readonly documentRev: string;
  /** The workspace change sequence as the transaction opened. */
  readonly sequence: string;
  /** The AP-02 transaction underneath (a post-write hook writes in it); absent in memory. */
  readonly db?: Db;
  /**
   * Describes the card writes that follow (WS-05 activity): a no-op unless AP-00 wrapped the
   * repository with a write recorder, so callers write `tx.annotate?.(note)`.
   */
  annotate?(note: WriteNote): void;
  getCard(id: string): Promise<CardRow | null>;
  getTombstone(id: string): Promise<TombstoneRow | null>;
  /** Live children ordered by (orderKey, id) bytewise (WS-01 behaviour 1). */
  listChildren(parentId: string): Promise<CardRow[]>;
  /** Every live card of the workspace. */
  listCards(): Promise<CardRow[]>;
  /** The live subtree of `id`, `id` first, depth first in sibling order. */
  subtreeIds(id: string): Promise<string[]>;
  /**
   * Creates or replaces a live card with a new rev (the next change sequence, so the rev
   * strictly increases, behaviour 2) and drops its tombstone if it had one.
   */
  writeCard(id: string, content: CardContent): Promise<CardRow>;
  /** Removes the live card and writes its tombstone with the next change sequence. */
  tombstoneCard(id: string): Promise<TombstoneRow>;
  getUi(): Promise<Record<string, unknown> | null>;
  /**
   * Advances the document revision by one (any write to the workspace) and returns it. `ui`
   * replaces the stored UI state when given (null clears it); `title`, when given and not blank,
   * becomes the workspace title (the root card's title, contract Workspace.title).
   */
  touch(change?: { ui?: Record<string, unknown> | null; title?: string }): Promise<string>;
  /** A push mutation already processed in this workspace, else null. */
  findMutation(mutationId: string): Promise<StoredOutcome | null>;
  saveMutation(mutationId: string, outcome: StoredOutcome): Promise<void>;
}

/** The workspace kinds of WS-07 (doc 13 §3 "Workspaces per role"). */
export type WorkspaceKind = "book" | "desk" | "board" | "tariff-board";

/**
 * Who a new workspace belongs to (WS-07, columns of migration 0025): the owner of a personal
 * workspace, the role names that share a staff workspace, and the provisioning key of a
 * workspace the server provisions (null for one a client created).
 */
export interface WorkspaceOwnership {
  kind: WorkspaceKind;
  ownerUserId: string | null;
  sharedRoleNames: readonly string[];
  provisionKey: string | null;
}

/** The store's port to PostgreSQL. */
export interface WorkspaceRepository {
  /**
   * The same repository with every statement run as `actor` (AP-02; the caller's actor from
   * the session, WS-07). The in-memory repository returns itself.
   */
  as(actor: Actor): WorkspaceRepository;
  /** Every workspace, oldest first (by createdAt, then id). */
  listWorkspaces(): Promise<WorkspaceRecord[]>;
  getWorkspace(id: string): Promise<WorkspaceRecord | null>;
  /**
   * Runs `fn` in one transaction on workspace `id`, null when the workspace does not exist.
   * `create` inserts the row first when it is missing (with that title); `write` locks the row.
   * A deleted workspace id is never created again: `create` on it inserts nothing and the result
   * is null (WS-07; `wasDeleted` tells why).
   */
  transact<T>(
    id: string,
    options: { write: boolean; create?: { title: string; ownership?: WorkspaceOwnership | undefined } | undefined },
    fn: (tx: WorkspaceTx) => Promise<T>,
  ): Promise<T | null>;
  /**
   * Deletes the workspace, its cards, tombstones and mutations when `condition` holds, and
   * remembers its id for good (workspace.deleted_workspaces, migration 0029).
   */
  deleteWorkspace(id: string, condition?: RevCondition): Promise<WriteOutcome<null>>;
  /** Whether workspace `id` was deleted (it can never be created or written again). */
  wasDeleted(id: string): Promise<boolean>;
  /**
   * The change feed after `after` up to the current sequence, oldest first, at most `limit` + 1
   * entries; `live` leaves the tombstones out (a pull without checkpoint). Null when the workspace
   * does not exist.
   */
  changesAfter(id: string, after: string, limit: number, live: boolean): Promise<ChangePage | null>;
}
