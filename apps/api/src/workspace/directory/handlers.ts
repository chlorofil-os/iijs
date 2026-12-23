// WS-07 directory: the handlers of GET /capabilities, GET /me and the L1 workspace list of the
// ChloroFilOS contract (operations getCapabilities, getMe, listWorkspaces, getWorkspace,
// createWorkspace, deleteWorkspace in `@chlorofil-os/core` dist/contract/openapi.d.ts).
// HTTP-agnostic, like the store's handlers.
//
// With the directory ports (AP-00) every route but /capabilities needs a caller: the list shows
// only the caller's workspaces (provisioned first, behaviour 2), a workspace the caller does not
// reach is the same 404 as an unknown one, and the actor of every statement is the caller's.
import {
  ProblemType,
  etagOf,
  forbidden,
  isPlainObject,
  json,
  notFound,
  preconditionFailed,
  problem,
  unauthenticated,
  validationFailed,
  workspaceIdOf,
} from "../http.js";
import type { Caller, FieldError, Handler, Role } from "../http.js";
import {
  ROOT_ID,
  ROOT_TYPE,
  atLeast,
  chars,
  heldOn,
  ifMatchCondition,
  isResponse,
  personalBook,
  reaches,
  repositoryOf,
  roleTooLow,
  viewOf,
} from "../store/index.js";
import type { WorkspaceAccess, WorkspaceRecord, WorkspaceRepository } from "../store/index.js";
import { DEFAULT_CAPABILITIES, capabilities } from "./capabilities.js";
import type { CapabilityOptions } from "./capabilities.js";
import { writeEmptyRoot } from "./provision.js";
import type { ListedWorkspace } from "./repository.js";

export interface DirectoryHandlers {
  /** GET /capabilities (reachable without credentials, per the contract) */
  getCapabilities: Handler;
  /** GET /me */
  getMe: Handler;
  /** GET /workspaces */
  listWorkspaces: Handler;
  /** GET /workspaces/{ws} */
  getWorkspace: Handler;
  /** POST /workspaces */
  createWorkspace: Handler;
  /** DELETE /workspaces/{ws} */
  deleteWorkspace: Handler;
}

/** What the directory needs from AP-00 once callers are authenticated (IAM-01, WS-04, WS-07 SQL). */
export interface DirectoryPorts {
  /** The caller's workspaces, oldest first, with its role on each root. */
  list(caller: Caller): Promise<ListedWorkspace[]>;
  /** Provisions the caller's workspaces (idempotent, behaviour 2). */
  ensure(caller: Caller): Promise<void>;
  /** The caller's display name and e-mail (IAM-01); null when the user is gone. */
  me(caller: Caller): Promise<{ name: string; email?: string } | null>;
  /** Whether workspace `ws` was provisioned by the server (never deleted by a client). */
  provisioned(caller: Caller, ws: string): Promise<boolean>;
}

export interface DirectoryHandlerOptions {
  repository: WorkspaceRepository;
  /** Where the contract is mounted (`/api/chlorofil`): the prefix of the Location header. */
  basePath?: string | undefined;
  /** What `/capabilities` declares; the first slice's (L0–L2, auth none) by default. */
  capabilities?: CapabilityOptions | undefined;
  /** What a caller holds (WS-07, WS-04); without it every caller is an owner. */
  access?: WorkspaceAccess | undefined;
  ports?: DirectoryPorts | undefined;
}

/** Contract schema Workspace; `role` only at L4. */
function workspaceOf(record: WorkspaceRecord, role?: Role | null): Record<string, unknown> {
  return {
    id: record.id,
    title: record.title,
    rev: record.rev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(role === undefined || role === null ? {} : { role }),
  };
}

