// DT-01 domain-types: compile-only test that the aliases exist (specs/15 "## DT-01" Tests).
// Nothing here runs: `tsc --noEmit` (the package's `typecheck`) is the test. An alias that
// index.ts no longer exports is an import error here; an alias whose schema is gone from the
// contract is an error in index.ts.
import type {
  AddonInput,
  AppConfig,
  CalcMeta,
  CalcResult,
  CalculateRequest,
  ComparisonRequest,
  ComparisonResult,
  DisclosureSectionTotal,
  Insurer,
  InsurerList,
  IsoDate,
  Line,
  ListMeta,
  Lookup,
  LookupSet,
  Money,
  MoneyInput,
  Percent,
  PercentInput,
  PolicyPrefill,
  PolicyVariant,
  Problem,
  QuoteCreateRequest,
  QuoteInputs,
  QuoteList,
  QuotePdfLink,
  QuoteResponse,
  QuoteShareRequest,
  QuoteShareResult,
  QuoteSummary,
  QuoteVerification,
  RoundingPolicy,
  TariffBundle,
  TaxGroupTotal,
  Timestamp,
  Totals,
  Uuid,
  VehicleClass,
  VehicleClassCode,
  VehicleClassList,
  VehicleClassSchema,
  components,
  paths,
} from "./index.js";

type IsAny<T> = 0 extends 1 & T ? true : false;
type IsNever<T> = [T] extends [never] ? true : false;
/** `true` for a type that is neither `any` nor `never`, otherwise `false`. */
type Real<T> = IsAny<T> extends true ? false : IsNever<T> extends true ? false : true;
/** `true` when the two types are the same type. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** Compiles only when every member of the tuple is `true`. */
type AllTrue<T extends readonly true[]> = T;

/** Every alias is a real type. */
export type AliasesExist = AllTrue<
  [
    Real<Uuid>,
    Real<IsoDate>,
    Real<Timestamp>,
    Real<Money>,
    Real<Percent>,
    Real<MoneyInput>,
    Real<PercentInput>,
    Real<Problem>,
    Real<ListMeta>,
    Real<VehicleClassCode>,
    Real<PolicyVariant>,
    Real<RoundingPolicy>,
    Real<LookupSet>,
    Real<AppConfig>,
    Real<Insurer>,
    Real<InsurerList>,
    Real<VehicleClass>,
    Real<VehicleClassList>,
    Real<VehicleClassSchema>,
    Real<Lookup>,
    Real<TariffBundle>,
    Real<AddonInput>,
    Real<QuoteInputs>,
    Real<CalculateRequest>,
    Real<QuoteCreateRequest>,
    Real<Line>,
    Real<DisclosureSectionTotal>,
    Real<TaxGroupTotal>,
    Real<Totals>,
    Real<CalcMeta>,
    Real<CalcResult>,
    Real<ComparisonRequest>,
    Real<ComparisonResult>,
    Real<QuoteResponse>,
    Real<QuoteSummary>,
    Real<QuoteList>,
    Real<QuotePdfLink>,
    Real<QuoteVerification>,
    Real<QuoteShareRequest>,
    Real<QuoteShareResult>,
    Real<PolicyPrefill>,
  ]
>;

/** The generated roots are exported, and the aliases are the generated schemas themselves. */
export type GeneratedRootsExported = AllTrue<
  [
    Real<paths>,
    Real<components>,
    Same<Problem, components["schemas"]["Problem"]>,
    Same<QuoteResponse, components["schemas"]["Quote"]>,
  ]
>;

/** Behaviour 5: money and percentages are strings in the generated types, never numbers. */
export type MoneyAndPercentAreStrings = AllTrue<
  [Same<Money, string>, Same<Percent, string>, Same<MoneyInput, string>, Same<PercentInput, string>]
>;
