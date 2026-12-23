// WEB-05 quoting: the `book` card has no actions of its own (doc 13 §5: "—"); its children are
// added with the shell's Plus or the buttons of its view.
import type { CardActionDef } from "@chlorofil-os/core";
import type { BookData } from "./data";

export const bookActions: Readonly<Record<string, CardActionDef<BookData>>> = {};
