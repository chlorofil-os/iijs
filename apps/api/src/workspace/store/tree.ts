// WS-01 store: the card tree rules of the ChloroFilOS contract, shared by the L0 document, the L1
// card routes and the L2 push (WS-02, through applyCardWrite). Validation, placement rules,
// document <-> card rows and the wire form of a record follow the contract
// (`@chlorofil-os/core` dist/contract/openapi.d.ts) and the framework's reference server
// (contract/fake/server.mjs), which doc 13 §6 names as the behaviour reference.
//
// Placement covers the record flags (capabilities), the trash rules and the type rules of
// calc-v2's own card types (acceptsChildren, allowedParents → type-not-accepted; an unknown type is
// refused), from the server's fixed table in placement.ts, applied on a card create or move (L1)
// and on every push write that creates, moves or retypes a card (L2). The client publishes no
// schemas (PUT …/schemas, feature schemasWrite false), so maxChildren, maxPerParent and singleton
// are not enforced. (confirm: schemas publication is out of WS-01's first scope; a document PUT
// replaces the tree without the type rules, as before.)
import { isPlainObject } from "../http.js";
import type { FieldError } from "../http.js";
import { isKnownType, typePlacementProblem } from "./placement.js";
import { DOCUMENT_LIMITS } from "./types.js";
import type { CardContent, CardRow, TombstoneRow, WorkspaceTx } from "./types.js";

