// CAT-01 catalog, the lookup sets (specs/17 "## CAT-01" behaviour 6; doc 06 §3): served from
// calc-core and code constants, not from tables. NCB and loading options come from the published
// card's parameters when a card is passed (the route asks TAR-04 through a function AP-00
// injects, so this unit does not import TAR-04); otherwise from reference-lists.md §8.
import { allCapabilities, optionListsOf } from "@calc-v2/calc-core";
import type { RateCard } from "@calc-v2/calc-core";
import { DOCUMENT_TYPES } from "../../platform/documents/index.js";
import { DEFAULT_OPTION_LISTS } from "./schema-endpoint.js";

export const LOOKUP_SETS = ["zones", "fuels", "ncb-options", "loading-options", "cover-types", "document-types", "states"] as const;
export type LookupSet = (typeof LOOKUP_SETS)[number];

export function isLookupSet(value: unknown): value is LookupSet {
  return typeof value === "string" && (LOOKUP_SETS as readonly string[]).includes(value);
}

/** The sets whose values come from the rate card in force. */
export function needsCard(set: LookupSet): boolean {
  return set === "ncb-options" || set === "loading-options";
}

/** reference-lists.md §2: calculator variants, the booking package codes and their labels. */
const COVER_TYPES = Object.freeze([
  { code: "comprehensive", label: "Comprehensive Package", booking_label: "COMP" },
  { code: "liability_only", label: "Liability Only", booking_label: "SATP" },
  { code: "own_damage_only", label: "Stand-alone Own Damage", booking_label: "SAOD" },
]);

/**
 * States and union territories with the 2-digit GST state code (doc 04 §10; reference-lists.md
 * §10 "a code constant seeded from the official GST state code list"). Code 25 (Daman and Diu)
 * is folded into 26 since the 2020 merger; 28 is the pre-2014 Andhra Pradesh code, kept for old
 * registrations. (confirm: the list is not enumerated in the specs)
 */
const STATES = Object.freeze([
  { gst_state_code: "01", short_code: "JK", name: "Jammu and Kashmir" },
  { gst_state_code: "02", short_code: "HP", name: "Himachal Pradesh" },
  { gst_state_code: "03", short_code: "PB", name: "Punjab" },
  { gst_state_code: "04", short_code: "CH", name: "Chandigarh" },
  { gst_state_code: "05", short_code: "UK", name: "Uttarakhand" },
  { gst_state_code: "06", short_code: "HR", name: "Haryana" },
  { gst_state_code: "07", short_code: "DL", name: "Delhi" },
  { gst_state_code: "08", short_code: "RJ", name: "Rajasthan" },
  { gst_state_code: "09", short_code: "UP", name: "Uttar Pradesh" },
  { gst_state_code: "10", short_code: "BR", name: "Bihar" },
  { gst_state_code: "11", short_code: "SK", name: "Sikkim" },
  { gst_state_code: "12", short_code: "AR", name: "Arunachal Pradesh" },
  { gst_state_code: "13", short_code: "NL", name: "Nagaland" },
  { gst_state_code: "14", short_code: "MN", name: "Manipur" },
  { gst_state_code: "15", short_code: "MZ", name: "Mizoram" },
  { gst_state_code: "16", short_code: "TR", name: "Tripura" },
  { gst_state_code: "17", short_code: "ML", name: "Meghalaya" },
  { gst_state_code: "18", short_code: "AS", name: "Assam" },
  { gst_state_code: "19", short_code: "WB", name: "West Bengal" },
  { gst_state_code: "20", short_code: "JH", name: "Jharkhand" },
  { gst_state_code: "21", short_code: "OD", name: "Odisha" },
  { gst_state_code: "22", short_code: "CG", name: "Chhattisgarh" },
  { gst_state_code: "23", short_code: "MP", name: "Madhya Pradesh" },
  { gst_state_code: "24", short_code: "GJ", name: "Gujarat" },
  { gst_state_code: "26", short_code: "DN", name: "Dadra and Nagar Haveli and Daman and Diu" },
  { gst_state_code: "27", short_code: "MH", name: "Maharashtra" },
  { gst_state_code: "28", short_code: "AP", name: "Andhra Pradesh (before 2014)" },
  { gst_state_code: "29", short_code: "KA", name: "Karnataka" },
  { gst_state_code: "30", short_code: "GA", name: "Goa" },
  { gst_state_code: "31", short_code: "LD", name: "Lakshadweep" },
  { gst_state_code: "32", short_code: "KL", name: "Kerala" },
  { gst_state_code: "33", short_code: "TN", name: "Tamil Nadu" },
  { gst_state_code: "34", short_code: "PY", name: "Puducherry" },
  { gst_state_code: "35", short_code: "AN", name: "Andaman and Nicobar Islands" },
  { gst_state_code: "36", short_code: "TS", name: "Telangana" },
  { gst_state_code: "37", short_code: "AD", name: "Andhra Pradesh" },
  { gst_state_code: "38", short_code: "LA", name: "Ladakh" },
  { gst_state_code: "97", short_code: "OT", name: "Other Territory" },
]);

/**
 * The values of one set. Zones and fuels are per class from the CC-05 capabilities; NCB and
 * loading options per class from `card` (CC-10 `optionListsOf`), or the reference lists without
 * a card. The wire shape is `{vehicle_class, values}` per class for the class-dependent sets.
 * (confirm: the specs give the value sets but no wire shape)
 */
export function getLookup(set: LookupSet, card?: RateCard): unknown {
  switch (set) {
    case "zones":
      return allCapabilities().map((c) => ({ vehicle_class: c.cls, values: [...c.zones] }));
    case "fuels":
      return allCapabilities().map((c) => ({ vehicle_class: c.cls, values: [...c.fuels] }));
    case "ncb-options":
      return allCapabilities().map((c) => ({
        vehicle_class: c.cls,
        values: card === undefined ? [...DEFAULT_OPTION_LISTS.ncbPercents] : optionListsOf(card, c.cls).ncbPercents,
      }));
    case "loading-options":
      return allCapabilities().map((c) => ({
        vehicle_class: c.cls,
        values: card === undefined ? [...DEFAULT_OPTION_LISTS.loadingPercents] : optionListsOf(card, c.cls).loadingPercents,
      }));
    case "cover-types":
      return COVER_TYPES.map((c) => ({ ...c }));
    case "document-types":
      return [
        ...DOCUMENT_TYPES.partner.map((code) => ({ owner_kind: "partner", code })),
        ...DOCUMENT_TYPES.policy.map((code) => ({ owner_kind: "policy", code })),
      ];
    case "states":
      return STATES.map((s) => ({ ...s }));
  }
}
