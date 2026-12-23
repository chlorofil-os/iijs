/** QUO-03: the print snapshot of a stored quote. Nothing is recalculated: every figure is as saved. */
import type { Db } from "../../platform/db/index.js";
import { formatRupees } from "../../platform/pdf/index.js";
import type { QuoteSnapshot } from "../../platform/pdf/index.js";
import type { AppConfigSettings } from "../../platform/settings/index.js";
import { getInsurer, listVehicleClasses } from "../../catalog/catalog/index.js";
import { rateCardCode } from "../../tariff/rate-cards/index.js";
import { findQuoteSubject, type QuoteRecord } from "../quotes/index.js";

const COVER_LABELS: Readonly<Record<string, string>> = {
  comprehensive: "Comprehensive Package",
  liability_only: "Liability Only",
  own_damage_only: "Stand-alone Own Damage",
};

const DISCLAIMER = "This quotation is based on the details given and the rates in force on the quote date. The premium on the policy can change if the no-claim bonus, insured value or covers change.";

const IST_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });

/** The India calendar date of an instant. */
export function istDate(at: string | Date): string {
  return IST_DATE.format(new Date(at));
}

/** `days` calendar days after an ISO date. */
export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

export async function vehicleClassLabel(tx: Db, code: string): Promise<string> {
  return (await listVehicleClasses(tx)).find((entry) => entry.code === code)?.label ?? code;
}

function insuredBlock(inputs: Record<string, unknown>, subject: Awaited<ReturnType<typeof findQuoteSubject>>, vehicleClass: string) {
  const text = (value: unknown): string | undefined =>
    typeof value === "string" || typeof value === "number" ? String(value) : undefined;
  const passengers = inputs["passenger_cover"] as { count?: unknown } | null | undefined;
  const insuredValue = text(inputs["insured_value"]);
  const weight = text(inputs["gvw_kg"]);
  const rows: [string, string | undefined][] = [
    ["Name of insured", subject?.insured_name ?? undefined],
    ["Registration no.", subject?.vehicle_registration_number ?? undefined],
    ["Vehicle class", vehicleClass],
    ["Zone", text(inputs["zone"])],
    ["Gross vehicle weight", weight === undefined ? undefined : `${weight} kg`],
    ["Passengers", text(passengers?.count)],
    ["Insured declared value", insuredValue === undefined ? undefined : formatRupees(insuredValue)],
  ];
  return rows.flatMap(([label, value]) => (value === undefined || value === "" ? [] : [{ label, value }]));
}

/** `readLogo` gives an insurer's logo as a data URL. `verificationUrl` is the page the QR code opens, absent while QR verification is off. */
export interface PrintOptions {
  brand: AppConfigSettings;
  validUntil: string;
  verificationUrl?: string;
  readLogo: (objectKey: string) => Promise<string | undefined>;
}

export async function printSnapshot(tx: Db, quote: QuoteRecord, { brand, validUntil, verificationUrl, readLogo }: PrintOptions): Promise<QuoteSnapshot> {
  const stored = quote.calculation_inputs as { inputs?: Record<string, unknown> };
  const vehicleClass = await vehicleClassLabel(tx, quote.vehicle_class_code);
  const insurer = quote.insurer_id === null ? undefined : await getInsurer(tx, quote.insurer_id);
  const logo = insurer === undefined || insurer.logoObjectKey === null ? undefined : await readLogo(insurer.logoObjectKey);
  const rateCard = await rateCardCode(tx, quote.rate_card_id);
  const support = [brand.support.name, brand.support.phone, brand.support.email, brand.support.hours].filter((part) => part !== undefined).join(" · ");
  return {
    branding: {
      site_name: brand.site_name,
      ...(brand.irdai_license === null ? {} : { irdai_license: brand.irdai_license }),
      ...(support === "" ? {} : { support }),
    },
    quote: {
      reference: quote.quote_id,
      created_at: istDate(quote.created_at),
      valid_until: validUntil,
      cover_label: COVER_LABELS[quote.cover_type] ?? quote.cover_type,
      ...(insurer === undefined ? {} : { insurer_name: insurer.insurerName }),
      ...(logo === undefined ? {} : { insurer_logo: logo }),
      insured: insuredBlock(stored.inputs ?? {}, await findQuoteSubject(tx, quote.quote_id), vehicleClass),
      ...(verificationUrl === undefined ? {} : { verification_url: verificationUrl }),
    },
    result: {
      meta: { as_of: quote.pricing_on, currency: "INR", rounding: quote.rounding_policy as "LINE_HALF_UP",
        ...(rateCard === undefined ? {} : { rate_card: rateCard }) },
      lines: quote.premium_lines as QuoteSnapshot["result"]["lines"],
      totals: {
        disclosure_sections: (quote.disclosure_sections ?? []) as QuoteSnapshot["result"]["totals"]["disclosure_sections"],
        net_premium: quote.net_premium_amount,
        gst: (quote.gst_groups ?? []) as QuoteSnapshot["result"]["totals"]["gst"],
        gst_total: quote.gst_total_amount,
        final_premium: quote.final_premium_amount,
      },
    },
    disclaimer: DISCLAIMER,
  };
}
