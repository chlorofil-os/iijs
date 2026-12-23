// WEB-12 assistant-ui evals (specs/19 "## WEB-12" behaviour 8; doc 13 §9 "Eval set: NL→fields
// cases written from the golden vectors"): what an agent might type for each golden vector of
// doc 10 §2, and the quote fields the assistant should set from it through `card.quote.setInput`
// before it calls `card.quote.calculate`. The figures stay the engine's: a case names inputs only,
// never a premium (behaviour 3). The values are those of packages/calc-core/test/vectors/G*.json.
// (confirm: the specs give no utterances; these are written for the vectors. A nested input
// (`passenger_cover.count`) is one field path, as `setInput` names its paths.)
import type { JsonValue } from "@chlorofil-os/core";

export interface EvalCase {
  readonly id: string;
  /** The golden vector of doc 10 §2 the case is written from. */
  readonly vector: "G1" | "G2" | "G3" | "G4";
  /** What the agent types. */
  readonly utterance: string;
  /** Field path (as `card.quote.setInput` takes it) → the value it should be set to. Amounts are decimal strings. */
  readonly fields: Readonly<Record<string, JsonValue>>;
}

export const EVAL_CASES: readonly EvalCase[] = [
  {
    id: "E-G1",
    vector: "G1",
    utterance:
      "Comprehensive quote for a passenger auto rickshaw, up to 6 seats, zone C, not electric, two years old, " +
      "sum insured 1 lakh, NCB 25%, with IMT 23, cover for 3 passengers and legal liability for 1 employee",
    fields: {
      vehicle_class: "pcv-three-wheeler",
      policy_variant: "comprehensive",
      "inputs.zone": "C",
      "inputs.fuel": "non-ev",
      "inputs.vehicle_age": 2,
      "inputs.subclass": "upto6",
      "inputs.insured_value": "100000",
      "inputs.ncb_pct": 25,
      "inputs.imt23": true,
      "inputs.passenger_cover.count": 3,
      "inputs.ll_employees": 1,
    },
  },
  {
    id: "E-G2",
    vector: "G2",
    utterance: "Private car, comprehensive, zone A, petrol, cc band 2, three years old, IDV 5 lakh, NCB 25, no add-ons",
    fields: {
      vehicle_class: "private-car",
      policy_variant: "comprehensive",
      "inputs.zone": "A",
      "inputs.fuel": "non-ev",
      "inputs.vehicle_age": 3,
      "inputs.cc_band": 2,
      "inputs.insured_value": "500000",
      "inputs.ncb_pct": 25,
    },
  },
  {
    id: "E-G3",
    vector: "G3",
    utterance:
      "Goods carrier truck, private carrier, comprehensive, zone B, diesel, 2 years old, GVW 15,000 kg, " +
      "sum insured 8 lakh, NCB 20%",
    fields: {
      vehicle_class: "gcv-four-wheeler",
      policy_variant: "comprehensive",
      "inputs.zone": "B",
      "inputs.fuel": "non-ev",
      "inputs.vehicle_age": 2,
      "inputs.subclass": "private",
      "inputs.gvw_kg": 15000,
      "inputs.insured_value": "800000",
      "inputs.ncb_pct": 20,
    },
  },
  {
    id: "E-G4",
    vector: "G4",
    utterance: "Third-party only for a private goods carrier, 15 tonnes GVW, diesel, two years old",
    fields: {
      vehicle_class: "gcv-four-wheeler",
      policy_variant: "liability_only",
      "inputs.fuel": "non-ev",
      "inputs.vehicle_age": 2,
      "inputs.subclass": "private",
      "inputs.gvw_kg": 15000,
    },
  },
];
