// CC-08 result: the catalogue of line codes (specs/15 "## CC-08"; doc 03 §4, §8).
// Codes are the premium line codes the card's tax rules and the guideline's disclosure rules name
// (doc 05 §4: `^[a-z][a-z0-9_.]*$`); the seed runner stores `basic_tp` as `basic_third_party` and `cng_tp` as
// `cng_third_party`, so those are the codes here. Labels are English defaults, keys for the client's `strings`.
import type { Section } from "../domain/index.js";

export interface LineCodeEntry {
  readonly label: string;
  readonly section: Section;
}

const entries = {
  // Own damage, in pipeline order.
  basic_od: { label: "Basic Own Damage", section: "OD" },
  voluntary_deductible: { label: "Voluntary Deductible Discount", section: "OD" },
  bus_passenger_load: { label: "Passenger Seating Loading", section: "OD" },
  imt47: { label: "IMT 47 Mobile Cranes / Construction Equipment", section: "OD" },
  cng_own_damage: { label: "CNG/LPG Kit (Own Damage)", section: "OD" },
  accessories: { label: "Electrical / Electronic Accessories", section: "OD" },
  gvw_surcharge: { label: "Gross Vehicle Weight Surcharge", section: "OD" },
  imt23: { label: "IMT 23 Cover for Lamps, Tyres and Tubes", section: "OD" },
  ncb: { label: "No Claim Bonus", section: "OD" },
  commercial_discount: { label: "Discount", section: "OD" },
  addon_zero_dep: { label: "Zero Depreciation", section: "OD" },
  addon_engine_protector: { label: "Engine Protector", section: "OD" },
  addon_consumable: { label: "Consumables", section: "OD" },
  addon_rti: { label: "Return to Invoice", section: "OD" },
  addon_towing_rsa: { label: "Towing / Roadside Assistance", section: "OD" },
  addon_ncb_protect: { label: "NCB Protection", section: "OD" },
  addon_ev_battery_protect: { label: "EV Battery Protection", section: "OD" },
  // Liability, in the fixed order of the tp_items step.
  basic_third_party: { label: "Basic Third Party Liability", section: "TP" },
  cng_third_party: { label: "CNG/LPG Kit (Third Party)", section: "TP" },
  imt46: { label: "IMT 46 Passengers (Hearse / Ambulance)", section: "TP" },
  imt34: { label: "IMT 34 Use for Commercial and Private Purposes", section: "TP" },
  imt44: { label: "IMT 44 Indemnity to Hirer", section: "TP" },
  cpa: { label: "Compulsory PA Cover for Owner-Driver", section: "TP" },
  pillion_personal_accident: { label: "PA Cover for Pillion Rider", section: "TP" },
  passenger_cover: { label: "Passenger Cover", section: "TP" },
  legal_liability_employees: { label: "Legal Liability to Employees", section: "TP" },
  paid_driver: { label: "Legal Liability to Paid Driver (IMT 28)", section: "TP" },
  geo_extension: { label: "Geographical Extension (IMT 1)", section: "TP" },
  // Below the sections.
  loading: { label: "Loading", section: "OTHER" },
  round_off: { label: "Rounding adjustment", section: "OTHER" },
} as const satisfies Record<string, LineCodeEntry>;

export type LineCode = keyof typeof entries;

/** code → default label and section. Frozen. */
export const LINE_CODES: Readonly<Record<LineCode, LineCodeEntry>> = Object.freeze(entries);

export const ROUND_OFF: LineCode = "round_off";

/**
 * The `disclosure_section` of the `round_off` line. The adjustment applies to the payable total (net + GST),
 * not to a premium section, so it is in no guideline section and no `disclosure_sections` total.
 */
export const PAYABLE_SECTION = "payable";

/** The line code of an add-on (`addon_<code>`). */
export function addonLineCode(addonCode: string): LineCode {
  const code = `addon_${addonCode}`;
  if (!isLineCode(code)) throw new RangeError(`addonLineCode: not an add-on: ${JSON.stringify(addonCode)}`);
  return code;
}

export function isLineCode(code: string): code is LineCode {
  return Object.prototype.hasOwnProperty.call(LINE_CODES, code);
}
