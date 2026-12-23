// WEB-09 tariff-board: the full view of `tariff-root`: the board's cards in the shell's grid and
// buttons that add a rate card, a guideline or an insurer override (created as drafts in their own
// full views).
import { type FullContext, isRefusal } from "@chlorofil-os/core";
import { fromReact, useShellMount } from "@chlorofil-os/react";
import { useState } from "react";
import { t } from "../../strings";
import { GUIDELINE_TYPE, INSURER_OVERRIDE_TYPE, RATE_CARD_TYPE, type TariffRootData } from "../../types/tariff-board/data";
import { Button } from "../common";

function RootView({ ctx }: { ctx: FullContext<TariffRootData> }) {
  const grid = useShellMount(ctx.mountChildGrid);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const add = (type: string) => {
    const result = ctx.addChild(type);
    if (isRefusal(result)) setRefused(result.reason);
    else {
      setRefused(undefined);
      ctx.navigate(result);
    }
  };
  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <p className="text-sm text-muted-foreground">{ctx.summary.text}</p>
      {ctx.readOnly ? null : (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => add(RATE_CARD_TYPE)}>
            {t("tariff.root.addRateCard")}
          </Button>
          <Button onClick={() => add(GUIDELINE_TYPE)}>{t("tariff.root.addGuideline")}</Button>
          <Button onClick={() => add(INSURER_OVERRIDE_TYPE)}>{t("tariff.root.addOverride")}</Button>
        </div>
      )}
      {refused === undefined ? null : (
        <p role="alert" className="text-sm text-destructive">
          {refused}
        </p>
      )}
      <div ref={grid} className="min-h-0 flex-1" />
    </div>
  );
}

export default fromReact(RootView);
