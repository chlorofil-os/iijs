// CC-01 domain: IsoDate, an IST calendar date as a YYYY-MM-DD string (specs/15 "## CC-01" behaviour 5).
// No Date object and no time zone is used anywhere in this file.

/** YYYY-MM-DD, IST calendar date. */
export type IsoDate = string;

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return isLeapYear ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** Returns `value` when it is a real calendar date written YYYY-MM-DD. Throws RangeError otherwise. */
export function parseIsoDate(value: string): IsoDate {
  const match = typeof value === "string" ? ISO_DATE_PATTERN.exec(value) : null;
  if (match === null) {
    throw new RangeError(`parseIsoDate: not a YYYY-MM-DD date: ${JSON.stringify(value)}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError(`parseIsoDate: not a calendar date: ${JSON.stringify(value)}`);
  }
  return value;
}

/** String comparison after both dates are validated. Throws RangeError on a malformed date. */
export function compareIsoDate(a: IsoDate, b: IsoDate): -1 | 0 | 1 {
  const left = parseIsoDate(a);
  const right = parseIsoDate(b);
  return left < right ? -1 : left > right ? 1 : 0;
}
