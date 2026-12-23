// WEB-09 tariff-board (specs/19 "## WEB-09"): the guideline full view (override and disclosure rules, validate, publish).
import type { FullContext } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { type GuidelineData } from "../../types/tariff-board/data";
import { type AnyTariffData, TariffDocView } from "./TariffDocView";

function GuidelineView({ ctx }: { ctx: FullContext<GuidelineData> }) {
  return <TariffDocView ctx={ctx as unknown as FullContext<AnyTariffData>} kind="guideline" />;
}

export default fromReact(GuidelineView);
