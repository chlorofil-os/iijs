// WS-07 directory: provisioning per role (specs/19 WS-07 behaviours 1–3, doc 13 §3 "Workspaces
// per role"). `WorkspaceProvisioner` is the port that says which workspaces a user gets (declared
// here, implemented by PRT-01 / IAM-01 in the end; `roleProvisioner` is the role mapping of
// behaviour 1 until then). `ensureWorkspaces` creates the missing ones, idempotently: the id of a
// provisioned workspace is derived from its provisioning key, so a second run (or a concurrent
// one) meets the existing row and creates nothing.
import { createHash } from "node:crypto";
import { ROOT_CAPABILITIES, ROOT_ID, ROOT_ORDER_KEY } from "../store/index.js";
import type { WorkspaceKind, WorkspaceOwnership, WorkspaceRepository, WorkspaceTx } from "../store/index.js";
import { MOUNTED_ROOT_TYPE } from "./repository.js";

export interface ProvisionSpec {
  kind: WorkspaceKind;
  /** Card type of the root card. */
  rootType: string;
}

/** specs/19 WS-07: which workspaces a user gets. */
export interface WorkspaceProvisioner {
  workspacesFor(user: { userId: string; roles: readonly string[] }): Promise<ProvisionSpec[]>;
}

/**
 * The role names that share a staff workspace. The super admin is added to both so that an
 * administrator reaches them. (confirm: one shared board for operations and finance, one shared
 * tariff board, not one per user — specs/19 WS-07 behaviour 3 leaves it open)
 */
export const SHARED_ROLE_NAMES: Readonly<Record<"board" | "tariff-board", readonly string[]>> = {
  board: ["operations", "finance", "super_admin"],
  "tariff-board": ["tariff_admin", "super_admin"],
};

/** Titles of provisioned workspaces. (confirm: wording; the client may rename the root) */
const TITLES: Readonly<Record<WorkspaceKind, string>> = {
  book: "My book",
  desk: "Partner desk",
  board: "Operations board",
  "tariff-board": "Tariff board",
};

/**
 * Behaviour 1: every user has one workspace, a book. The operations board, the partner desk and the tariff board are cards in
 * it, which the client adds for the user's roles, because ChloroFilOS mounts one root type (doc 11 OQ-63).
 */
export const roleProvisioner: WorkspaceProvisioner = {
  async workspacesFor({ roles }) {
    return roles.length === 0 ? [] : [{ kind: "book", rootType: "book" }];
  },
};

/** The provisioning key (column provision_key): per user for book and desk, one for each staff kind. */
export function provisionKey(kind: WorkspaceKind, userId: string): string {
  return kind === "book" || kind === "desk" ? `${kind}:${userId.toLowerCase()}` : kind;
}

/**
 * The workspace id of a provisioning key: a name-based UUID (RFC 9562 version 8 layout over
 * SHA-256), so every node and every run derives the same id.
 */
export function provisionedWorkspaceId(key: string): string {
  const bytes = createHash("sha256").update(`calc-v2/workspace/${key}`).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function ownershipOf(kind: WorkspaceKind, userId: string): WorkspaceOwnership {
  const personal = kind === "book" || kind === "desk";
  return {
    kind,
    ownerUserId: personal ? userId : null,
    sharedRoleNames: personal ? [] : [...SHARED_ROLE_NAMES[kind]],
    provisionKey: provisionKey(kind, userId),
  };
}

/** The empty root card of a new workspace (contract createWorkspace: "with an empty root card"). */
export async function writeEmptyRoot(tx: WorkspaceTx, title: string, rootType: string): Promise<void> {
  await tx.writeCard(ROOT_ID, {
    parentId: null,
    orderKey: ROOT_ORDER_KEY,
    type: rootType,
    title,
    autoTitle: false,
    data: {},
    capabilities: { ...ROOT_CAPABILITIES },
  });
  await tx.touch({ title });
}

export interface EnsureDeps {
  /** The store repository, acting as the caller (at sign-in) or as `system` (on PartnerCreated). */
  repository: WorkspaceRepository;
  provisioner: WorkspaceProvisioner;
}

/**
 * Creates the workspaces `user` should have and does not (behaviour 2: at first sign-in and on
 * `PartnerCreated`). Idempotent; resolves to the ids of the user's provisioned workspaces.
 * (confirm: specs/19 types it `ensureWorkspaces(tx, userId)`; each workspace is created in a
 * transaction of its own through the store, which owns the rows, so it takes the repository)
 */
export async function ensureWorkspaces(deps: EnsureDeps, user: { userId: string; roles: readonly string[] }): Promise<string[]> {
  const ids: string[] = [];
  for (const spec of await deps.provisioner.workspacesFor(user)) {
    // Not created while the client cannot mount its root (MOUNTED_ROOT_TYPE): it would be wiped.
    if (spec.rootType !== MOUNTED_ROOT_TYPE) continue;
    const ownership = ownershipOf(spec.kind, user.userId);
    const id = provisionedWorkspaceId(ownership.provisionKey as string);
    ids.push(id);
    if ((await deps.repository.getWorkspace(id)) !== null) continue;
    const title = TITLES[spec.kind];
    await deps.repository.transact(id, { write: true, create: { title, ownership } }, async (tx) => {
      if (tx.created) await writeEmptyRoot(tx, title, spec.rootType);
    });
  }
  return ids;
}
