// DT-01 domain-types public surface (specs/15 "## DT-01"). Hand-kept, aliases only: every type
// here is read from generated.ts, which is generated from contract-domain/openapi.yaml. Types
// only, no runtime code. Money and percentage fields are strings; the consumer converts them to
// Money / Percent (CC-01).
//
// One alias per schema of the contract, under the schema's own name; `Quote` is exported as
// `QuoteResponse`, the name the unit design gives it. A phase that adds a schema to the contract
// adds its alias here (`PolicyCreateRequest` and the other MIS aliases came with doc 06 §5 to §7).
// (confirm: the design lists the aliases only by example, "such as")
import type { components } from "./generated.js";

export type { components, paths } from "./generated.js";

type Schemas = components["schemas"];

// Shared value types
export type Uuid = Schemas["Uuid"];
export type IsoDate = Schemas["IsoDate"];
export type Timestamp = Schemas["Timestamp"];
export type Money = Schemas["Money"];
export type Percent = Schemas["Percent"];
export type MoneyInput = Schemas["MoneyInput"];
export type PercentInput = Schemas["PercentInput"];
export type Problem = Schemas["Problem"];
export type ListMeta = Schemas["ListMeta"];
export type VehicleClassCode = Schemas["VehicleClassCode"];
export type PolicyVariant = Schemas["PolicyVariant"];
export type RoundingPolicy = Schemas["RoundingPolicy"];
export type LookupSet = Schemas["LookupSet"];

// Auth, catalog and tariff
export type AppConfig = Schemas["AppConfig"];
export type Insurer = Schemas["Insurer"];
export type InsurerList = Schemas["InsurerList"];
export type VehicleClass = Schemas["VehicleClass"];
export type VehicleClassList = Schemas["VehicleClassList"];
export type VehicleClassSchema = Schemas["VehicleClassSchema"];
export type Lookup = Schemas["Lookup"];
export type TariffBundle = Schemas["TariffBundle"];

// Calculation and quotes
export type AddonInput = Schemas["AddonInput"];
export type QuoteInputs = Schemas["QuoteInputs"];
export type CalculateRequest = Schemas["CalculateRequest"];
export type QuoteCreateRequest = Schemas["QuoteCreateRequest"];
export type Line = Schemas["Line"];
export type DisclosureSectionTotal = Schemas["DisclosureSectionTotal"];
export type TaxGroupTotal = Schemas["TaxGroupTotal"];
export type Totals = Schemas["Totals"];
export type CalcMeta = Schemas["CalcMeta"];
export type CalcResult = Schemas["CalcResult"];
export type ComparisonRequest = Schemas["ComparisonRequest"];
export type ComparisonResult = Schemas["ComparisonResult"];
export type QuoteResponse = Schemas["Quote"];
export type QuoteSummary = Schemas["QuoteSummary"];
export type QuoteList = Schemas["QuoteList"];
export type QuotePdfLink = Schemas["QuotePdfLink"];
export type QuoteVerification = Schemas["QuoteVerification"];
export type QuoteShareRequest = Schemas["QuoteShareRequest"];
export type QuoteShareResult = Schemas["QuoteShareResult"];
export type PolicyPrefill = Schemas["PolicyPrefill"];

