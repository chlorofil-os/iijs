// WS-01 store, behaviour 5: access is by grant — a workspace-wide role (the owner, or the staff
// roles a shared workspace belongs to, WS-07) or a role on a card subtree (a WS-04 grant or a
// redeemed link). The store does not read those tables: AP-00 injects a `WorkspaceAccess` that
// loads what the caller holds in one workspace (specs/19 WS-04 "access check through an injected
// function, no import cycle"). Roles follow the reference server (contract/fake/server.mjs): the
// role on a card is the highest held on the card or any ancestor.
import { ROLE_RANK, forbidden, notFound, unauthenticated } from "../http.js";
import type { Caller, HandlerRequest, HandlerResponse, Role } from "../http.js";
import { DOCUMENT_LIMITS } from "./types.js";
import type { WorkspaceTx } from "./types.js";

/** Contract EffectivePermissions.source. */
export interface AccessSource {
  kind: "grant" | "link" | "workspace-owner";
  cardId?: string;
}

export interface Held {
  role: Role;
  source: AccessSource;
}

/** What one caller holds in one workspace. */
export interface AccessView {
  /** The role over every card (owner or member of a shared workspace), or null. */
  readonly workspace: Held | null;
  /** Card id → the best role held by a grant or a redeemed live link on that card. */
  readonly cards: ReadonlyMap<string, Held>;
}

/** The port AP-00 fills from WS-07 (memberships) and WS-04 (grants, links). */
export interface WorkspaceAccess {
  /** What `caller` holds in workspace `ws`; nothing for an unknown workspace. */
  view(caller: Caller, ws: string): Promise<AccessView>;
}

/** Everything (no access port: the handlers' own tests and the in-memory server). */
export const OWNER_VIEW: AccessView = { workspace: { role: "owner", source: { kind: "workspace-owner" } }, cards: new Map() };

export const NO_ACCESS: AccessView = { workspace: null, cards: new Map() };

/** Whether the caller reaches the workspace at all; without it the answer is the same 404 as unknown. */
export function reaches(view: AccessView): boolean {
  return view.workspace !== null || view.cards.size > 0;
}

export function atLeast(held: Held | null, min: Role): boolean {
  return held !== null && ROLE_RANK[held.role] >= ROLE_RANK[min];
}

function better(a: Held | null, b: Held | null): Held | null {
  if (a === null) return b;
  if (b === null) return a;
  return ROLE_RANK[b.role] > ROLE_RANK[a.role] ? b : a;
}

/** The card and its live ancestors, card first, root last; empty for an unknown card. */
export async function lineageOf(tx: WorkspaceTx, id: string): Promise<string[]> {
  const out: string[] = [];
  let current = await tx.getCard(id);
  // The depth limit bounds the walk even on a damaged tree.
  while (current !== null && out.length <= DOCUMENT_LIMITS.maxDepth + 1) {
    out.push(current.id);
    if (current.parentId === null) break;
    current = await tx.getCard(current.parentId);
  }
  return out;
}

/** The best role held on a card given its lineage. */
export function heldOn(view: AccessView, lineage: readonly string[]): Held | null {
  let best = view.workspace;
  for (const id of lineage) best = better(best, view.cards.get(id) ?? null);
  return best;
}

/** The caller's role on card `id` (the lineage is read only when a card grant could matter). */
export async function heldOnCard(tx: WorkspaceTx, view: AccessView, id: string): Promise<Held | null> {
  if (view.cards.size === 0) return view.workspace;
  return heldOn(view, await lineageOf(tx, id));
}

/** The ids the caller may read: every card, or the subtrees of the cards it holds a role on. */
export async function readableIds(tx: WorkspaceTx, view: AccessView): Promise<"all" | Set<string>> {
  if (view.workspace !== null) return "all";
  const out = new Set<string>();
  for (const id of view.cards.keys()) {
    if (out.has(id)) continue;
    for (const child of await tx.subtreeIds(id)) out.add(child);
  }
  return out;
}

/** Contract EffectivePermissions.actions of a role (the reference server's mapping). */
export function actionsOf(role: Role | null): Record<string, boolean> {
  const write = role !== null && ROLE_RANK[role] >= ROLE_RANK.editor;
  return { read: role !== null, write, create: write, delete: write, move: write, share: role === "owner" };
}

/**
 * The access view of a request: everything without an access port, else the caller's (401
 * without a caller, the same 404 as an unknown workspace when it reaches nothing and
 * `mustReach`).
 */
export async function viewOf(
  access: WorkspaceAccess | undefined,
  request: HandlerRequest,
  ws: string,
  mustReach = true,
): Promise<AccessView | HandlerResponse> {
  if (access === undefined || request.caller === undefined) return OWNER_VIEW;
  if (request.caller === null) return unauthenticated();
  const view = await access.view(request.caller, ws);
  if (mustReach && !reaches(view)) return notFound();
  return view;
}

export function isResponse(value: AccessView | HandlerResponse): value is HandlerResponse {
  return "status" in value;
}

export function roleTooLow(held: Held | null, action: string): HandlerResponse {
  return forbidden(`Role ${held?.role ?? "none"} cannot ${action}`);
}
