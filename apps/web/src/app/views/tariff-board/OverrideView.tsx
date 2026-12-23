// WEB-09 tariff-board (specs/19 "## WEB-09"): the insurer-override full view (override rows, validate against the guideline, publish).
import type { FullContext } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { type InsurerOverrideData } from "../../types/tariff-board/data";
import { type AnyTariffData, TariffDocView } from "./TariffDocView";

function OverrideView({ ctx }: { ctx: FullContext<InsurerOverrideData> }) {
  return <TariffDocView ctx={ctx as unknown as FullContext<AnyTariffData>} kind="insurer-override" />;
}

export default fromReact(OverrideView);
