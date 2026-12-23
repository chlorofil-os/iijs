// WEB-09 tariff-board (specs/19 "## WEB-09"): the public interface: the tariff types and their
// registration with the host (WEB-01 `registerType`), done once before the mount.
import { registerType } from "../../host";
import { guidelineType, insurerOverrideType, rateCardType, tariffRootType } from "./types";

export {
  GUIDELINE_TYPE,
  type GuidelineData,
  INSURER_OVERRIDE_TYPE,
  type InsurerOverrideData,
  RATE_CARD_TYPE,
  type RateCardData,
  TARIFF_ROOT_TYPE,
  type TariffRootData,
} from "./data";
export { guidelineType, insurerOverrideType, rateCardType, tariffRootType } from "./types";

let registered = false;

/** Registers `tariff-root`, `rate-card`, `guideline` and `insurer-override`. Call before `mountApp`. */
export function registerTariffBoardTypes(): void {
  if (registered) return;
  registerType(rateCardType());
  registerType(guidelineType());
  registerType(insurerOverrideType());
  registerType(tariffRootType());
  registered = true;
}
