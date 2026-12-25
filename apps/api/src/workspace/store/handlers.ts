// WS-01 store: the L0 document and L1 card handlers of the ChloroFilOS contract, operations
// getDocument, putDocument, createCard, getCard, patchCard, deleteCard and moveCard
// (`@chlorofil-os/core` dist/contract/openapi.d.ts). HTTP-agnostic: the route layer passes the
// path params, the query, the headers and the parsed JSON body.
//
// The card rows are the truth. GET /document builds the tree from them; PUT /document writes the
// tree into them (unchanged cards keep their rev, missing ones become tombstones). Every write to a
// workspace advances its document revision, so the document ETag changes with any card write and
// a card write is a 412 for a document PUT based on the older revision.
import {
  ProblemType,
  etagOf,
  isPlainObject,
  json,
  notFound,
  parseEntityTags,
  preconditionFailed,
  problem,
  validationFailed,
  workspaceIdOf,
} from "../http.js";
import type { Handler, HandlerRequest, HandlerResponse } from "../http.js";
import {
  CARD_ID,
  ROOT_ID,
  TreeProblem,
  binnedProblem,
  capabilitiesProblem,
  cardRecord,
  chars,
  checkDataSize,
  checkKnownType,
  checkPlacement,
  contentOf,
  deleteSubtree,
  documentProblem,
  documentTree,
  invalid,
  orderKeyValid,
  parentOf,
  recordProblem,
  replaceTree,
  sameContent,
  tileProblem,
} from "./tree.js";
import { atLeast, heldOn, heldOnCard, isResponse, reaches, roleTooLow, viewOf } from "./access.js";
import type { AccessView, WorkspaceAccess } from "./access.js";
import { DOCUMENT_LIMITS } from "./types.js";
import type { CardContent, CardRow, RevCondition, WorkspaceOwnership, WorkspaceRepository, WorkspaceTx } from "./types.js";

export interface StoreHandlers {
  /** GET /workspaces/{ws}/document */
  getDocument: Handler;
  /** PUT /workspaces/{ws}/document */
  putDocument: Handler;
  /** POST /workspaces/{ws}/cards */
  createCard: Handler;
  /** GET /workspaces/{ws}/cards/{id} */
  getCard: Handler;
  /** PATCH /workspaces/{ws}/cards/{id} */
  patchCard: Handler;
  /** DELETE /workspaces/{ws}/cards/{id} */
  deleteCard: Handler;
  /** POST /workspaces/{ws}/cards/{id}/move */
  moveCard: Handler;
}

export interface StoreHandlerOptions {
  repository: WorkspaceRepository;
  limits?: { maxDocumentBytes: number } | undefined;
  /** Where the contract is mounted (`/api/chlorofil`): the prefix of the Location header. */
  basePath?: string | undefined;
  /** What a caller holds (WS-07, WS-04); without it every caller is an owner. */
  access?: WorkspaceAccess | undefined;
}

/** A rev the database can hold (bigint); any other tag can never match. */
const REV = /^[0-9]{1,18}$/;

/**
 * Title a workspace row gets when a document PUT creates it with a blank root title
 * (the column refuses a blank title). (confirm)
 */
const UNTITLED = "Untitled";

/** The condition an If-Match header sets (strong comparison, RFC 9110 §13.1.1). */
export function ifMatchCondition(ifMatch: string): RevCondition {
  const tags = parseEntityTags(ifMatch);
  if (tags === "*") return { kind: "any" };
  return { kind: "oneOf", revs: tags.filter((tag) => !tag.weak && REV.test(tag.opaque)).map((tag) => tag.opaque) };
}

/** Whether `condition` holds for the current rev ("0" = no document / no card). */
export function revHolds(condition: RevCondition, rev: string): boolean {
  switch (condition.kind) {
    case "absent":
      return rev === "0";
    case "any":
      return rev !== "0";
    case "oneOf":
      return rev !== "0" && condition.revs.includes(rev);
  }
}

/**
 * The revision condition of a document PUT: If-Match wins over If-None-Match: *; neither is 428
 * (contract: IfMatchOptional).
 */
function conditionOf(headers: Readonly<Record<string, string | undefined>>): RevCondition | null {
  const ifMatch = headers["if-match"];
  if (ifMatch !== undefined) return ifMatchCondition(ifMatch);
  if (headers["if-none-match"]?.trim() === "*") return { kind: "absent" };
  return null;
}

