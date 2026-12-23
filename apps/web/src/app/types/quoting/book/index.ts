// WEB-05 quoting: the `book` card type, the root of a quoting workspace (doc 13 §5; WEB-01
// ROOT_TYPE). Plus creates a quote directly (`defaultChildType: "quote"`); clients are optional.
import { ASSISTANT_TYPE, type CardTypeDef, LINK_TYPE, TEMPLATES_TYPE, TRASH_TYPE } from "@chlorofil-os/core";
import { NOTE_TYPE } from "@chlorofil-os/react";
import { ROOT_TYPE, t } from "../../../host";
import { CLIENT_TYPE } from "../client";
import { COMPARISON_TYPE } from "../comparison";
import { QUOTE_TYPE } from "../quote";
import { bookActions } from "./actions";
import { type BookData, defaultBookData, isBookData } from "./data";
import { POLICY_TYPE } from "../access";
import { summarizeBook } from "./summarize";

export type { BookData } from "./data";

/** Cards of other units that a person's workspace holds beside the quotes: by id, because those units use this one. */
const HELD_ELSEWHERE = ["board", "desk", "tariff-root", "account", POLICY_TYPE] as const;

export const bookType: CardTypeDef<BookData> = {
  type: ROOT_TYPE,
  label: t("book.label"),
  icon: { name: "book-open" },
  defaultData: defaultBookData,
  isValid: isBookData,
  /**
   * `client`, `quote`, `comparison`, `note`, `trash` (specs/19 WEB-05 behaviour 1), plus the
   * built-in `templates` (doc 13 §5 "New from template"), `link` and the seeded `assistant` (WEB-01
   * seed) (confirm: the last three are not in the WEB-05 list).
   */
  acceptsChildren: [QUOTE_TYPE, CLIENT_TYPE, COMPARISON_TYPE, NOTE_TYPE, TRASH_TYPE, TEMPLATES_TYPE, LINK_TYPE, ASSISTANT_TYPE, ...HELD_ELSEWHERE],
  defaultChildType: QUOTE_TYPE,
  summarize: (_data, children) => summarizeBook(children),
  rollupFacts: ["quotes.count"],
  actions: bookActions,
  describe: () => "The agent's book: quotes, clients with their vehicles, and insurer comparisons.",
  views: {
    thumbnail: () => import("./view").then((m) => m.bookThumbnail),
    full: () => import("./view").then((m) => m.bookFull),
  },
};
