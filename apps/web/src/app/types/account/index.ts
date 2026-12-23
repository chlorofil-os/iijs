/** WEB-06: the card of a person's own sign-in methods and sessions, with signing out. It holds no data. */
import { type CardTypeDef, isPlainObject } from "@chlorofil-os/core";
import { registerType } from "../../host";
import { t } from "../../strings";

export const ACCOUNT_TYPE = "account";
type Empty = Readonly<Record<string, unknown>>;
let registered = false;

const accountType: CardTypeDef<Empty> = {
  type: ACCOUNT_TYPE, label: t("card.account"), icon: { name: "circle-user" }, defaultData: () => ({}), isValid: (data): data is Empty => isPlainObject(data), acceptsChildren: false, allowedParents: ["book"], maxPerParent: 1,
  summarize: () => ({ text: t("card.account.text") }), describe: () => t("card.account.text"), suggestTitle: () => t("card.account"), controls: { copy: "never", delete: "never" },
  views: { thumbnail: () => import("../../views/account/Thumbnail"), full: () => import("../../views/account/AccountView") },
};

/** Call before `mountApp`. */
export function registerAccountType(): void {
  if (registered) return;
  registerType(accountType);
  registered = true;
}