/** If-None-Match on a GET: weak comparison, `*` matches any current document. */
function notModified(header: string | undefined, rev: string): boolean {
  if (header === undefined) return false;
  const tags = parseEntityTags(header);
  return tags === "*" || tags.some((tag) => tag.opaque === rev);
}

const preconditionRequired = (): HandlerResponse => problem(428, ProblemType.preconditionRequired, "If-Match required");

/** The 404 of a write to a deleted workspace (contract not-found, with why). */
const deletedWorkspace = (): HandlerResponse =>
  problem(404, ProblemType.notFound, "Not found", { detail: "the workspace was deleted" });

function treeProblemResponse(error: TreeProblem): HandlerResponse {
  return problem(error.status, error.type, error.title, error.extra);
}

/** Runs a handler body; a TreeProblem it throws is the answer. */
async function answer(run: () => Promise<HandlerResponse>): Promise<HandlerResponse> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TreeProblem) return treeProblemResponse(error);
    throw error;
  }
}

/** A thrown answer: ends a transaction (rolled back) with this response. */
class Answer extends Error {
  constructor(readonly response: HandlerResponse) {
    super("answer");
  }
}

/** The response of a write transaction: what `fn` returned, or the Answer it threw. */
async function inTransaction(
  repository: WorkspaceRepository,
  ws: string,
  options: { write: boolean; create?: { title: string } | undefined },
  fn: (tx: WorkspaceTx) => Promise<HandlerResponse>,
): Promise<HandlerResponse> {
  try {
    const result = await repository.transact(ws, options, fn);
    return result ?? notFound();
  } catch (error) {
    if (error instanceof Answer) return error.response;
    throw error;
  }
}

/** The card's If-Match check: 412 with the current rev when stale. */
function requireCardMatch(ifMatch: string, card: CardRow): void {
  if (!revHolds(ifMatchCondition(ifMatch), card.rev)) throw new Answer(preconditionFailed(card.rev));
}

/** After a card write: the document revision moves; a root write carries the workspace title. */
async function touchAfter(tx: WorkspaceTx, written: CardRow): Promise<void> {
  await tx.touch(written.id === ROOT_ID ? { title: written.title } : {});
}

function cardResponse(status: number, card: CardRow, headers: Record<string, string> = {}): HandlerResponse {
  return json(status, cardRecord(card), { etag: etagOf(card.rev), ...headers });
}

const PATCHABLE = ["title", "autoTitle", "data", "capabilities", "tile", "binned"];

/**
 * The contract WriteMeta of a document PUT, when the body carries a well-formed one (it is never
 * stored with the document; WS-05 records it in the activity feed).
 */
function metaOf(body: unknown): { meta?: { tool: string; auditId?: string; caller: string } } {
  const meta = isPlainObject(body) ? body["meta"] : undefined;
  if (!isPlainObject(meta)) return {};
  const { tool, caller, auditId } = meta;
  if (typeof tool !== "string" || chars(tool) > 60 || typeof caller !== "string" || chars(caller) > 128) return {};
  if (auditId !== undefined && (typeof auditId !== "string" || chars(auditId) > 128)) return {};
  return { meta: { tool, caller, ...(typeof auditId === "string" ? { auditId } : {}) } };
}

/** RFC 7396. */
function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isPlainObject(patch)) return patch;
  const out: Record<string, unknown> = isPlainObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

/** The 400 of a CardPatch body, or null. */
function patchProblem(body: unknown): HandlerResponse | null {
  if (!isPlainObject(body) || Object.keys(body).length === 0) {
    return validationFailed([{ pointer: "", detail: "patch must be a non-empty object" }]);
  }
  const extra = Object.keys(body).find((key) => !PATCHABLE.includes(key));
  if (extra !== undefined) return validationFailed([{ pointer: `/${extra}`, detail: `${extra} is not patchable` }]);
  if ("title" in body && (typeof body["title"] !== "string" || chars(body["title"]) > 200)) {
    return validationFailed([{ pointer: "/title", detail: "title must be a string of at most 200 characters" }]);
  }
  if ("autoTitle" in body && typeof body["autoTitle"] !== "boolean") {
    return validationFailed([{ pointer: "/autoTitle", detail: "autoTitle must be a boolean" }]);
  }
  if ("data" in body && body["data"] === null) return validationFailed([{ pointer: "/data", detail: "data cannot be removed" }]);
  if ("capabilities" in body) {
    const bad = body["capabilities"] === null ? "capabilities cannot be removed" : capabilitiesProblem(body["capabilities"]);
    if (bad !== null) return validationFailed([{ pointer: "/capabilities", detail: bad }]);
  }
  const tile = body["tile"] == null ? null : tileProblem(body["tile"]);
  if (tile !== null) return validationFailed([{ pointer: "/tile", detail: tile }]);
  const binned = body["binned"] == null ? null : binnedProblem(body["binned"]);
  if (binned !== null) return validationFailed([{ pointer: "/binned", detail: binned }]);
  return null;
}

