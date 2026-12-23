// CC-06 request: public interface (specs/15 "## CC-06" HLD). Other units import only from this file.
export type {
  AddonCode,
  AddonInput,
  FieldError,
  QuoteInputs,
  QuoteRequest,
  Result,
  ValidatedRequest,
} from "./types.js";
export { validateRequest } from "./validate.js";
