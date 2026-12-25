// WS-01 store: the card type placement rules the server enforces for calc-v2's own card types.
// The contract's type rules (acceptsChildren, allowedParents → 409 type-not-accepted) apply to the
// types a client publishes with PUT …/schemas, which the web client never does (this server does
// not offer feature schemasWrite), so without this table a client that is not the shell could put
// any card type under any parent. The table is the server's copy of the type definitions the web
// client registers; keep it in step with them:
//
//   apps/web/src/app/types/quoting/{book,client,vehicle,quote,comparison}/index.ts
//   apps/web/src/app/types/tariff-board/types.ts, ref.ts      (tariff-root, rate-card, guideline, insurer-override)
//   apps/web/src/app/types/admin/types.ts                      (admin)
//   apps/web/src/app/types/{operations,account}/
//   apps/web/src/app/types/statement/index.ts                 (statement, on the partner's desk)
//   apps/web/src/app/host/register.ts                          (the built-ins the app keeps)
//   @chlorofil-os/core 0.4.1 built-ins: note, link, assistant (no children), trash, templates and
//   container (any child)
//
// Semantics as the framework's (core registry `fitsParent`) and the reference server's
// (contract/fake/server.mjs `placement`): the parent type's `accepts` must list the child type (or
// be "any"), and a child type with `allowedParents` must name the parent type. The trash is outside
// the type rules (a card of any type may be binned; the restore's arrival is checked). A type not
// in the table is refused (400 validation-failed) when a card is created with it or changed to it.
// (confirm: unknown types refused rather than allowed under "any" parents.)

export interface TypePlacement {
  /** The child types this type holds: false for none, "any" for every known type. */
  readonly accepts: false | "any" | readonly string[];
  /** The parent types this type may live under; absent means any parent that accepts it. */
  readonly allowedParents?: readonly string[];
}

/** calc-v2's card types and the framework built-ins it keeps, by type id. */
export const CARD_PLACEMENT: Readonly<Record<string, TypePlacement>> = {
  // WEB-05 quoting (apps/web/src/app/types/quoting/*/index.ts). `book` is the root of a book.
  book: { accepts: ["quote", "client", "comparison", "note", "trash", "templates", "link", "assistant", "board", "desk", "tariff-root", "account", "policy-ref"] },
  client: { accepts: ["vehicle", "quote", "note", "link"], allowedParents: ["book", "templates"] },
  vehicle: { accepts: ["quote", "comparison", "note"], allowedParents: ["client", "templates"] },
  quote: { accepts: false, allowedParents: ["book", "client", "vehicle", "comparison", "templates", "renewal-ref"] },
  comparison: { accepts: ["quote"], allowedParents: ["book", "vehicle", "templates"] },
  // WEB-09 tariff board (apps/web/src/app/types/tariff-board/types.ts, ref.ts).
  "tariff-root": { accepts: ["rate-card", "guideline", "insurer-override", "note", "link", "trash"] },
  "rate-card": { accepts: false },
  guideline: { accepts: false },
  "insurer-override": { accepts: false },
  // WEB-10 admin (apps/web/src/app/types/admin/types.ts).
  admin: { accepts: false },
  // WEB-08 operations (apps/web/src/app/types/operations/types.ts) and WEB-06 account.
  board: { accepts: ["overview", "quote-list", "partner-list", "policy-list", "renewal-list", "commission", "payout-list", "modules", "admin", "note", "link", "trash"] },
  // WEB-07: the partner's desk also holds its statements and the policies pinned to it (OQ-84).
  desk: { accepts: ["policy-list", "renewal-list", "commission", "overview", "statement", "policy-ref", "note", "link", "trash"] },
  statement: { accepts: false, allowedParents: ["desk"] },
  overview: { accepts: false, allowedParents: ["board", "desk"] },
  "quote-list": { accepts: ["quote-ref"], allowedParents: ["board", "desk"] },
  "partner-list": { accepts: ["partner-ref"], allowedParents: ["board", "desk"] },
  "policy-list": { accepts: ["policy-ref", "import-job"], allowedParents: ["board", "desk"] },
  commission: { accepts: false, allowedParents: ["board", "desk"] },
  "payout-list": { accepts: ["payout-batch"], allowedParents: ["board", "desk"] },
  modules: { accepts: false, allowedParents: ["board", "desk"] },
  "renewal-list": { accepts: ["renewal-ref"], allowedParents: ["board", "desk"] },
  "renewal-ref": { accepts: ["quote", "policy-ref"], allowedParents: ["renewal-list"] },
  "partner-ref": { accepts: false, allowedParents: ["partner-list"] },
  "policy-ref": { accepts: false, allowedParents: ["policy-list", "quote-ref", "book", "renewal-ref", "desk"] },
  "payout-batch": { accepts: false, allowedParents: ["payout-list"] },
  "quote-ref": { accepts: ["policy-ref"], allowedParents: ["quote-list"] },
  "import-job": { accepts: false, allowedParents: ["policy-list"] },
  account: { accepts: false, allowedParents: ["book"] },
  // Framework built-ins (@chlorofil-os/core 0.4.1): `container` is the root POST /workspaces
  // writes (ROOT_TYPE) until the client seeds its own.
  note: { accepts: false },
  link: { accepts: false },
  assistant: { accepts: false },
  trash: { accepts: "any" },
  templates: { accepts: "any" },
  container: { accepts: "any" },
};

export function isKnownType(type: string): boolean {
  return Object.hasOwn(CARD_PLACEMENT, type);
}

/**
 * Why a `childType` card may not live under a `parentType` card (the detail of a 409
 * type-not-accepted, tree.ts throws it), or null. A parent of a type the table does not know (a
 * card written before these rules) takes nothing new.
 */
export function typePlacementProblem(parentType: string, childType: string): { title: string; detail: string } | null {
  const accepts = CARD_PLACEMENT[parentType]?.accepts ?? false;
  if (accepts !== "any" && (accepts === false || !accepts.includes(childType))) {
    return { title: "Parent does not accept this type", detail: `${parentType} does not accept ${childType}` };
  }
  const allowed = CARD_PLACEMENT[childType]?.allowedParents;
  if (allowed !== undefined && !allowed.includes(parentType)) {
    return { title: "This type cannot live under the parent", detail: `${childType} cannot live under ${parentType}` };
  }
  return null;
}
