// CC-07 tax: public interface (specs/15 "## CC-07" HLD). Other units import only from this file.
export { resolveTaxRule } from "./resolve.js";
export type { TaxableLine, TaxGroupTotal } from "./compute.js";
export { computeTax } from "./compute.js";
