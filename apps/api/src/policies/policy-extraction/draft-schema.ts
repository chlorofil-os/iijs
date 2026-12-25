/**
 * POL-04 policy-extraction, the draft (specs/18 "## POL-04" LLD, behaviours 3 to 6).
 *
 * `modelSchema` is what the model is asked to return: each field the text as the document writes it, or null, and
 * the page it is on. Nothing else is asked; a member the model adds is stripped by the parse (Aadhaar, PAN, bank and
 * nominee details are never fields). `toDraft` then checks and normalises each field on its own: a value that does
 * not check, does not map, or carries an identifier is left out with a warning naming the field, never repaired.
 * Warnings name fields, never values. Every booking rule still runs in POL-02 when a person submits the draft.
 */
import { z } from "zod";
import { containsIdentifier } from "./masking.js";

const field = z.object({ value: z.string().nullable(), page: z.number().nullable() });

export const MODEL_FIELDS = [
  "insurer_name", "insurer_policy_number", "line_of_business", "policy_start_on", "policy_end_on", "issued_on",
  "net_premium_amount", "own_damage_premium_amount", "third_party_premium_amount",
  "cover_type", "vehicle_class", "fuel_type", "vehicle_registration_number", "vehicle_make", "vehicle_model",
  "policyholder_name", "policyholder_mobile",
] as const;
export type ModelField = (typeof MODEL_FIELDS)[number];

export const modelSchema = z.object(Object.fromEntries(MODEL_FIELDS.map((name) => [name, field])) as Record<ModelField, typeof field>);
export type ModelOutput = z.output<typeof modelSchema>;

export type Lob = "motor" | "health" | "non_motor";
export type CoverType = "comprehensive" | "liability_only" | "own_damage_only";

/** `confidence` is the model's own, 0 to 1 as a 2-dp string ("0.95"; never a JSON number, doc 06 §1); "0.00" when empty. */
export interface DraftField<T> {
  value?: T;
  confidence: string;
  source_page?: number;
}

const EMPTY = "0.00";

export interface BookingDraft {
  insurer_slug: DraftField<string>;
  insurer_policy_number: DraftField<string>;
  line_of_business: DraftField<Lob>;
  policy_start_on: DraftField<string>;
  policy_end_on: DraftField<string>;
  issued_on: DraftField<string>;
  net_premium_amount: DraftField<string>;
  own_damage_premium_amount: DraftField<string>;
  third_party_premium_amount: DraftField<string>;
  motor?: {
    cover_type: DraftField<CoverType>;
    vehicle_class_code: DraftField<string>;
    fuel_type: DraftField<string>;
    vehicle_registration_number: DraftField<string>;
    vehicle_make: DraftField<string>;
    vehicle_model: DraftField<string>;
  };
  policyholder: { full_name: DraftField<string>; mobile_number: DraftField<string> };
  warnings: string[];
}

// ---------------------------------------------------------------- normalisers: a value, or undefined

const word = (value: string): string => value.trim().toLowerCase().replace(/[\s_/-]+/g, " ");

const LINES: Readonly<Record<string, Lob>> = { motor: "motor", "private car": "motor", "two wheeler": "motor", "commercial vehicle": "motor", vehicle: "motor",
  health: "health", mediclaim: "health", "non motor": "non_motor", fire: "non_motor", travel: "non_motor", home: "non_motor" };
const COVERS: Readonly<Record<string, CoverType>> = { comprehensive: "comprehensive", package: "comprehensive", comp: "comprehensive", "package policy": "comprehensive",
  "liability only": "liability_only", "third party": "liability_only", "third party only": "liability_only", "tp only": "liability_only", satp: "liability_only", "act only": "liability_only",
  "own damage": "own_damage_only", "own damage only": "own_damage_only", "standalone own damage": "own_damage_only", saod: "own_damage_only", "od only": "own_damage_only" };