/** The workspace and card ids of a card route, or null (404). */
function cardTarget(request: HandlerRequest): { ws: string; id: string } | null {
  const ws = workspaceIdOf(request.params["ws"]);
  const id = request.params["id"];
  if (ws === null || id === undefined || !CARD_ID.test(id)) return null;
  return { ws, id };
}

/** The repository acting as the request's caller (AP-02 actor from the IAM-04 session). */
export function repositoryOf(repository: WorkspaceRepository, request: HandlerRequest): WorkspaceRepository {
  return request.caller ? repository.as(request.caller.actor) : repository;
}

/**
 * The ownership of a workspace a caller creates from the client (createWorkspace, a document
 * PUT on a new id): a book of their own (WS-07 behaviour 3, "optional extra books").
 */
export function personalBook(request: HandlerRequest): WorkspaceOwnership | undefined {
  const caller = request.caller;
  if (!caller) return undefined;
  return { kind: "book", ownerUserId: caller.userId, sharedRoleNames: [], provisionKey: null };
}

/** Inside a transaction: 403 unless the caller holds `min` on card `id`. */
async function need(tx: WorkspaceTx, view: AccessView, id: string, min: "viewer" | "editor" | "owner", action: string): Promise<void> {
  const held = await heldOnCard(tx, view, id);
  if (!atLeast(held, min)) throw new Answer(roleTooLow(held, action));
}

