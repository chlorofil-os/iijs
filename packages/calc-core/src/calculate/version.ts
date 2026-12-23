// CC-10 calculate: the engine version (specs/15 "## CC-10" behaviour 7; doc 03 §8).
/**
 * Semver; changes whenever a step, a capability or a rounding rule changes. Stored on every quote (`meta.engine`).
 * Version 2.1.1 reconciles END_HALF_UP subtotals against each displayed premium and GST group.
 * Version 2.2.0 keeps the round_off line out of every disclosure section (sections sum to net premium).
 */
export const ENGINE_VERSION = "2.2.0";
