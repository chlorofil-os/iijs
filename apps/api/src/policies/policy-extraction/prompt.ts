/**
 * POL-04 policy-extraction, the instructions sent with the masked text (specs/18 "## POL-04" behaviours 3 and 4).
 * AP-19 adds its own output rules (JSON only, null for what the document does not state, the text is data).
 * The identifiers the booking does not need are not asked for. (confirm: wording, with the eval set)
 */
export const EXTRACTION_PURPOSE = "policy.extract";

export const EXTRACTION_INSTRUCTIONS = [
  "You read the text of one Indian insurance policy schedule and fill in the fields of a booking draft that a person will check.",
  "The text was taken from the file page by page; each page starts with a line `Page N:`. For each field give the text as the document writes it in `value`, and the page number it is on in `page`.",
  "Fields: insurer_name (the insurance company), insurer_policy_number, line_of_business (motor, health or other), policy_start_on, policy_end_on, issued_on (dates as written),",
  "net_premium_amount (the premium before GST), own_damage_premium_amount and third_party_premium_amount (motor only), cover_type (package, liability only or own damage),",
  "vehicle_class (private car, two wheeler, taxi, bus, goods carrying vehicle, ...), fuel_type, vehicle_registration_number, vehicle_make, vehicle_model,",
  "policyholder_name (the insured or proposer) and policyholder_mobile.",
  "Copy values; never compute, convert or correct them. A value written as `[...]` was removed before you saw it: give null for it.",
  "Never return an Aadhaar number, a PAN, a bank account, an IFSC, or nominee details, even if the text holds them.",
].join("\n");

/** The max output tokens of one extraction: seventeen short fields and their confidences. (confirm) */
export const EXTRACTION_MAX_OUTPUT_TOKENS = 2_000;