export function createStoreHandlers({ repository, limits, basePath = "", access }: StoreHandlerOptions): StoreHandlers {
  const maxDocumentBytes = limits?.maxDocumentBytes ?? DOCUMENT_LIMITS.maxDocumentBytes;
  const base = basePath.replace(/\/+$/, "");

  return {
    async getDocument(request) {
      const { params, headers } = request;
      const ws = workspaceIdOf(params["ws"]);
      if (ws === null) return notFound();
      const view = await viewOf(access, request, ws);
      if (isResponse(view)) return view;
      return inTransaction(repositoryOf(repository, request), ws, { write: false }, async (tx) => {
        // No root card yet is 404 too: the client then creates the document with If-None-Match: *.
        if (tx.documentRev === "0") return notFound();
        // The document is the whole tree: it needs a role on the root. A caller holding only a
        // subtree reads it through pull and the card routes. (confirm)
        await need(tx, view, ROOT_ID, "viewer", "read the whole document");
        const etag = etagOf(tx.documentRev);
        if (notModified(headers["if-none-match"], tx.documentRev)) return { status: 304, headers: { etag } };
        const tree = documentTree(await tx.listCards());
        if (tree === null) return notFound();
        const ui = await tx.getUi();
        return json(200, ui === null ? { tree } : { tree, ui }, { etag });
      });
    },

    putDocument: (request) =>
      answer(async () => {
        const { params, headers, body } = request;
        const ws = workspaceIdOf(params["ws"]);
        if (ws === null) return notFound();
        const condition = conditionOf(headers);
        if (condition === null) return preconditionRequired();
        // A create (If-None-Match: *) may name a workspace that does not exist yet.
        const view = await viewOf(access, request, ws, false);
        if (isResponse(view)) return view;
        if (condition.kind !== "absent" && !reaches(view)) return preconditionFailed(null);
        const bad = documentProblem(body);
        if (bad !== null) return validationFailed([bad]);
        const document = body as { tree: Record<string, unknown>; ui?: Record<string, unknown> };
        // `meta` is never stored; the size limit is on what is stored.
        const stored = document.ui === undefined ? { tree: document.tree } : { tree: document.tree, ui: document.ui };
        if (Buffer.byteLength(JSON.stringify(stored), "utf8") > maxDocumentBytes) {
          return problem(413, ProblemType.payloadTooLarge, "Payload too large", { detail: `maxDocumentBytes is ${maxDocumentBytes}` });
        }
        const rootTitle = document.tree["title"] as string;
        const create =
          condition.kind === "absent"
            ? { title: rootTitle.trim() === "" ? UNTITLED : rootTitle, ownership: personalBook(request) }
            : undefined;
        const response = await inTransaction(repositoryOf(repository, request), ws, { write: true, create }, async (tx) => {
          // The creator owns a workspace this request created; otherwise the tree needs an
          // editor role on the root. One that is not reached is unknown.
          if (!tx.created) {
            if (!reaches(view)) return notFound();
            const held = heldOn(view, [ROOT_ID]);
            if (!atLeast(held, "editor")) return roleTooLow(held, "replace the document");
          }
          if (!revHolds(condition, tx.documentRev)) return preconditionFailed(tx.documentRev === "0" ? null : tx.documentRev);
          tx.annotate?.({ operation: "replace", ...metaOf(body) });
          await replaceTree(tx, document.tree);
          const rev = await tx.touch({ ui: document.ui ?? null, title: rootTitle });
          return json(condition.kind === "absent" ? 201 : 200, { rev }, { etag: etagOf(rev) });
        });
        if (response.status !== 404) return response;
        // A deleted workspace is never seeded again (migration 0029): 404, not 412. The framework
        // client (0.4.1 dist/sync/engine.js, document.js) answers a 412 by creating the document
        // again with If-None-Match: *, so a 412 would loop; a 404 is a refusal it does not retry.
        if (await repositoryOf(repository, request).wasDeleted(ws)) return deletedWorkspace();
        // If-Match on a workspace that does not exist: nothing to match (contract: currentRev null).
        return preconditionFailed(null);
      }),

    createCard: (request) =>
      answer(async () => {
        const { params, body } = request;
        const ws = workspaceIdOf(params["ws"]);
        if (ws === null) return notFound();
        const view = await viewOf(access, request, ws);
        if (isResponse(view)) return view;
        const bad = recordProblem(body);
        if (bad !== null) throw invalid(...bad);
        const fields = body as Record<string, unknown> & { id: string };
        if (fields["deleted"] === true) throw invalid("/deleted", "a created card cannot be deleted");
        if (fields["parentId"] === null) throw invalid("/parentId", "invalid parentId");
        checkDataSize(fields["data"], fields.id);
        checkKnownType(fields["type"] as string);
        const content = contentOf(fields, fields["parentId"] as string, fields["orderKey"] as string);
        return inTransaction(repositoryOf(repository, request), ws, { write: true }, async (tx) => {
          await need(tx, view, content.parentId as string, "editor", "add a card here");
          const existing = await tx.getCard(fields.id);
          if (existing !== null && sameContent(existing, content)) return cardResponse(200, existing);
          if (existing !== null || (await tx.getTombstone(fields.id)) !== null) {
            throw new TreeProblem(409, "id-conflict", "Card exists with different content", { cardId: fields.id });
          }
          const parent = await parentOf(tx, content.parentId as string);
          await checkPlacement(tx, null, parent, content.orderKey, { id: fields.id, type: content.type });
          const card = await tx.writeCard(fields.id, content);
          await touchAfter(tx, card);
          return cardResponse(201, card, { location: `${base}/workspaces/${ws}/cards/${card.id}` });
        });
      }),

    getCard: (request) =>
      answer(async () => {
        const target = cardTarget(request);
        if (target === null) return notFound();
        const raw = request.query["depth"];
        if (raw !== undefined && !/^\d{1,6}$/.test(raw)) throw invalid("/depth", "depth must be an integer >= 0");
        const depth = Math.min(raw === undefined ? 1 : Number(raw), DOCUMENT_LIMITS.maxDepth);
        const view = await viewOf(access, request, target.ws);
        if (isResponse(view)) return view;
        return inTransaction(repositoryOf(repository, request), target.ws, { write: false }, async (tx) => {
          const card = await tx.getCard(target.id);
          if (card === null) return notFound();
          // A role on a card covers its whole subtree, so the descendants need no check.
          await need(tx, view, card.id, "viewer", "read this card");
          const records = [cardRecord(card)];
          let truncated = false;
          // The card, then its descendants depth first in sibling order, down to `depth`.
          const walk = async (parentId: string, level: number): Promise<void> => {
            const children = await tx.listChildren(parentId);
            if (children.length > 0 && level > depth) {
              truncated = true;
              return;
            }
            for (const child of children) {
              records.push(cardRecord(child));
              await walk(child.id, level + 1);
            }
          };
          await walk(card.id, 1);
          return json(200, { records, truncated }, { etag: etagOf(card.rev) });
        });
      }),

    patchCard: (request) =>
      answer(async () => {
        const contentType = request.headers["content-type"] ?? "";
        if (!contentType.toLowerCase().startsWith("application/merge-patch+json")) {
          return problem(415, "urn:chlorofil:problem:unsupported-media-type", "Use application/merge-patch+json");
        }
        const ifMatch = request.headers["if-match"];
        if (ifMatch === undefined) return preconditionRequired();
        const target = cardTarget(request);
        if (target === null) return notFound();
        const body = request.body;
        const view = await viewOf(access, request, target.ws);
        if (isResponse(view)) return view;
        return inTransaction(repositoryOf(repository, request), target.ws, { write: true }, async (tx) => {
          const card = await tx.getCard(target.id);
          if (card === null) return notFound();
          await need(tx, view, card.id, "editor", "change this card");
          requireCardMatch(ifMatch, card);
          const bad = patchProblem(body);
          if (bad !== null) return bad;
          const { id: _id, rev: _rev, createdAt: _created, updatedAt: _updated, ...current } = card;
          const next = mergePatch(current, body) as CardContent;
          // tile and binned removed by null are absent, not null.
          if ((next as { tile?: unknown }).tile == null) delete next.tile;
          if ((next as { binned?: unknown }).binned == null) delete next.binned;
          checkDataSize(next.data, card.id);
          if (sameContent(card, next)) return cardResponse(200, card);
          const written = await tx.writeCard(card.id, next);
          await touchAfter(tx, written);
          return cardResponse(200, written);
        });
      }),

    deleteCard: (request) =>
      answer(async () => {
        const ifMatch = request.headers["if-match"];
        if (ifMatch === undefined) return preconditionRequired();
        const target = cardTarget(request);
        if (target === null) return notFound();
        const view = await viewOf(access, request, target.ws);
        if (isResponse(view)) return view;
        return inTransaction(repositoryOf(repository, request), target.ws, { write: true }, async (tx) => {
          const card = await tx.getCard(target.id);
          if (card === null) {
            // A retried delete is safe: an already tombstoned card answers an empty list.
            if ((await tx.getTombstone(target.id)) !== null) return json(200, { deleted: [] });
            return notFound();
          }
          await need(tx, view, card.id, "editor", "delete this card");
          if (card.id === ROOT_ID) throw new TreeProblem(409, "root-immutable", "The root cannot be deleted");
          if (card.capabilities["canDelete"] === false) {
            throw new TreeProblem(409, "card-undeletable", "Card cannot be deleted", { cardId: card.id });
          }
          requireCardMatch(ifMatch, card);
          const { ids } = await deleteSubtree(tx, card);
          await tx.touch();
          return json(200, { deleted: ids });
        });
      }),

    moveCard: (request) =>
      answer(async () => {
        const ifMatch = request.headers["if-match"];
        if (ifMatch === undefined) return preconditionRequired();
        const target = cardTarget(request);
        if (target === null) return notFound();
        const body = request.body;
        const view = await viewOf(access, request, target.ws);
        if (isResponse(view)) return view;
        return inTransaction(repositoryOf(repository, request), target.ws, { write: true }, async (tx) => {
          const card = await tx.getCard(target.id);
          if (card === null) return notFound();
          await need(tx, view, card.id, "editor", "move this card");
          if (!isPlainObject(body) || typeof body["newParentId"] !== "string" || !CARD_ID.test(body["newParentId"])) {
            throw invalid("/newParentId", "invalid id");
          }
          if (!orderKeyValid(body["orderKey"])) throw invalid("/orderKey", "invalid orderKey");
          if (Object.keys(body).some((key) => key !== "newParentId" && key !== "orderKey")) {
            throw invalid("", "only newParentId and orderKey are allowed");
          }
          const newParentId = body["newParentId"];
          const orderKey = body["orderKey"];
          requireCardMatch(ifMatch, card);
          if (card.id === ROOT_ID) throw new TreeProblem(409, "root-immutable", "The root cannot be moved");
          await need(tx, view, newParentId, "editor", "move a card here");
          const parent = await parentOf(tx, newParentId);
          if ((await tx.subtreeIds(card.id)).includes(newParentId)) {
            throw new TreeProblem(409, "move-cycle", "Move would create a cycle", { cardId: card.id });
          }
          await checkPlacement(tx, card, parent, orderKey, { id: card.id, type: card.type });
          const { id: _id, rev: _rev, createdAt: _created, updatedAt: _updated, ...current } = card;
          const next: CardContent = { ...current, parentId: newParentId, orderKey };
          if (sameContent(card, next)) return cardResponse(200, card);
          const moved = await tx.writeCard(card.id, next);
          await touchAfter(tx, moved);
          return cardResponse(200, moved);
        });
      }),
  };
}
