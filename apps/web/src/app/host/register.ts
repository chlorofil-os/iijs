// WEB-01 host (specs/19 "## WEB-01" behaviour 5; doc 13 §5): the type registry. The app's card
// types (WEB-05, 07, 08, 09, 12) register here before the mount; the host adds the built-in types
// the app keeps. The framework's own registry holds them all.
import { type CardTypeDef, getCardType, registerCardType } from "@chlorofil-os/core";
import { assistantType, containerType, linkType, NOTE_TYPE, noteType, templatesType, trashType } from "@chlorofil-os/react";
import { t } from "../strings";

/**
 * The type of a workspace's root.
 * (confirm: the framework takes one `rootType` per mount and discards a stored workspace whose
 * root is of another type, while doc 13 C-5 has one workspace per role (`book`, `desk`, `board`).
 * P0 mounts a `book`.)
 */
export const ROOT_TYPE = "book";

/**
 * Registers an app card type. Throws, as the framework does, on a duplicate or invalid type id
 * and on an invalid definition. Call it before `mountApp`.
 */
export function registerType<D>(def: CardTypeDef<D>): void {
  registerCardType(def);
}

let hostTypesRegistered = false;

/**
 * Registers, once, the built-in types the app keeps (`note`, `link`, `trash`, `templates`,
 * `assistant`; `container`, `app` and the others are dropped) and makes sure the root type exists.
 *
 * (confirm: `book` is WEB-05's type (P2), but P0 already mounts a seeded `book`. Until a unit has
 * registered `book`, the root is the framework's container under that type id, with the domain
 * label, notes as what Plus adds, and no "n cards" summary text. Its empty-state text is the
 * framework's.)
 */
export function registerHostTypes(): void {
  if (hostTypesRegistered) return;
  registerCardType(noteType);
  registerCardType(linkType);
  registerCardType(trashType);
  registerCardType(templatesType);
  registerCardType(assistantType);
  if (getCardType(ROOT_TYPE) === undefined) {
    const book: typeof containerType = {
      ...containerType,
      type: ROOT_TYPE,
      label: t("book.label"),
      defaultChildType: NOTE_TYPE,
      summarize: (data, children, env) => {
        const { text: _text, ...rest } = containerType.summarize(data, children, env);
        return rest;
      },
    };
    registerCardType(book);
  }
  hostTypesRegistered = true;
}
