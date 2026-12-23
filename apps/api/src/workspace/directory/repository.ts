// WS-07 directory: the membership columns of `workspace.workspaces` (migration 0025) read in the
// caller's transaction (AP-02: the caller passes its `trx` down). A personal workspace belongs to
// `owner_user_id`; a shared staff workspace to the holders of `shared_role_names`; either is an
// owner of every card. A partner (or any non-staff caller) never reaches a board or tariff board,
// whatever grant it holds (specs/19 WS-01 behaviour 5, doc 13 §3).
import { sql } from "kysely";
import type { Db } from "../../platform/db/index.js";
import type { Caller, Role } from "../http.js";
import type { Held, WorkspaceKind, WorkspaceRecord } from "../store/index.js";

/** Kinds only staff reach. */
export const STAFF_KINDS: ReadonlySet<WorkspaceKind> = new Set<WorkspaceKind>(["board", "tariff-board"]);

/**
 * The root card type the web client mounts (apps/web host ROOT_TYPE). ChloroFilOS 0.4.1 takes one
 * `rootType` per mount and replaces a stored workspace whose root is of another type with a fresh,
 * seeded one (framework specs/spec/09-architecture.md §5), which would wipe a desk, board or tariff
 * board. Until the framework mounts a root type per workspace (filed in its app-requirements),
 * only workspaces of a mountable kind are provisioned and listed. (confirm)
 */
export const MOUNTED_ROOT_TYPE = "book";
export const MOUNTABLE_KINDS: ReadonlySet<WorkspaceKind> = new Set<WorkspaceKind>(["book"]);

export interface Membership {
  kind: WorkspaceKind;
  /** Owner of the whole workspace, or null when the caller is not a member. */
  held: Held | null;
  /** A workspace the server provisioned (not deletable by a client). */
  provisioned: boolean;
}

export interface ListedWorkspace extends WorkspaceRecord {
  kind: WorkspaceKind;
  /** The caller's role on the root (contract Workspace.role, L4); null when it holds only a subtree. */
  role: Role | null;
}

const OWNER: Held = { role: "owner", source: { kind: "workspace-owner" } };

/** ISO 8601 UTC with microseconds, the contract's Timestamp (as the store writes it). */
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const iso = (column: string) => sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', ${ISO_UTC})`;

function isMember(caller: Caller, row: { owner_user_id: string | null; shared_role_names: string[] }): boolean {
  return row.owner_user_id === caller.userId || row.shared_role_names.some((name) => caller.roles.includes(name));
}

/** The caller's membership of workspace `ws`; null for an unknown workspace. */
export async function membershipOf(trx: Db, caller: Caller, ws: string): Promise<Membership | null> {
  const row = await trx
    .selectFrom("workspace.workspaces")
    .select(["workspace_kind", "owner_user_id", "shared_role_names", "provision_key"])
    .where("workspace_id", "=", ws)
    .executeTakeFirst();
  if (row === undefined) return null;
  const kind = row.workspace_kind as WorkspaceKind;
  return { kind, held: isMember(caller, row) ? OWNER : null, provisioned: row.provision_key !== null };
}

/**
 * The workspaces the caller reaches, oldest first: those it is a member of and those in
 * `granted` (workspace id → role on the root from WS-04 grants and links, null for a subtree
 * only). Staff kinds are left out for a non-staff caller (behaviour "listing never reveals a
 * workspace without a grant"; a partner never lists a board).
 */
export async function listFor(trx: Db, caller: Caller, granted: ReadonlyMap<string, Role | null>): Promise<ListedWorkspace[]> {
  const grantedIds = [...granted.keys()];
  let query = trx
    .selectFrom("workspace.workspaces")
    .select([
      "workspace_id as id",
      "title",
      "document_revision as rev",
      "workspace_kind",
      "owner_user_id",
      "shared_role_names",
      iso("created_at").as("createdAt"),
      iso("updated_at").as("updatedAt"),
    ])
    .where((eb) =>
      eb.or([
        eb("owner_user_id", "=", caller.userId),
        sql<boolean>`shared_role_names && ${[...caller.roles]}::text[]`,
        ...(grantedIds.length === 0 ? [] : [eb("workspace_id", "in", grantedIds)]),
      ]),
    );
  if (!caller.staff) query = query.where("workspace_kind", "not in", [...STAFF_KINDS]);
  // A workspace the client cannot mount is never offered: opening it would replace its root.
  query = query.where("workspace_kind", "in", [...MOUNTABLE_KINDS]);
  const rows = await query.orderBy("created_at").orderBy("workspace_id").execute();
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    rev: row.rev,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    kind: row.workspace_kind as WorkspaceKind,
    role: isMember(caller, row) ? "owner" : (granted.get(row.id) ?? null),
  }));
}
