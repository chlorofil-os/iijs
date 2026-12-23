// WEB-09 tariff-board (specs/19 "## WEB-09"; doc 13 §5): the definitions of `rate-card` (TAR-01;
// full view: import, validate, diff, publish), `guideline` (TAR-02) and `insurer-override` (TAR-03;
// both in the rate-card view pattern, behaviour 5) and `tariff-root`, which holds them.
// (confirm: specs/19 lists the files as `types/{tariff-root,rate-card}/` and `views/tariff/`; they
// are one folder `tariff-board` under each, so the unit is one unit for the boundary lint of
// specs/14 §7.)
import { type CardTypeDef, isPlainObject, LINK_TYPE, TRASH_TYPE } from "@chlorofil-os/core";
import { NOTE_TYPE } from "@chlorofil-os/react";
import { t, tf } from "../../strings";
import {
  GUIDELINE_TYPE,
  type GuidelineData,
  INSURER_OVERRIDE_TYPE,
  type InsurerOverrideData,
  RATE_CARD_TYPE,
  type RateCardData,
  TARIFF_ROOT_TYPE,
  type TariffRootData,
} from "./data";
import { refTypeDef } from "./ref";

const thumbnail = () => import("../../views/tariff-board/RefThumbnail");

export function rateCardType(): CardTypeDef<RateCardData> {
  return refTypeDef({
    type: RATE_CARD_TYPE,
    idKey: "rateCardId",
    label: t("tariff.rateCard.label"),
    icon: "table",
    refreshTitle: "Refresh rate card",
    full: () => import("../../views/tariff-board/RateCardView"),
    thumbnail,
  });
}

export function guidelineType(): CardTypeDef<GuidelineData> {
  return refTypeDef({
    type: GUIDELINE_TYPE,
    idKey: "guidelineId",
    label: t("tariff.guideline.label"),
    icon: "scale",
    refreshTitle: "Refresh guideline",
    full: () => import("../../views/tariff-board/GuidelineView"),
    thumbnail,
  });
}

export function insurerOverrideType(): CardTypeDef<InsurerOverrideData> {
  return refTypeDef({
    type: INSURER_OVERRIDE_TYPE,
    idKey: "insurerOverrideId",
    label: t("tariff.override.label"),
    icon: "building-2",
    refreshTitle: "Refresh insurer override",
    full: () => import("../../views/tariff-board/OverrideView"),
    thumbnail,
  });
}

const TARIFF_TYPES: readonly string[] = [RATE_CARD_TYPE, GUIDELINE_TYPE, INSURER_OVERRIDE_TYPE];

export function tariffRootType(): CardTypeDef<TariffRootData> {
  return {
    type: TARIFF_ROOT_TYPE,
    label: t("tariff.root.label"),
    icon: { name: "landmark" },
    defaultData: () => ({}),
    isValid: (data: unknown): data is TariffRootData => isPlainObject(data),
    // (confirm: doc 13 §5 lists the three tariff types; note, link and trash as the other roots have.)
    acceptsChildren: [...TARIFF_TYPES, NOTE_TYPE, LINK_TYPE, TRASH_TYPE],
    defaultChildType: RATE_CARD_TYPE,
    summarize: (_data, children) => {
      const cards = children.filter((c) => TARIFF_TYPES.includes(c.meta.type));
      const drafts = cards.filter((c) => c.summary.facts?.["status"] === "draft").length;
      const waiting = cards.filter((c) => c.summary.facts?.["status"] === "validated").length;
      return {
        text: tf("tariff.root.summary", { n: cards.length }),
        metrics: [
          { label: t("tariff.phase.draft"), value: drafts },
          { label: t("tariff.phase.validated"), value: waiting },
        ],
        ...(waiting > 0 ? { badge: { value: waiting, tone: "info" as const } } : {}),
      };
    },
    suggestTitle: () => t("tariff.root.label"),
    maxPerParent: 1,
    controls: { copy: "never", delete: "never" },
    describe: () => "The tariff board: rate cards, regulatory guidelines and insurer overrides.",
    views: {
      thumbnail: () => import("../../views/tariff-board/RootThumbnail"),
      full: () => import("../../views/tariff-board/RootView"),
    },
  };
}
