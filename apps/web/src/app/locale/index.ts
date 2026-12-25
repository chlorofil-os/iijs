// WEB-01 host (specs/19 "## WEB-01" behaviour 6; OQ-31): the locale state, the translation bundles
// and locale-aware formatting with `Intl`. English ships first; another language is a bundle added
// here, with no change to the code that asks for a text.
//
// Money and percentages arrive as decimal strings (doc 05 §0) and are never turned into a float:
// the whole part is formatted as a BigInt and the fraction digits are put in as they are.

/** The language every text exists in, and the fallback of every other one. */
export const DEFAULT_LOCALE = "en";

/** One language's texts by string key; a key it lacks falls back to English (strings.ts). */
export type LocaleBundle = Readonly<Record<string, string>>;

let activeLocales: readonly string[] = [DEFAULT_LOCALE];
let currentLocale = DEFAULT_LOCALE;
const bundles = new Map<string, LocaleBundle>();

/**
 * Sets the locales the deployment has switched on (`/app-config`, from `platform.settings`).
 * English is always among them; a current locale that is no longer active falls back to English.
 * (confirm: `/app-config` is `/api/v1/app-config`, which only WEB-02 may fetch (specs/14 §7), and
 * doc 06 lists no locale field in it. The unit that fetches it calls this; until then English.)
 */
export function setActiveLocales(locales: readonly string[]): void {
  activeLocales = [...new Set([DEFAULT_LOCALE, ...locales])];
  if (!activeLocales.includes(currentLocale)) currentLocale = DEFAULT_LOCALE;
}

/** The locales a user may choose from. */
export function getActiveLocales(): readonly string[] {
  return activeLocales;
}

/** Makes `locale` the current one; false (and no change) when it is not an active locale. */
export function setLocale(locale: string): boolean {
  if (!activeLocales.includes(locale)) return false;
  currentLocale = locale;
  return true;
}

/** The current locale, `en` until another is set. */
export function getLocale(): string {
  return currentLocale;
}

/** Adds (or replaces) the texts of one language. */
export function addLocaleBundle(locale: string, bundle: LocaleBundle): void {
  bundles.set(locale, bundle);
}

/** The current locale's text for `key`, or undefined when its bundle has none. */
export function translated(key: string): string | undefined {
  const bundle = bundles.get(currentLocale);
  return bundle !== undefined && Object.hasOwn(bundle, key) ? bundle[key] : undefined;
}

/** The `Intl` locale of the current language: India's conventions (`en-IN`, `hi-IN`, …). */
function intlLocale(): string {
  return currentLocale.includes("-") ? currentLocale : `${currentLocale}-IN`;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * A decimal string as `format` writes numbers, with exactly `scale` fraction digits taken from
 * the string itself (padded with zeros). The fraction digits are written in Latin digits.
 * Throws a RangeError for anything that is not a plain decimal of at most `scale` fraction digits.
 */
function formatDecimal(value: string, scale: number, options: Intl.NumberFormatOptions): string {
  const match = DECIMAL.exec(value);
  const whole = match?.[2];
  const given = match?.[3] ?? "";
  if (match === null || whole === undefined || given.length > scale) {
    throw new RangeError(`Not a decimal with at most ${String(scale)} fraction digits: ${value}`);
  }
  const fraction = given.padEnd(scale, "0");
  const magnitude = BigInt(whole);
  const negative = match[1] === "-" && (magnitude !== 0n || /[1-9]/.test(fraction));
  // A negative value below one has no negative BigInt of its own: -1 is formatted for the sign
  // and its whole part written as zero.
  const signOnly = negative && magnitude === 0n;
  const formatter = new Intl.NumberFormat(intlLocale(), {
    ...options,
    minimumFractionDigits: scale,
    maximumFractionDigits: scale,
  });
  return formatter
    .formatToParts(signOnly ? -1n : negative ? -magnitude : magnitude)
    .map((part) => {
      if (part.type === "fraction") return fraction;
      if (part.type === "integer" && signOnly) return "0";
      return part.value;
    })
    .join("");
}

/**
 * A plain decimal string with digit grouping and the fraction digits it has: `"500000"` gives `5,00,000` and `"1234.5"`
 * gives `1,234.5` in `en-IN`. Anything else (a half-typed `"5."`) comes back as given.
 */
export function formatGrouped(value: string): string {
  const match = DECIMAL.exec(value);
  if (match === null) return value;
  return formatDecimal(value, (match[3] ?? "").length, {});
}

/** A `*_amount` (decimal string, 2 fraction digits) as rupees: `"123456.5"` gives `₹1,23,456.50` in `en-IN`. */
export function formatAmount(amount: string): string {
  return formatDecimal(amount, 2, { style: "currency", currency: "INR" });
}

/** A `*_percent` (decimal string, 3 fraction digits) with the percent sign: `"18"` gives `18.000%` in `en-IN`. */
export function formatPercent(percent: string): string {
  return formatDecimal(percent, 3, { style: "unit", unit: "percent" });
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An ISO date or timestamp as a date of the current locale. A date without a time is a calendar
 * day and is shown as that day in every time zone; a timestamp is shown in the device's zone.
 * Throws a RangeError for a string that is not a date.
 */
export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: "medium",
    ...(DATE_ONLY.test(iso) ? { timeZone: "UTC" } : {}),
  }).format(new Date(iso));
}
