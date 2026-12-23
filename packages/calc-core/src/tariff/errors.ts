// CC-03 tariff: the two errors of the unit (specs/15 "## CC-03" Errors; doc 03 §11).
// (confirm) The LLD lists no file for them, and specs/15 "## CC-10" declares `MissingTariffError extends CalcError`
// in `calculate/errors.ts`, a unit above this one (specs/14 §3) that this unit cannot import. They are defined
// here, on `Error`, so that CC-03, CC-04 and CC-07 can throw them; CC-10 has to re-export or re-base them.

/** An absent rate, amount, band or parameter (`tariff_missing`). Never answered with a zero or a default. */
export class MissingTariffError extends Error {
  readonly code = "tariff_missing";

  constructor(message: string) {
    super(message);
    this.name = "MissingTariffError";
  }
}

/**
 * A malformed tariff document.
 * (confirm) Doc 03 §11 gives it no error code, so it carries none.
 */
export class TariffFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TariffFormatError";
  }
}