export const ROOT_ID = "root";
/** `root` or a lower-case UUID (client-minted, doc 05 §0). */
export const CARD_ID = /^(root|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
/** Contract OrderKey: digits 0-9A-Za-z, never ending in 0. */
export const ORDER_KEY = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const CAPABILITY_KEYS = [
  "canRename",
  "canDelete",
  "canResize",
  "canMove",
  "canDock",
  "canMoveOut",
  "canCopy",
  "canAddChildren",
  "canMoveChildren",
  "canMoveChildrenOut",
];
const MAX_TITLE = 200;
const MAX_TYPE = 64;
const MAX_ORDER_KEY = 256;

/** The capabilities of the root card a new workspace gets (as the reference server's). */
export const ROOT_CAPABILITIES = { canDelete: false, canResize: false, canMove: false } as const;
/**
 * Type of the root card of a workspace created through POST /workspaces.
 * (confirm: the reference server's `container`; the client replaces it when it seeds its tree.)
 */
export const ROOT_TYPE = "container";
/** Order key of the root (it has no siblings). */
export const ROOT_ORDER_KEY = "V";

/**
 * A rule a write broke: a contract problem (`urn:chlorofil:problem:<slug>`). Thrown by the tree
 * logic; the handlers answer it, the push reports it in `rejected[]`.
 */
export class TreeProblem extends Error {
  readonly status: number;
  readonly type: string;
  readonly title: string;
  readonly extra: Record<string, unknown>;

  constructor(status: number, slug: string, title: string, extra: Record<string, unknown> = {}) {
    super(title);
    this.name = "TreeProblem";
    this.status = status;
    this.type = `urn:chlorofil:problem:${slug}`;
    this.title = title;
    this.extra = extra;
  }

  /** The RFC 9457 body (contract Problem). */
  body(): Record<string, unknown> {
    return { type: this.type, title: this.title, status: this.status, ...this.extra };
  }
}

export function invalid(pointer: string, detail: string): TreeProblem {
  return new TreeProblem(400, "validation-failed", "Request is invalid", { detail, errors: [{ pointer, detail }] });
}

/** A string's length as JSON Schema counts it: code points. */
export function chars(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

function isDateTime(value: unknown): boolean {
  return typeof value === "string" && DATE_TIME.test(value) && !Number.isNaN(Date.parse(value));
}

export function binnedProblem(binned: unknown): string | null {
  if (!isPlainObject(binned)) return "binned is not an object";
  if (binned["bin"] !== "trash" && binned["bin"] !== "archive") return "binned.bin is not trash or archive";
  if (typeof binned["from"] !== "string" || !CARD_ID.test(binned["from"])) return "binned.from is not a card id";
  const index = binned["index"];
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return "binned.index is not an integer >= 0";
  if (!isDateTime(binned["at"])) return "binned.at is not a date-time";
  const extra = Object.keys(binned).find((k) => !["bin", "from", "index", "at"].includes(k));
  return extra === undefined ? null : `binned.${extra} is not allowed`;
}

export function tileProblem(tile: unknown): string | null {
  if (!isPlainObject(tile)) return "tile is not an object";
  const axis = (n: unknown): boolean => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 6;
  if (!axis(tile["cols"]) || !axis(tile["rows"])) return "tile.cols and tile.rows must be integers 1-6";
  const extra = Object.keys(tile).find((k) => k !== "cols" && k !== "rows");
  return extra === undefined ? null : `tile.${extra} is not allowed`;
}

export function capabilitiesProblem(capabilities: unknown): string | null {
  if (!isPlainObject(capabilities)) return "capabilities is not an object";
  const bad = Object.entries(capabilities).find(([k, v]) => !CAPABILITY_KEYS.includes(k) || typeof v !== "boolean");
  return bad === undefined ? null : `capabilities.${bad[0]} is not a known boolean capability`;
}

function titleProblem(title: unknown): string | null {
  return typeof title === "string" && chars(title) <= MAX_TITLE ? null : `title must be a string of at most ${MAX_TITLE} characters`;
}

function typeProblem(type: unknown): string | null {
  return typeof type === "string" && type !== "" && chars(type) <= MAX_TYPE ? null : `type must be a string of 1 to ${MAX_TYPE} characters`;
}

export function orderKeyValid(key: unknown): key is string {
  return typeof key === "string" && ORDER_KEY.test(key) && key.length <= MAX_ORDER_KEY;
}

/** 413 when `data` is over maxCardDataBytes as UTF-8 JSON. */
export function checkDataSize(data: unknown, cardId: string): void {
  if (data === undefined) return;
  if (Buffer.byteLength(JSON.stringify(data), "utf8") <= DOCUMENT_LIMITS.maxCardDataBytes) return;
  throw new TreeProblem(413, "payload-too-large", "Card data too large", {
    detail: `maxCardDataBytes is ${DOCUMENT_LIMITS.maxCardDataBytes}`,
    cardId,
  });
}

const LIVE_REQUIRED = ["parentId", "orderKey", "type", "title", "autoTitle", "data"];

/**
 * Why `r` is not a contract CardWrite (members present are well typed; a live record has every
 * required member), as [pointer, detail], else null.
 */
export function recordProblem(r: unknown): [string, string] | null {
  if (!isPlainObject(r)) return ["", "not an object"];
  if (typeof r["id"] !== "string" || !CARD_ID.test(r["id"])) return ["/id", "invalid id"];
  if (r["deleted"] !== undefined && typeof r["deleted"] !== "boolean") return ["/deleted", "deleted must be a boolean"];
  if (r["deleted"] !== true) {
    const missing = LIVE_REQUIRED.find((k) => !(k in r));
    if (missing !== undefined) return [`/${missing}`, `${missing} is required`];
  }
  if ("parentId" in r && r["parentId"] !== null && (typeof r["parentId"] !== "string" || !CARD_ID.test(r["parentId"]))) {
    return ["/parentId", "invalid parentId"];
  }
  if ("orderKey" in r && !orderKeyValid(r["orderKey"])) return ["/orderKey", "invalid orderKey"];
  if ("type" in r) {
    const bad = typeProblem(r["type"]);
    if (bad !== null) return ["/type", bad];
  }
  if ("title" in r) {
    const bad = titleProblem(r["title"]);
    if (bad !== null) return ["/title", bad];
  }
  if ("autoTitle" in r && typeof r["autoTitle"] !== "boolean") return ["/autoTitle", "autoTitle must be a boolean"];
  if ("data" in r && r["data"] === null) return ["/data", "data cannot be null"];
  const checks: [string, (v: unknown) => string | null][] = [
    ["capabilities", capabilitiesProblem],
    ["tile", tileProblem],
    ["binned", binnedProblem],
  ];
  for (const [key, check] of checks) {
    if (r[key] === undefined) continue;
    const bad = check(r[key]);
    if (bad !== null) return [`/${key}`, bad];
  }
  return null;
}

/** The content of a validated live record or node (unknown members dropped). */
export function contentOf(fields: Record<string, unknown>, parentId: string | null, orderKey: string): CardContent {
  const content: CardContent = {
    parentId,
    orderKey,
    type: fields["type"] as string,
    title: fields["title"] as string,
    autoTitle: fields["autoTitle"] as boolean,
    data: fields["data"],
    capabilities: (fields["capabilities"] as Record<string, boolean> | undefined) ?? {},
  };
  if (fields["tile"] !== undefined) content.tile = fields["tile"] as CardContent["tile"];
  if (fields["binned"] !== undefined) content.binned = fields["binned"] as CardContent["binned"];
  return content;
}

/** JSON with sorted object keys: equality that ignores member order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  }
  return value;
}

export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Whether writing `content` over `row` would change nothing. */
export function sameContent(row: CardContent, content: CardContent): boolean {
  return (
    row.parentId === content.parentId &&
    row.orderKey === content.orderKey &&
    row.type === content.type &&
    row.title === content.title &&
    row.autoTitle === content.autoTitle &&
    sameJson(row.data, content.data) &&
    sameJson(row.capabilities, content.capabilities) &&
    sameJson(row.tile ?? null, content.tile ?? null) &&
    sameJson(row.binned ?? null, content.binned ?? null)
  );
}

/** The contract CardRecord of a live row. No `*By` stamps: the server has no identities yet. */
export function cardRecord(row: CardRow): Record<string, unknown> {
  return {
    id: row.id,
    parentId: row.parentId,
    orderKey: row.orderKey,
    type: row.type,
    title: row.title,
    autoTitle: row.autoTitle,
    data: row.data,
    capabilities: row.capabilities,
    ...(row.tile === undefined ? {} : { tile: row.tile }),
    ...(row.binned === undefined ? {} : { binned: row.binned }),
    rev: row.rev,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The contract CardRecord of a tombstone: id, rev, updatedAt, deleted. */
export function tombstoneRecord(row: TombstoneRow): Record<string, unknown> {
  return { id: row.id, rev: row.rev, updatedAt: row.deletedAt, deleted: true };
}

/** Byte order of ASCII strings (order keys and ids are ASCII). */
function compareBytes(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareSiblings(a: CardRow, b: CardRow): number {
  return compareBytes(a.orderKey, b.orderKey) || compareBytes(a.id, b.id);
}

/* ------------------------------------------------------------------ document (L0) */

/**
 * The first problem of a document body as a 400, or null. A card id used twice is 409
 * id-conflict; card data over maxCardDataBytes is 413.
 */
export function documentProblem(body: unknown): FieldError | null {
  if (!isPlainObject(body)) return { pointer: "", detail: "body must be a JSON object" };
  const tree = body["tree"];
  if (!isPlainObject(tree)) return { pointer: "/tree", detail: "tree must be an object" };
  if (tree["id"] !== ROOT_ID) return { pointer: "/tree/id", detail: "the root card's id must be root" };
  if (body["ui"] !== undefined && !isPlainObject(body["ui"])) return { pointer: "/ui", detail: "ui must be an object" };
  const seen = new Set<string>();
  const check = (node: unknown, pointer: string): FieldError | null => {
    if (!isPlainObject(node)) return { pointer, detail: "not an object" };
    const id = node["id"];
    if (typeof id !== "string" || !CARD_ID.test(id)) return { pointer: `${pointer}/id`, detail: "invalid id" };
    if (pointer !== "/tree" && id === ROOT_ID) return { pointer: `${pointer}/id`, detail: "only the root has id root" };
    if (seen.has(id)) {
      throw new TreeProblem(409, "id-conflict", "Card id used twice", { cardId: id, detail: `${pointer}/id repeats ${id}` });
    }
    seen.add(id);
    const title = titleProblem(node["title"]);
    if (title !== null) return { pointer: `${pointer}/title`, detail: title };
    if (typeof node["autoTitle"] !== "boolean") return { pointer: `${pointer}/autoTitle`, detail: "autoTitle must be a boolean" };
    const type = typeProblem(node["type"]);
    if (type !== null) return { pointer: `${pointer}/type`, detail: type };
    if (!("data" in node) || node["data"] === null) return { pointer: `${pointer}/data`, detail: "data is required" };
    checkDataSize(node["data"], id);
    const checks: [string, (v: unknown) => string | null][] = [
      ["capabilities", capabilitiesProblem],
      ["tile", tileProblem],
      ["binned", binnedProblem],
    ];
    for (const [key, fn] of checks) {
      if (node[key] === undefined) continue;
      const bad = fn(node[key]);
      if (bad !== null) return { pointer: `${pointer}/${key}`, detail: bad };
    }
    const children = node["children"];
    if (!Array.isArray(children)) return { pointer: `${pointer}/children`, detail: "children is not an array" };
    for (let i = 0; i < children.length; i++) {
      const bad = check(children[i], `${pointer}/children/${String(i)}`);
      if (bad !== null) return bad;
    }
    return null;
  };
  return check(tree, "/tree");
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Fixed-width key for the i-th sibling of a document PUT: sorts as the index, ends in `V`. */
export function indexKey(i: number): string {
  let digits = "";
  for (let n = i, k = 0; k < 4; k++, n = Math.floor(n / 62)) digits = (DIGITS[n % 62] ?? "0") + digits;
  return `${digits}V`;
}

/**
 * Writes a validated document tree as the card rows: each node in sibling order (index order
 * keys), only the cards whose content changed get a new rev; live cards missing from the tree
 * become tombstones. Node meta stamps are not taken over: the server stamps every write.
 * (confirm: the contract lets a document node carry its own stamps; this server has no identities
 * and keeps its own times.)
 * The type rules (placement.ts) apply as on a push: a card that is new, changed in type or under
 * another parent must be of a known type (400 validation-failed) and fit its new parent (409
 * type-not-accepted); in the trash, at any depth, the parent is not checked. A card that stays
 * where it is keeps its place. Capability flags are not checked here. (confirm, OQ-66)
 */
export async function replaceTree(tx: WorkspaceTx, tree: Record<string, unknown>): Promise<void> {
  const existing = new Map((await tx.listCards()).map((card) => [card.id, card]));
  const kept = new Set<string>();
  interface Parent { id: string; type: string; binned: boolean }
  const walk = async (node: Record<string, unknown>, parent: Parent | null, index: number, pointer: string): Promise<void> => {
    const id = node["id"] as string;
    const type = node["type"] as string;
    const parentId = parent?.id ?? null;
    kept.add(id);
    const content = contentOf(node, parentId, parentId === null ? ROOT_ORDER_KEY : indexKey(index));
    const prior = existing.get(id);
    if (prior === undefined || prior.type !== type) checkKnownType(type, `${pointer}/type`);
    const arrives = prior === undefined || prior.type !== type || prior.parentId !== parentId;
    if (parent !== null && !parent.binned && arrives) checkTypePlacement(parent, type, id);
    if (prior === undefined || !sameContent(prior, content)) await tx.writeCard(id, content);
    const children = node["children"] as Record<string, unknown>[];
    const binned = (parent?.binned ?? false) || type === "trash";
    for (let i = 0; i < children.length; i++) {
      await walk(children[i] as Record<string, unknown>, { id, type, binned }, i, `${pointer}/children/${String(i)}`);
    }
  };
  await walk(tree, null, 0, "/tree");
  for (const id of existing.keys()) if (!kept.has(id)) await tx.tombstoneCard(id);
}

/** The nested WorkspaceDocument tree of the live cards (contract CardNode), null without a root. */
export function documentTree(cards: readonly CardRow[]): Record<string, unknown> | null {
  const byParent = new Map<string, CardRow[]>();
  let root: CardRow | undefined;
  for (const card of cards) {
    if (card.parentId === null) {
      if (card.id === ROOT_ID) root = card;
      continue;
    }
    const siblings = byParent.get(card.parentId) ?? [];
    siblings.push(card);
    byParent.set(card.parentId, siblings);
  }
  if (root === undefined) return null;
  const build = (card: CardRow): Record<string, unknown> => {
    const children = (byParent.get(card.id) ?? []).sort(compareSiblings).map(build);
    return {
      id: card.id,
      title: card.title,
      autoTitle: card.autoTitle,
      type: card.type,
      data: card.data,
      capabilities: card.capabilities,
      ...(card.tile === undefined ? {} : { tile: card.tile }),
      ...(card.binned === undefined ? {} : { binned: card.binned }),
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      children,
    };
  };
  return build(root);
}

/* ------------------------------------------------------------------ placement */

/** A record capability: missing keys are true. */
export function can(card: CardRow | null | undefined, key: string): boolean {
  return card?.capabilities[key] !== false;
}

/** Whether `id` lies inside a trash card (below one, at any depth). */
async function inTrash(tx: WorkspaceTx, id: string): Promise<boolean> {
  const seen = new Set<string>();
  let at = (await tx.getCard(id))?.parentId ?? null;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const card = await tx.getCard(at);
    if (card === null) return false;
    if (card.type === "trash") return true;
    at = card.parentId;
  }
  return false;
}

/** 400 validation-failed for a card type the server does not know (placement.ts). */
export function checkKnownType(type: string, pointer = "/type"): void {
  if (!isKnownType(type)) throw invalid(pointer, `unknown card type ${type}`);
}

/**
 * The type rule of a card of `type` arriving under `parent` (placement.ts): 409
 * type-not-accepted when the parent's type does not take it or its type does not allow the parent.
 */
export function checkTypePlacement(parent: Pick<CardRow, "type">, type: string, cardId: string): void {
  const problem = typePlacementProblem(parent.type, type);
  if (problem !== null) throw new TreeProblem(409, "type-not-accepted", problem.title, { detail: problem.detail, cardId });
}

/** The record flag rules of `existing` (null for a create) going to `parent` at `orderKey`. */
async function capabilityRules(tx: WorkspaceTx, existing: CardRow | null, parent: CardRow, orderKey: string): Promise<void> {
  const from = existing?.parentId == null ? null : await tx.getCard(existing.parentId);
  if (existing !== null && from?.type !== "trash") {
    const reorder = existing.parentId === parent.id;
    if (reorder && existing.orderKey === orderKey) return;
    if (!can(existing, "canMove")) throw new TreeProblem(409, "card-immovable", "Card cannot be moved", { cardId: existing.id });
    if (!can(from, "canMoveChildren")) {
      throw new TreeProblem(409, "card-immovable", "The parent's cards cannot be moved", { cardId: existing.id });
    }
    if (reorder) return;
    if (!can(existing, "canMoveOut") || !can(from, "canMoveChildrenOut")) {
      throw new TreeProblem(409, "card-kept", "Card cannot leave its parent", { cardId: existing.id });
    }
  }
  if (!can(parent, "canAddChildren")) throw new TreeProblem(409, "parent-closed", "Parent takes no new cards", { cardId: parent.id });
}

/**
 * The placement rules of a create (`existing` null) or of `existing` going to `parent` at
 * `orderKey` (contract moveCard / createCard / syncPush): card-immovable, card-kept, parent-closed,
 * then type-not-accepted for a card that arrives under `parent` (a create, a move to another
 * parent, or a write that changes its type; `incoming` is the card's id and new type). A move into
 * or within the trash skips every rule; out of it (a restore), the leave checks.
 */
export async function checkPlacement(
  tx: WorkspaceTx,
  existing: CardRow | null,
  parent: CardRow,
  orderKey: string,
  incoming: { id: string; type: string },
): Promise<void> {
  if (parent.type === "trash" || (await inTrash(tx, parent.id))) return;
  await capabilityRules(tx, existing, parent, orderKey);
  const arrives = existing === null || existing.parentId !== parent.id || existing.type !== incoming.type;
  if (arrives) checkTypePlacement(parent, incoming.type, incoming.id);
}

/** The live parent of a write, or 409 parent-not-found. */
export async function parentOf(tx: WorkspaceTx, parentId: string): Promise<CardRow> {
  const parent = await tx.getCard(parentId);
  if (parent === null) throw new TreeProblem(409, "parent-not-found", "Parent not found", { cardId: parentId });
  return parent;
}

/** Tombstones `id` and its live subtree; the ids, `id` first. */
export async function deleteSubtree(tx: WorkspaceTx, card: CardRow): Promise<{ ids: string[]; rev: string }> {
  if (card.id === ROOT_ID) throw new TreeProblem(409, "root-immutable", "The root cannot be deleted");
  if (card.capabilities["canDelete"] === false) {
    throw new TreeProblem(409, "card-undeletable", "Card cannot be deleted", { cardId: card.id });
  }
  const ids = await tx.subtreeIds(card.id);
  let rev = "";
  for (const id of ids) {
    const tombstone = await tx.tombstoneCard(id);
    if (id === card.id) rev = tombstone.rev;
  }
  return { ids, rev };
}

/* ------------------------------------------------------------------ applyCardWrite (WS-02) */

/** A push mutation's record after shape validation (contract CardWrite). */
export type CardWrite = Record<string, unknown> & { id: string };

export type CardWriteResult =
  | { kind: "applied"; id: string; rev: string; alsoDeleted?: string[] }
  | { kind: "conflict"; current: Record<string, unknown> | null };

/**
 * Applies one full card record (sync push, conflictPolicy `client`): a create, an update, a move
 * (changed parentId / orderKey) or a delete (`deleted: true`, the whole subtree). `baseRev` must
 * be the stored rev (null for a create), else the result is a conflict with the stored record.
 * Throws TreeProblem for a rule the write breaks. Exported for WS-02 (specs/19 WS-01 LLD).
 */
export async function applyCardWrite(tx: WorkspaceTx, record: CardWrite, baseRev: string | null): Promise<CardWriteResult> {
  const id = record.id;
  const existing = await tx.getCard(id);
  const tombstone = existing === null ? await tx.getTombstone(id) : null;

  if (record["deleted"] === true) {
    if (existing === null) {
      // Deleting an unknown card leaves a tombstone; deleting a tombstone again is a no-op.
      const rev = tombstone === null ? (await tx.tombstoneCard(id)).rev : tombstone.rev;
      return { kind: "applied", id, rev };
    }
    if (baseRev !== existing.rev) return { kind: "conflict", current: cardRecord(existing) };
    const { ids, rev } = await deleteSubtree(tx, existing);
    return { kind: "applied", id, rev, alsoDeleted: ids.slice(1) };
  }

  checkDataSize(record["data"], id);
  const parentId = record["parentId"] as string | null;
  const content = contentOf(record, parentId, record["orderKey"] as string);
  if (tombstone !== null) return { kind: "conflict", current: tombstoneRecord(tombstone) };
  if (existing !== null && baseRev !== existing.rev) {
    if (baseRev === null && sameContent(existing, content)) return { kind: "applied", id, rev: existing.rev };
    return { kind: "conflict", current: cardRecord(existing) };
  }
  if (existing === null && baseRev !== null) return { kind: "conflict", current: null };
  // A card created with, or changed to, a type the server does not know (placement.ts).
  if (existing === null || existing.type !== content.type) checkKnownType(content.type, "/record/type");

  if (id === ROOT_ID) {
    if (parentId !== null) throw new TreeProblem(409, "root-immutable", "The root cannot be moved");
  } else {
    if (parentId === null) throw invalid("/record/parentId", "only the root has no parent");
    const parent = await parentOf(tx, parentId);
    if (existing !== null && existing.parentId !== parentId && (await tx.subtreeIds(id)).includes(parentId)) {
      throw new TreeProblem(409, "move-cycle", "Move would create a cycle", { cardId: id });
    }
    await checkPlacement(tx, existing, parent, content.orderKey, { id, type: content.type });
  }
  if (existing !== null && sameContent(existing, content)) return { kind: "applied", id, rev: existing.rev };
  const written = await tx.writeCard(id, content);
  return { kind: "applied", id, rev: written.rev };
}

