/**
 * WEB-07 desk (specs/19 "## WEB-07"): the `statement` card type, a partner's commission statement for a period. It lives on
 * the partner's `desk` (WEB-08 operations registers `desk` and `policy-ref`, which this unit's statement and pinned policies
 * sit beside). Ids and cached totals only; never copied; deleting it deletes nothing on the server.
 */
import type { CardTypeDef } from "@chlorofil-os/core";
import { registerType } from "../../host";
import { t } from "../../strings";
import { statementActions } from "./actions";
import { defaultStatementData, isStatementData, STATEMENT_TYPE, type StatementData } from "./data";
import { describeStatement, summarizeStatement } from "./summarize";

export { STATEMENT_TYPE, type StatementData } from "./data";

export const statementType: CardTypeDef<StatementData> = {
  type: STATEMENT_TYPE,
  label: t("card.statement"),
  icon: { name: "receipt" },
  defaultData: defaultStatementData,
  isValid: isStatementData,
  acceptsChildren: false,
  allowedParents: ["desk"],
  summarize: (data) => summarizeStatement(data),
  describe: describeStatement,
  suggestTitle: () => t("card.statement"),
  actions: statementActions,
  controls: { copy: "never" },
  views: {
    thumbnail: () => import("./view").then((m) => m.statementThumbnail),
    full: () => import("./view").then((m) => m.statementFull),
  },
};

let registered = false;

/** Call before `mountApp`. */
export function registerStatementType(): void {
  if (registered) return;
  registerType(statementType);
  registered = true;
}