export function createDirectoryHandlers(options: DirectoryHandlerOptions): DirectoryHandlers {
  const { repository, access, ports } = options;
  const base = (options.basePath ?? "").replace(/\/+$/, "");
  const declared = options.capabilities ?? DEFAULT_CAPABILITIES;
  const shareLevel = declared.levels.includes("L4");
  const declaredBody = capabilities(declared);
  /** The workspace role is part of the Workspace schema at L4 only. */
  const roleField = (role: Role | null): Role | null | undefined => (shareLevel ? role : undefined);

  return {
    async getCapabilities() {
      return json(200, declaredBody);
    },

    async getMe({ caller }) {
      // Contract: a backend that accepts only auth `none` answers 501.
      if (caller === undefined || ports === undefined) {
        return problem(501, "urn:chlorofil:problem:not-implemented", "Not implemented", { detail: "auth none" });
      }
      if (caller === null) return unauthenticated();
      await ports.ensure(caller);
      const me = await ports.me(caller);
      if (me === null) return unauthenticated();
      // Contract Me: the `user` principal id is user_id::text (doc 05 §2).
      return json(200, { id: caller.userId, name: me.name, ...(me.email === undefined ? {} : { email: me.email }) });
    },

    async listWorkspaces({ query, caller }) {
      // One page holds every workspace, so no cursor is ever issued and `limit` is not applied.
      // (confirm: paging once a user can see many workspaces.)
      if (query["cursor"] !== undefined) {
        return validationFailed([{ pointer: "/cursor", detail: "unknown cursor" }]);
      }
      if (caller === undefined || ports === undefined) {
        const items = await repository.listWorkspaces();
        return json(200, { items: items.map((item) => workspaceOf(item)), next: null });
      }
      if (caller === null) return unauthenticated();
      // Provisioning runs at first sign-in: the first list after it creates what is missing.
      await ports.ensure(caller);
      const items = await ports.list(caller);
      return json(200, { items: items.map((item) => workspaceOf(item, roleField(item.role))), next: null });
    },

    async getWorkspace(request) {
      const ws = workspaceIdOf(request.params["ws"]);
      if (ws === null) return notFound();
      const view = await viewOf(access, request, ws);
      if (isResponse(view)) return view;
      const workspace = await repositoryOf(repository, request).getWorkspace(ws);
      if (workspace === null) return notFound();
      return json(200, workspaceOf(workspace, roleField(heldOn(view, [ROOT_ID])?.role ?? null)), { etag: etagOf(workspace.rev) });
    },

    async createWorkspace(request) {
      const { body } = request;
      if (!isPlainObject(body)) return validationFailed([{ pointer: "", detail: "body must be a JSON object" }]);
      const errors: FieldError[] = [];
      const id = workspaceIdOf(body["id"]);
      if (id === null) errors.push({ pointer: "/id", detail: "id must be a UUID" });
      const title = body["title"];
      if (typeof title !== "string" || title.trim() === "" || chars(title) > 200) {
        errors.push({ pointer: "/title", detail: "title must be a non-blank string of at most 200 characters" });
      }
      if (id === null || typeof title !== "string" || errors.length > 0) return validationFailed(errors);

      // An id taken by a workspace the caller does not reach is a conflict that says nothing more.
      const view = await viewOf(access, request, id, false);
      if (isResponse(view)) return view;
      const repo = repositoryOf(repository, request);

      // One transaction: the row (a book owned by the caller, WS-07 behaviour 3) and its empty
      // root card (contract: "Create a workspace with an empty root card"), with the reference
      // server's root capabilities and type.
      const outcome = await repo.transact(id, { write: true, create: { title, ownership: personalBook(request) } }, async (tx) => {
        if (!tx.created && !reaches(view)) return { created: false, sameTitle: false, hidden: true };
        const root = await tx.getCard(ROOT_ID);
        if (!tx.created && root !== null) return { created: false, sameTitle: root.title === title, hidden: false };
        await writeEmptyRoot(tx, title, ROOT_TYPE);
        return { created: true, sameTitle: true, hidden: false };
      });
      if (outcome?.hidden === true) return problem(409, ProblemType.idConflict, "Workspace id already exists");
      // A deleted id is never created again (migration 0029). The contract's createWorkspace
      // has no 410; 409 id-conflict is a refusal the client does not retry.
      if (outcome === null && (await repo.wasDeleted(id))) {
        return problem(409, ProblemType.idConflict, "Workspace id already used", {
          detail: "a workspace with this id was deleted and cannot be created again",
        });
      }
      const workspace = await repo.getWorkspace(id);
      if (outcome === null || workspace === null) return notFound();
      const role = roleField(outcome.created ? "owner" : (heldOn(view, [ROOT_ID])?.role ?? null));
      if (outcome.created) {
        return json(201, workspaceOf(workspace, role), {
          location: `${base}/workspaces/${workspace.id}`,
          etag: etagOf(workspace.rev),
        });
      }
      // Idempotent on id: an identical create is a replay (200); another title is a conflict.
      if (outcome.sameTitle) return json(200, workspaceOf(workspace, role));
      return problem(409, ProblemType.idConflict, "Workspace id already exists", {
        detail: "a workspace with this id exists with another title",
      });
    },

    async deleteWorkspace(request) {
      const { params, headers, caller } = request;
      const ws = workspaceIdOf(params["ws"]);
      if (ws === null) return notFound();
      const view = await viewOf(access, request, ws);
      if (isResponse(view)) return view;
      const held = heldOn(view, [ROOT_ID]);
      if (!atLeast(held, "owner")) return roleTooLow(held, "delete the workspace");
      // A provisioned workspace would come back at the next sign-in. (confirm: refused)
      if (caller && ports !== undefined && (await ports.provisioned(caller, ws))) {
        return forbidden("A workspace provisioned for a role cannot be deleted");
      }
      // The client sends no If-Match here (dist/browser/workspaces.js); one that is sent is honoured.
      // (confirm: the contract marks If-Match "required unless If-None-Match is *"; not required here.)
      const ifMatch = headers["if-match"];
      const result = await repositoryOf(repository, request).deleteWorkspace(
        ws,
        ifMatch === undefined ? undefined : ifMatchCondition(ifMatch),
      );
      switch (result.outcome) {
        case "missing":
          return notFound();
        case "stale":
          return preconditionFailed(result.currentRev);
        case "done":
          return { status: 204, headers: {} };
      }
    },
  };
}
