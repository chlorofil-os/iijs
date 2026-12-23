// WEB-05 quoting: the `client` card type (doc 13 §5): accepts vehicles, quotes, notes and links.
import type { CardTypeDef } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { clientActions } from "./actions";
import { CLIENT_TYPE, type ClientData, defaultClientData, isClientData } from "./data";
import { suggestClientTitle, summarizeClient } from "./summarize";

export { CLIENT_TYPE, type ClientData } from "./data";

export const clientType: CardTypeDef<ClientData> = {
  type: CLIENT_TYPE,
  label: t("client.label"),
  icon: { name: "user" },
  defaultData: defaultClientData,
  isValid: isClientData,
  acceptsChildren: ["vehicle", "quote", "note", "link"],
  defaultChildType: "quote",
  allowedParents: ["book", "templates"],
  summarize: (_data, children) => summarizeClient(children),
  rollupFacts: ["quotes.count"],
  suggestTitle: suggestClientTitle,
  actions: clientActions,
  // No contact detail in the model-readable text.
  describe: () => "A client of the book; its vehicles and quotes are under it.",
  views: {
    thumbnail: () => import("./view").then((m) => m.clientThumbnail),
    full: () => import("./view").then((m) => m.clientFull),
  },
};
