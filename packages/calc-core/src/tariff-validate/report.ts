// CC-11 tariff-validate: the report format and shared helpers (specs/15 "## CC-11").

export interface Finding {
  readonly rule: string;
  readonly severity: "error" | "warning";
  readonly table: string;
  readonly key: string;
  readonly message: string;
}

export interface DiffEntry {
  readonly table: string;
  readonly key: string;
  readonly from?: string;
  readonly to?: string;
  /** (to − from) / from × 100 at 3 dp HALF_UP, when both are numbers and `from` is not zero. */
  readonly changePercent?: string;
}

export interface ValidationReport {
  /** True when no finding is an error. */
  readonly ok: boolean;
  readonly findings: readonly Finding[];
  /** `diff_previous` (report only): set by `validateRateCard` when a previous card is given. */
  readonly diff?: readonly DiffEntry[];
}

export class Findings {
  readonly list: Finding[] = [];

  error(rule: string, table: string, key: string, message: string): void {
    this.list.push(Object.freeze({ rule, severity: "error", table, key, message }));
  }

  warning(rule: string, table: string, key: string, message: string): void {
    this.list.push(Object.freeze({ rule, severity: "warning", table, key, message }));
  }

  report(diff?: readonly DiffEntry[]): ValidationReport {
    const findings = Object.freeze([...this.list]);
    const ok = !findings.some((f) => f.severity === "error");
    return Object.freeze(diff === undefined ? { ok, findings } : { ok, findings, diff: Object.freeze([...diff]) });
  }
}

const DECIMAL_3DP_PATTERN = /^(-?)(\d+)(?:\.(\d{1,3}))?$/;

/** A decimal string with at most 3 dp as whole thousandths; null when it is not one. */
export function thousandths(value: unknown): bigint | null {
  const match = typeof value === "string" ? DECIMAL_3DP_PATTERN.exec(value) : null;
  if (match === null) return null;
  const magnitude = BigInt((match[2] ?? "") + (match[3] ?? "").padEnd(3, "0"));
  return match[1] === "-" ? -magnitude : magnitude;
}

/** Thousandths as a 3 dp string. */
export function fromThousandths(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(4, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -3)}.${digits.slice(-3)}`;
}

/** "5.000" → "5", "12.500" → "12.5": the form a parameter key suffix uses. */
export function plainDecimal(value: string): string {
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

/** Key text of a row for a finding: its primary key parts joined with "/". */
export function keyText(...parts: ReadonlyArray<string | number>): string {
  return parts.join("/");
}
