// WEB-10 admin: display of values the server computed (money stays a string; doc 05 §0, WEB-02
// behaviour 8). Labels of roles and sign-in methods.
import { formatAmount, formatPercent } from "../../locale";
import { t } from "../../strings";
import { ROLES } from "./api";

/** A tile or cell value by its unit; a value the formatter refuses is shown as it came. */
export function formatValue(value: unknown, unit?: string): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : JSON.stringify(value);
  try {
    if (unit === "amount") return formatAmount(text);
    if (unit === "percent") return formatPercent(text);
    if (unit === "count" && /^-?\d+$/.test(text)) return new Intl.NumberFormat("en-IN").format(BigInt(text));
  } catch {
    return text;
  }
  return text;
}

/** The unit a report column holds, from the doc 05 naming rule (`*_amount`, `*_percent`, `*_count`). */
export function unitOfColumn(key: string): "amount" | "percent" | "count" | undefined {
  if (key.endsWith("_amount")) return "amount";
  if (key.endsWith("_percent")) return "percent";
  if (key.endsWith("_count")) return "count";
  return undefined;
}

/** A role's display name; a role this client does not know shows as stored. */
export function roleLabel(role: string): string {
  return (ROLES as readonly string[]).includes(role) ? t(`role.${role as (typeof ROLES)[number]}`) : role;
}

const METHODS = ["otp_sms", "otp_whatsapp", "magic_link", "passkey", "oauth", "totp"] as const;

/** A sign-in method's display name. */
export function methodLabel(method: string): string {
  return (METHODS as readonly string[]).includes(method) ? t(`admin.method.${method as (typeof METHODS)[number]}`) : method;
}

const UNITS = [["d", 86_400], ["h", 3_600], ["m", 60], ["s", 1]] as const;

/** Seconds as the largest units that hold them: `90d`, `8h`, `1h 30m`, `90s` as `1m 30s`. */
export function durationText(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "";
  let left = seconds;
  const parts = UNITS.flatMap(([unit, size]) => {
    const count = Math.floor(left / size);
    left -= count * size;
    return count === 0 ? [] : [`${String(count)}${unit}`];
  });
  return parts.join(" ") || "0s";
}

/** The seconds of such a text; undefined when it is none. */
export function secondsOf(text: string): number | undefined {
  const parts = text.trim().toLowerCase().split(/\s+/).map((part) => /^(\d{1,5})([dhms])$/.exec(part));
  if (parts.some((part) => part === null)) return undefined;
  return parts.reduce((sum, part) => sum + Number(part?.[1]) * (UNITS.find(([unit]) => unit === part?.[2])?.[1] ?? 0), 0);
}