const CLASSES: Readonly<Record<string, string>> = { "private car": "private-car", car: "private-car", "private car package": "private-car", "four wheeler": "private-car",
  "two wheeler": "two-wheeler", "2 wheeler": "two-wheeler", "2w": "two-wheeler", motorcycle: "two-wheeler", scooter: "two-wheeler", "motor cycle": "two-wheeler",
  taxi: "pcv-taxi", "pcv taxi": "pcv-taxi", "three wheeler passenger": "pcv-three-wheeler", "pcv three wheeler": "pcv-three-wheeler", "auto rickshaw": "pcv-three-wheeler",
  bus: "pcv-bus", "pcv bus": "pcv-bus", "goods carrying vehicle": "gcv-four-wheeler", "gcv four wheeler": "gcv-four-wheeler", "gcv three wheeler": "gcv-three-wheeler",
  "three wheeler goods": "gcv-three-wheeler", "misc d": "misc-d", "miscellaneous": "misc-d" };
const CLASS_CODES: ReadonlySet<string> = new Set(Object.values(CLASSES).concat("two-wheeler-pcv"));
const FUELS: Readonly<Record<string, string>> = { petrol: "petrol", diesel: "diesel", cng: "cng_lpg", lpg: "cng_lpg", "cng lpg": "cng_lpg", "petrol cng": "cng_lpg",
  electric: "electric", ev: "electric", battery: "electric", "battery operated": "electric" };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function normaliseDate(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  let year: number, month: number, day: number;
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text))) [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[\s-]+([a-z]{3})[a-z]*[\s,-]+(\d{4})$/.exec(text)) && MONTHS.includes(match[2] ?? "")) {
    [day, month, year] = [Number(match[1]), MONTHS.indexOf(match[2] ?? "") + 1, Number(match[3])];
  } else return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || year < 1990 || year > 2100) return undefined;
  return `${String(year)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Rupees as a 2-dp string, by string operations only (never a float). */
export function normaliseAmount(value: string): string | undefined {
  const text = value.trim().replace(/^(?:₹|rs\.?|inr)\s*/i, "").replace(/\s*(?:\/-)?$/, "").replace(/,/g, "");
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return undefined;
  const rupees = (match[1] ?? "").replace(/^0+(?=\d)/, "");
  return `${rupees}.${(match[2] ?? "").padEnd(2, "0")}`;
}

const paise = (amount: string): bigint => BigInt(amount.replace(".", ""));

function policyNumber(value: string): string | undefined {
  const text = value.trim().toUpperCase();
  return text.length <= 100 && /^[A-Z0-9][A-Z0-9 ./_-]*$/.test(text) ? text : undefined;
}
function registration(value: string): string | undefined {
  const text = value.toUpperCase().replace(/[\s-]+/g, "");
  return /^(?:[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(text) ? text : undefined;
}
function name(value: string, max: number): string | undefined {
  const text = value.trim().replace(/\s+/g, " ");
  return text.length >= 1 && text.length <= max && /\p{L}/u.test(text) && !/\[/.test(text) ? text : undefined;
}
function mobile(value: string): string | undefined {
  const digits = value.replace(/[\s-]/g, "").replace(/^(?:\+?91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(digits) ? digits : undefined;
}
function vehicleClass(value: string): string | undefined {
  const text = value.trim().toLowerCase();
  return CLASS_CODES.has(text) ? text : CLASSES[word(value)];
}

// ---------------------------------------------------------------- the draft

export interface DraftContext {
  output: ModelOutput | null;
  confidence: Record<string, number>;
  pageCount: number;
  /** CAT-01: the slug of the insurer a name or alias names, or null. */
  insurerSlug: (name: string) => Promise<string | null>;
}

/** The draft from the model's output, each field checked on its own. `output` null: every field empty. */
export async function toDraft({ output, confidence, pageCount, insurerSlug }: DraftContext): Promise<BookingDraft> {
  const warnings: string[] = [];
  async function take<T>(source: ModelField, target: string, normalise: (value: string) => T | undefined | Promise<T | undefined>,
    failure = "the document's value could not be read as one"): Promise<DraftField<T>> {
    const raw = output?.[source];
    if (raw?.value === null || raw?.value === undefined || raw.value.trim() === "") return { confidence: EMPTY };
    if (containsIdentifier(raw.value)) {
      warnings.push(`${target}: left out, it held an identifier the booking does not need`);
      return { confidence: EMPTY };
    }
    const value = await normalise(raw.value);
    if (value === undefined) {
      warnings.push(`${target}: left out, ${failure}`);
      return { confidence: EMPTY };
    }
    const score = confidence[source] ?? confidence[`${source}.value`] ?? 0;
    const page = raw.page;
    return {
      value, confidence: Number.isFinite(score) && score >= 0 && score <= 1 ? score.toFixed(2) : EMPTY,
      ...(page !== null && Number.isInteger(page) && page >= 1 && page <= pageCount ? { source_page: page } : {}),
    };
  }

  const draft: BookingDraft = {
    insurer_slug: await take("insurer_name", "insurer_slug", async (value) => (await insurerSlug(value.trim())) ?? undefined,
      "the insurer is not in the catalogue"),
    insurer_policy_number: await take("insurer_policy_number", "insurer_policy_number", policyNumber),
    line_of_business: await take("line_of_business", "line_of_business", (value) => LINES[word(value)]),
    policy_start_on: await take("policy_start_on", "policy_start_on", normaliseDate),
    policy_end_on: await take("policy_end_on", "policy_end_on", normaliseDate),
    issued_on: await take("issued_on", "issued_on", normaliseDate),
    net_premium_amount: await take("net_premium_amount", "net_premium_amount", normaliseAmount),
    own_damage_premium_amount: await take("own_damage_premium_amount", "own_damage_premium_amount", normaliseAmount),
    third_party_premium_amount: await take("third_party_premium_amount", "third_party_premium_amount", normaliseAmount),
    policyholder: {
      full_name: await take("policyholder_name", "policyholder.full_name", (value) => name(value, 200)),
      mobile_number: await take("policyholder_mobile", "policyholder.mobile_number", mobile),
    },
    warnings,
  };
  const motor = {
    cover_type: await take("cover_type", "motor.cover_type", (value) => COVERS[word(value)] ?? (["comprehensive", "liability_only", "own_damage_only"].includes(value.trim()) ? value.trim() as CoverType : undefined)),
    vehicle_class_code: await take("vehicle_class", "motor.vehicle_class_code", vehicleClass),
    fuel_type: await take("fuel_type", "motor.fuel_type", (value) => FUELS[word(value)] ?? (value.trim() === "cng_lpg" ? "cng_lpg" : undefined)),
    vehicle_registration_number: await take("vehicle_registration_number", "motor.vehicle_registration_number", registration),
    vehicle_make: await take("vehicle_make", "motor.vehicle_make", (value) => name(value, 100)),
    vehicle_model: await take("vehicle_model", "motor.vehicle_model", (value) => name(value, 100)),
  };
  if (draft.line_of_business.value === "motor" || (draft.line_of_business.value === undefined && Object.values(motor).some((item) => item.value !== undefined))) draft.motor = motor;

  // Consistency hints only; the draft is never "fixed" (behaviour 6).
  const [od, tp, net] = [draft.own_damage_premium_amount.value, draft.third_party_premium_amount.value, draft.net_premium_amount.value];
  if (od !== undefined && tp !== undefined && net !== undefined && paise(od) + paise(tp) !== paise(net)) warnings.push("net_premium_amount: own damage plus third party is not the net premium");
  const [start, end] = [draft.policy_start_on.value, draft.policy_end_on.value];
  if (start !== undefined && end !== undefined && end <= start) warnings.push("policy_end_on: not after the start date");
  return draft;
}

/** How many fields of a draft hold a value (for logs and the audit row: a count, never a value). */
export function filledCount(draft: BookingDraft): number {
  const fields: DraftField<unknown>[] = [draft.insurer_slug, draft.insurer_policy_number, draft.line_of_business, draft.policy_start_on, draft.policy_end_on, draft.issued_on,
    draft.net_premium_amount, draft.own_damage_premium_amount, draft.third_party_premium_amount, draft.policyholder.full_name, draft.policyholder.mobile_number,
    ...(draft.motor === undefined ? [] : Object.values(draft.motor))];
  return fields.filter((item) => item.value !== undefined).length;
}
