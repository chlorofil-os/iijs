/** POL-03 the mapping of an insurer's file to a booking: headers and words by a table, never by a guess. */
import type { z } from "zod";
import { bookingSchema } from "../booking/index.js";

export interface RowError {
  row: number;
  field: string;
  message: string;
}

const HEADERS: Readonly<Record<string, readonly string[]>> = {
  partner_code: ["partner code", "partner", "agent code"], insurer: ["insurer", "insurance company", "company"], insurer_policy_number: ["policy number", "policy no", "policy no."], line_of_business: ["line of business", "lob"],
  product: ["product"], net_premium_amount: ["net premium", "premium"], payment_type: ["payment type"], policy_start_on: ["start date", "risk start date", "policy start"], policy_end_on: ["end date", "risk end date", "policy end"],
  issued_on: ["issue date", "issued on"], sum_insured_amount: ["sum insured", "idv"], full_name: ["insured name", "customer name", "name"], mobile_number: ["mobile", "mobile number"], email_address: ["email", "e-mail"],
  vehicle_class_code: ["vehicle class", "vehicle type", "class"], cover_type: ["cover", "plan", "policy type"], fuel_type: ["fuel", "fuel type"], vehicle_registration_number: ["vehicle number", "registration number", "vehicle no", "registration no"],
  vehicle_make: ["make"], vehicle_model: ["model"], seat_count: ["seats", "seating capacity"], engine_capacity_cc: ["cc", "engine cc", "engine capacity"], own_damage_premium_amount: ["od premium", "own damage premium", "od"],
  third_party_premium_amount: ["tp premium", "third party premium", "tp"],
};
export const REQUIRED_COLUMNS = ["partner_code", "insurer", "insurer_policy_number", "net_premium_amount", "policy_start_on", "policy_end_on", "full_name", "mobile_number"] as const;
export const TEMPLATE_HEADERS: readonly string[] = Object.values(HEADERS).map(([first]) => first ?? "");

const CLASSES: Readonly<Record<string, readonly [string, string?]>> = {
  "two-wheeler": ["two-wheeler"], "private-2w": ["two-wheeler"], "2w": ["two-wheeler"], "two wheeler": ["two-wheeler"], "two-wheeler-pcv": ["two-wheeler-pcv"], "pcv-2w": ["two-wheeler-pcv"], "private-car": ["private-car"], "private car": ["private-car"],
  car: ["private-car"], "pcv-taxi": ["pcv-taxi"], taxi: ["pcv-taxi"], "pcv-three-wheeler": ["pcv-three-wheeler"], "pcv-3w": ["pcv-three-wheeler"], pcv3w: ["pcv-three-wheeler"], "pcv-bus": ["pcv-bus"], bus: ["pcv-bus"], "school-bus": ["pcv-bus", "school"],
  "gcv-three-wheeler": ["gcv-three-wheeler"], "gcv-3w": ["gcv-three-wheeler"], gcv3w: ["gcv-three-wheeler"], "gcv-four-wheeler": ["gcv-four-wheeler"], "gcv-4w": ["gcv-four-wheeler"], gcv: ["gcv-four-wheeler"], "misc-d": ["misc-d"], misd: ["misc-d"],
};
const COVERS: Readonly<Record<string, string>> = { comprehensive: "comprehensive", comp: "comprehensive", package: "comprehensive", liability_only: "liability_only", "liability only": "liability_only", satp: "liability_only", tp: "liability_only",
  own_damage_only: "own_damage_only", saod: "own_damage_only" };
const FUELS: Readonly<Record<string, string>> = { petrol: "petrol", diesel: "diesel", cng: "cng_lpg", lpg: "cng_lpg", "cng/lpg": "cng_lpg", cng_lpg: "cng_lpg", electric: "electric", ev: "electric" };
const LINES: Readonly<Record<string, string>> = { "": "motor", motor: "motor", health: "health", non_motor: "non_motor", "non motor": "non_motor", "non-motor": "non_motor" };

/** The column of the file for each field. A header the table does not know is reported, since its values would be lost. */
export function mapHeaders(headers: readonly string[]): { columns: Map<string, string>; unknown: string[]; missing: string[] } {
  const columns = new Map<string, string>();
  const unknown: string[] = [];
  for (const header of headers) {
    const word = header.trim().toLowerCase().replace(/\s+/g, " ");
    const field = Object.entries(HEADERS).find(([key, words]) => key === word || words.includes(word))?.[0];
    if (field === undefined || columns.has(field)) unknown.push(header);
    else columns.set(field, header);
  }
  return { columns, unknown, missing: REQUIRED_COLUMNS.filter((field) => !columns.has(field)) };
}