// MIS: partners, policies, renewals, commission, payouts, tax rates, reports (CD-01, doc 06 §5 to §7)
export type FileBytes = Schemas["FileBytes"];
export type StoredTimestamp = Schemas["StoredTimestamp"];
export type AmountInput = Schemas["AmountInput"];
export type RateInput = Schemas["RateInput"];
export type LineOfBusiness = Schemas["LineOfBusiness"];
export type FuelType = Schemas["FuelType"];
export type EmptyRequest = Schemas["EmptyRequest"];
export type ReasonRequest = Schemas["ReasonRequest"];
export type SignedDownload = Schemas["SignedDownload"];
export type DocumentRendering = Schemas["DocumentRendering"];
export type DocumentRef = Schemas["DocumentRef"];
export type DocumentList = Schemas["DocumentList"];
export type DocumentDecision = Schemas["DocumentDecision"];
export type PartnerType = Schemas["PartnerType"];
export type PartnerStatus = Schemas["PartnerStatus"];
export type Partner = Schemas["Partner"];
export type PartnerList = Schemas["PartnerList"];
export type PartnerCreated = Schemas["PartnerCreated"];
export type InviteResult = Schemas["InviteResult"];
export type PartnerCreateRequest = Schemas["PartnerCreateRequest"];
export type PartnerUpdateRequest = Schemas["PartnerUpdateRequest"];
export type PartnerStatusChange = Schemas["PartnerStatusChange"];
export type PartnerKyc = Schemas["PartnerKyc"];
export type PartnerKycWithGates = Schemas["PartnerKycWithGates"];
export type PartnerKycRequest = Schemas["PartnerKycRequest"];
export type PartnerDocumentUpload = Schemas["PartnerDocumentUpload"];
export type TaxProfile = Schemas["TaxProfile"];
export type TaxProfileList = Schemas["TaxProfileList"];
export type TaxProfileRequest = Schemas["TaxProfileRequest"];
export type PartnerStatement = Schemas["PartnerStatement"];
export type PolicyMotor = Schemas["PolicyMotor"];
export type Policy = Schemas["Policy"];
export type PolicyList = Schemas["PolicyList"];
export type PolicyDetail = Schemas["PolicyDetail"];
export type PolicyBooked = Schemas["PolicyBooked"];
export type PolicyholderInput = Schemas["PolicyholderInput"];
export type PolicyMotorInput = Schemas["PolicyMotorInput"];
export type PolicyCreateRequest = Schemas["PolicyCreateRequest"];
export type PolicyPatchRequest = Schemas["PolicyPatchRequest"];
export type PolicyEndorseRequest = Schemas["PolicyEndorseRequest"];
export type PolicyCancelRequest = Schemas["PolicyCancelRequest"];
export type PolicyDocumentUpload = Schemas["PolicyDocumentUpload"];
export type PolicyImportUpload = Schemas["PolicyImportUpload"];
export type PolicyImportAccepted = Schemas["PolicyImportAccepted"];
export type PolicyImportJob = Schemas["PolicyImportJob"];
export type Policyholder = Schemas["Policyholder"];
export type PolicyholderList = Schemas["PolicyholderList"];
export type LostReason = Schemas["LostReason"];
export type Renewal = Schemas["Renewal"];
export type RenewalList = Schemas["RenewalList"];
export type RenewalTotals = Schemas["RenewalTotals"];
export type RenewalQuoteRequest = Schemas["RenewalQuoteRequest"];
export type RenewalLostRequest = Schemas["RenewalLostRequest"];
export type CountRange = Schemas["CountRange"];
export type CommissionRule = Schemas["CommissionRule"];
export type CommissionRuleList = Schemas["CommissionRuleList"];
export type CommissionRuleRequest = Schemas["CommissionRuleRequest"];
export type CommissionResolveRequest = Schemas["CommissionResolveRequest"];
export type CommissionResolution = Schemas["CommissionResolution"];
export type CommissionEntryKind = Schemas["CommissionEntryKind"];
export type CommissionSettlementState = Schemas["CommissionSettlementState"];
export type CommissionEntry = Schemas["CommissionEntry"];
export type CommissionLedgerEntry = Schemas["CommissionLedgerEntry"];
export type CommissionEntryList = Schemas["CommissionEntryList"];
export type CommissionAdjustmentRequest = Schemas["CommissionAdjustmentRequest"];
export type CommissionRecomputeResult = Schemas["CommissionRecomputeResult"];
export type CommissionRecoverable = Schemas["CommissionRecoverable"];
export type CommissionRecoverableList = Schemas["CommissionRecoverableList"];
export type CommissionRecoverableSettlement = Schemas["CommissionRecoverableSettlement"];
export type PayoutStatus = Schemas["PayoutStatus"];
export type PayoutBatch = Schemas["PayoutBatch"];
export type PayoutBatchList = Schemas["PayoutBatchList"];
export type PayoutBatchDetail = Schemas["PayoutBatchDetail"];
export type PayoutReferenceResult = Schemas["PayoutReferenceResult"];
export type PayoutBatchCreateRequest = Schemas["PayoutBatchCreateRequest"];
export type PayoutReferenceRequest = Schemas["PayoutReferenceRequest"];
export type TaxRate = Schemas["TaxRate"];
export type TaxRateList = Schemas["TaxRateList"];
export type TdsRateRequest = Schemas["TdsRateRequest"];
export type GstRateRequest = Schemas["GstRateRequest"];
export type TaxRateRequest = Schemas["TaxRateRequest"];
export type TaxRateCreated = Schemas["TaxRateCreated"];
export type TaxRateCloseRequest = Schemas["TaxRateCloseRequest"];
export type TaxRateClosed = Schemas["TaxRateClosed"];
export type ReportName = Schemas["ReportName"];
export type ReportPage = Schemas["ReportPage"];
export type DashboardName = Schemas["DashboardName"];
export type Dashboard = Schemas["Dashboard"];
