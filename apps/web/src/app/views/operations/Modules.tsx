/** The module switches of an installation (ENT-01): what else goes off is shown before a switch is thrown. */
import { useState } from "react";
import { t, tf } from "../../strings";
import { Button, Chip, DataTable, Loading, ProblemBanner, useAction, useLoad } from "../common";
import { changeModule, getModules } from "./api";
import { forgetSession } from "./session";
import { ReasonForm, word } from "./parts";

const MODULES = ["calculator", "quotations", "partners", "policies", "commissions", "payouts", "renewals", "reporting"] as const;
type Module = (typeof MODULES)[number];

export function Modules() {
  const [state, reload] = useLoad((signal) => getModules(signal), "modules");
  const [change, setChange] = useState<{ name: Module; on: boolean; affected: readonly string[] } | undefined>();
  const action = useAction();
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <ProblemBanner error={state.error} />;
  const { revision, configured } = state.data;
  const ask = async (name: Module, on: boolean) => {
    const preview = await action.run(() => changeModule(revision, name, on, "Preview", true));
    if (preview !== undefined) setChange({ name, on, affected: (preview.affected ?? []).filter((other) => other !== name) });
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("modules.intro")}</p>
      <ProblemBanner error={action.error} />
      <DataTable<Module> rows={MODULES} rowKey={(name) => name} empty="" columns={[
        { key: "name", label: t("console.tab.modules"), render: (name) => word("module", name) },
        { key: "state", label: t("partners.status"), render: (name) => <Chip label={t(configured.includes(name) ? "modules.on" : "modules.off")} tone={configured.includes(name) ? "success" : "neutral"} /> },
        { key: "action", label: t("common.actions"), render: (name) => (
          <Button variant="ghost" disabled={action.pending} onClick={() => void ask(name, !configured.includes(name))}>{t(configured.includes(name) ? "modules.switchOff" : "modules.switchOn")}</Button>
        ) },
      ]} />
      {change === undefined ? null : (
        <ReasonForm title={word("module", change.name)} confirm={t(change.on ? "modules.switchOn" : "modules.switchOff")} onClose={() => setChange(undefined)}
          {...(change.affected.length === 0 ? {} : { body: tf("modules.affected", { names: change.affected.map((name) => word("module", name)).join(", ") }) })}
          work={async (reason) => {
            await changeModule(revision, change.name, change.on, reason, false);
            forgetSession();
            reload();
          }} />
      )}
    </div>
  );
}