const amount = (text: string): string => {
  const value = text.replace(/[,\s₹]/g, "");
  return /^\d+$/.test(value) ? `${value}.00` : /^\d+\.\d$/.test(value) ? `${value}0` : value;
};
const date = (text: string): string => {
  const indian = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  return indian === null ? text.slice(0, 10) : `${indian[3] ?? ""}-${(indian[2] ?? "").padStart(2, "0")}-${(indian[1] ?? "").padStart(2, "0")}`;
};

export interface MappedRow {
  partnerCode: string;
  insurer: string;
  booking: Omit<z.output<typeof bookingSchema>, "insurer_id" | "partner_id">;
}

/** One row as a booking, or every reason it is not one. Partner and insurer stay words: they are looked up by the job. */
export function mapRow(row: number, cells: Readonly<Record<string, string>>, columns: ReadonlyMap<string, string>): { ok: true; value: MappedRow } | { ok: false; errors: RowError[] } {
  const get = (field: string): string => (cells[columns.get(field) ?? ""] ?? "").trim();
  const errors: RowError[] = [];
  const word = <V>(field: string, table: Readonly<Record<string, V>>): V | undefined => {
    const key = get(field).toLowerCase();
    if (Object.hasOwn(table, key)) return table[key];
    errors.push({ row, field, message: key === "" ? "Missing" : `Unknown value "${get(field)}"` });
    return undefined;
  };
  const optional = (field: string, convert: (text: string) => string = (text) => text) => (get(field) === "" ? {} : { [field]: convert(get(field)) });
  const line = word("line_of_business", LINES);
  let motor: Record<string, unknown> | undefined;
  if (line === "motor") {
    const vehicle = word("vehicle_class_code", CLASSES);
    const cover = word("cover_type", COVERS);
    motor = { vehicle_class_code: vehicle?.[0], ...(vehicle?.[1] === undefined ? {} : { vehicle_subtype: vehicle[1] }), cover_type: cover, fuel_type: word("fuel_type", FUELS), vehicle_registration_number: get("vehicle_registration_number"),
      vehicle_make: get("vehicle_make"), vehicle_model: get("vehicle_model"), seat_count: /^\d+$/.test(get("seat_count")) ? Number(get("seat_count")) : undefined,
      ...(get("engine_capacity_cc") === "" ? {} : { engine_capacity_cc: Number(get("engine_capacity_cc")) }),
      own_damage_premium_amount: cover === "liability_only" && get("own_damage_premium_amount") === "" ? "0.00" : amount(get("own_damage_premium_amount")),
      third_party_premium_amount: cover === "own_damage_only" && get("third_party_premium_amount") === "" ? "0.00" : amount(get("third_party_premium_amount")) };
  }
  for (const field of ["partner_code", "insurer"]) if (get(field) === "") errors.push({ row, field, message: "Missing" });
  const parsed = bookingSchema.omit({ insurer_id: true, partner_id: true }).safeParse({
    insurer_policy_number: get("insurer_policy_number"), line_of_business: line, net_premium_amount: amount(get("net_premium_amount")), policy_start_on: date(get("policy_start_on")), policy_end_on: date(get("policy_end_on")),
    ...optional("product"), ...optional("payment_type"), ...optional("issued_on", date), ...optional("sum_insured_amount", amount),
    policyholder: { full_name: get("full_name"), mobile_number: get("mobile_number").replace(/[\s-]/g, "").replace(/^(\+91|91(?=\d{10}$)|0)/, ""), ...optional("email_address") }, ...(motor === undefined ? {} : { motor }),
  });
  if (!parsed.success) {
    const named = new Set(errors.map((error) => error.field));
    for (const issue of parsed.error.issues) {
      const field = String(issue.path.at(-1) ?? "row");
      if (!named.has(field)) errors.push({ row, field, message: issue.message });
    }
  }
  return errors.length > 0 || !parsed.success ? { ok: false, errors } : { ok: true, value: { partnerCode: get("partner_code"), insurer: get("insurer"), booking: parsed.data } };
}
