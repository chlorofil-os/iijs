// WS-02 sync: the L2 handlers of the ChloroFilOS contract, operations syncPull and syncPush
// (`@chlorofil-os/core` dist/contract/openapi.d.ts), as the framework client calls them
// (dist/browser/syncTransport.js: 404 is "missing", 410 "expired"). HTTP-agnostic, like the
// store's handlers. Both run as the caller's actor and within the caller's access (WS-01
// behaviour 5): a pull shows the cards the caller may read (tombstones go to everyone, as in the
// reference server), a push rejects each mutation on a card the caller may not write.
import { ProblemType, json, notFound, problem, validationFailed, workspaceIdOf } from "../http.js";
import type { Handler } from "../http.js";
import {
  DOCUMENT_LIMITS,
  ROOT_ID,
  TreeProblem,
  atLeast,
  heldOnCard,
  isResponse,
  readableIds,
  repositoryOf,
  viewOf,
} from "../store/index.js";
import type { AccessView, ChangeRow, WorkspaceAccess, WorkspaceRepository } from "../store/index.js";
import { DEFAULT_PULL_LIMIT, pull } from "./pull.js";
import { parsePush, push } from "./push.js";
import type { PushAuthoriser } from "./push.js";

export interface SyncHandlers {
  /** GET /workspaces/{ws}/sync/pull */
  syncPull: Handler;
  /** POST /workspaces/{ws}/sync/push */
  syncPush: Handler;
}

export interface SyncHandlerOptions {
  repository: WorkspaceRepository;
  /** What a caller holds (WS-07, WS-04); without it every caller is an owner. */
  access?: WorkspaceAccess | undefined;
}

/** True when the view lets the caller write every card, so no per-card check is needed. */
function writesEverything(view: AccessView): boolean {
  return view.cards.size === 0 && atLeast(view.workspace, "editor");
}

/** The per-mutation check of a push: editor on the card, and on its new parent when it moves. */
export function pushAuthoriser(view: AccessView): PushAuthoriser | undefined {
  if (writesEverything(view)) return undefined;
  return async (tx, record) => {
    const existing = await tx.getCard(record.id);
    const targets: string[] = [];
    if (existing !== null) targets.push(existing.id);
    const parentId = record["parentId"];
    if (record["deleted"] !== true && typeof parentId === "string" && (existing === null || existing.parentId !== parentId)) {
      targets.push(parentId);
    }
    // A root write or the delete of an unknown card: the role on the root decides.
    if (targets.length === 0) targets.push(ROOT_ID);
    for (const id of targets) {
      const held = await heldOnCard(tx, view, id);
      if (!atLeast(held, "editor")) {
        throw new TreeProblem(403, "forbidden", "Not allowed", { detail: `Role ${held?.role ?? "none"} cannot write`, cardId: record.id });
      }
    }
  };
}

/** Which changes of the feed the caller may see; undefined when it sees every one. */
export async function visibleChanges(
  repository: WorkspaceRepository,
  ws: string,
  view: AccessView,
): Promise<((change: ChangeRow) => boolean) | undefined> {
  if (view.workspace !== null) return undefined;
  const readable = await repository.transact(ws, { write: false }, (tx) => readableIds(tx, view));
  if (readable === null || readable === "all") return undefined;
  return (change) => change.kind === "tombstone" || readable.has(change.card.id);
}

export function createSyncHandlers({ repository, access }: SyncHandlerOptions): SyncHandlers {
  return {
    async syncPull(request) {
      const { params, query } = request;
      const ws = workspaceIdOf(params["ws"]);
      if (ws === null) return notFound();
      const raw = query["limit"] ?? String(DEFAULT_PULL_LIMIT);
      if (!/^[1-9][0-9]{0,8}$/.test(raw)) return validationFailed([{ pointer: "/limit", detail: "limit must be an integer >= 1" }]);
      const view = await viewOf(access, request, ws);
      if (isResponse(view)) return view;
      const repo = repositoryOf(repository, request);
      const visible = await visibleChanges(repo, ws, view);
      const checkpoint = query["checkpoint"];
      const result = await pull(repo, ws, checkpoint === undefined || checkpoint === "" ? null : checkpoint, Number(raw), visible);
      if (result === "missing") return notFound();
      if (result === "expired") return problem(410, "urn:chlorofil:problem:checkpoint-expired", "Checkpoint expired");
      return json(200, result);
    },

    async syncPush(request) {
      const { params, body } = request;
      const ws = workspaceIdOf(params["ws"]);
      if (ws === null) return notFound();
      const mutations = parsePush(body);
      if (mutations === "too-many") {
        return problem(413, ProblemType.payloadTooLarge, "Too many mutations", {
          detail: `maxPushMutations is ${String(DOCUMENT_LIMITS.maxPushMutations)}`,
        });
      }
      if (!Array.isArray(mutations)) return validationFailed([mutations]);
      const view = await viewOf(access, request, ws);
      if (isResponse(view)) return view;
      const result = await push(repositoryOf(repository, request), ws, mutations, pushAuthoriser(view));
      return result === null ? notFound() : json(200, result);
    },
  };
}
