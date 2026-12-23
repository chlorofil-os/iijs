// WEB-05 quoting: the class schema the calculator form is drawn from (doc 07 §1; CC-05). With a
// tariff bundle it is the schema `GET /vehicle-classes/{slug}/schema` serves: the capability as
// narrowed by the guideline in force, with the card's option lists (and the insurer's override
// rows). Without one (no tariff reachable) it is the code's capability with empty lists, so the
// form still renders and the calculator says why there is no figure.
// (confirm: the form is built from the bundle on the device instead of fetching the schema
// endpoint, so it works offline and matches the engine that prices it.)
import {
  capabilityView,
  type ClassSchema,
  effectiveCapability,
  getCapability,
  type OptionLists,
  optionsFor,
  type TariffBundle,
  toClassSchema,
  type VehicleClass,
} from "@calc-v2/calc-core";
import type { FieldChoice } from "../../../schema-form";
import { bandChoicesByField } from "./bands";

export interface ClassForm {
  readonly schema: ClassSchema;
  /** Undefined without a bundle: nothing to validate against. */
  readonly lists?: OptionLists;
  /** The band fields as labelled ranges of the rate card (empty without a bundle). */
  readonly choices: Readonly<Record<string, readonly FieldChoice[]>>;
}

const NO_LISTS: OptionLists = {
  ncbPercents: [],
  loadingPercents: [],
  discountPercentRange: { min: "0", max: "100" },
  voluntaryDeductibles: [],
  passengerCoverAmounts: [],
};

const memo = new Map<string, ClassForm>();

/** The form of `cls` on `bundle` (memoised by class, card, guideline and override checksums). */
export function classFormFor(cls: VehicleClass, bundle: TariffBundle | undefined): ClassForm {
  const key = [
    cls,
    bundle?.rateCard.checksum ?? "-",
    bundle?.guideline.checksum ?? "-",
    bundle?.insurerOverride?.checksum ?? "-",
    bundle?.ncbTransferEnabled === true,
  ].join("|");
  const held = memo.get(key);
  if (held !== undefined) return held;
  let form: ClassForm;
  if (bundle === undefined) {
    form = { schema: toClassSchema(getCapability(cls), NO_LISTS), choices: {} };
  } else {
    const capability = effectiveCapability(cls, capabilityView(bundle.guideline));
    const lists = optionsFor(bundle, cls);
    form = { schema: toClassSchema(capability, lists), lists, choices: bandChoicesByField(bundle, cls) };
  }
  if (memo.size > 64) memo.clear();
  memo.set(key, form);
  return form;
}
