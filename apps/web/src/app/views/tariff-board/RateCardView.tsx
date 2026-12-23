// WEB-09 tariff-board (specs/19 "## WEB-09"): the rate-card full view (import, validate, diff, publish).
import type { FullContext } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { type RateCardData } from "../../types/tariff-board/data";
import { type AnyTariffData, TariffDocView } from "./TariffDocView";

function RateCardView({ ctx }: { ctx: FullContext<RateCardData> }) {
  return <TariffDocView ctx={ctx as unknown as FullContext<AnyTariffData>} kind="rate-card" />;
}

export default fromReact(RateCardView);
