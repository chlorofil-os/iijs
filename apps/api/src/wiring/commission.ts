/** AP-00 wiring: tax rates, commission rules, the ledger and the partners' tax profiles (COM-01 to COM-04, PRT-03). */
import { createEntries, entryRoutes, subscribeCommission } from "../commission/entries/index.js";
import { createPayouts, payoutRoutes } from "../commission/payouts/index.js";
import { createStatements } from "../commission/statements/index.js";
import type { Statements } from "../commission/statements/index.js";
import type { CompanyDetails, Payouts } from "../commission/payouts/index.js";
import type { CompanyTax, Describe } from "../commission/entries/index.js";
import { createRules, ruleRoutes } from "../commission/rules/index.js";
import { sectionExists, taxRateRoutes } from "../commission/tax-rates/index.js";
import type { Kyc } from "../partners/kyc/index.js";
import type { Partners } from "../partners/partners/index.js";
import type { DataExporter } from "../iam/privacy/index.js";
import type { Users } from "../iam/users/index.js";
import { taxProfileRoutes } from "../partners/tax-profiles/index.js";
import type { Route } from "../platform/http/index.js";
import { cutAndPayConfig, invoicePrefix, supplierGstin, supplierIsReverseCharge, supplierLegalName, supplierSacCode, supplierStateCode } from "../platform/settings/index.js";
import type { Booking } from "../policies/booking/index.js";
import { notificationLookups, registerEventNotifications } from "./notifications.js";
import type { PlatformUnits } from "./platform.js";

/** Constructs the units and subscribes them to the policy events. Called in both process roles, before `jobs.start()`. */
export function buildCommission({ db, documents, events, jobs, notify, pdf, settings, storage }: PlatformUnits, partners: Partners, kyc: Kyc, users: Users, booking: Booking): { routes: Route[]; exporter: DataExporter } {
  const company = async (): Promise<CompanyTax> => ({ stateCode: await settings.getSetting(supplierStateCode), isReverseCharge: await settings.getSetting(supplierIsReverseCharge),
    recovery: (await settings.getSetting(cutAndPayConfig)).offset_mode === "manual" ? "receivable" : "offset" });
  const rules = createRules({ partners, events, authorityHolds: async (trx, partnerId) => (await kyc.kycGates(trx, partnerId)).authority_to_solicit });
  const entries = createEntries({ booking, partners, rules, events });
  booking.registerCutAndPayExposure(entries.cutAndPayExposure);
  const payouts: Payouts = createPayouts({ entries, partners, kyc, users, booking, events, requestInvoice: (trx, batchId) => statements.requestInvoice(trx, batchId) });
  const statements: Statements = createStatements({ db, jobs, documents, storage, pdf, entries, payouts, partners, users, booking,
    company: async () => ({ legalName: await settings.getSetting(supplierLegalName), gstin: await settings.getSetting(supplierGstin) }) });
  const companyDetails = async (): Promise<CompanyDetails> => ({ ...(await company()), legalName: await settings.getSetting(supplierLegalName), gstin: await settings.getSetting(supplierGstin),
    sacCode: await settings.getSetting(supplierSacCode), invoicePrefix: await settings.getSetting(invoicePrefix) });
  const describe: Describe = async (trx, rows) => {
    const codes = await partners.codesOf(trx, rows.map((row) => row.partner_id));
    const numbers = await booking.numbersOf(trx, rows.flatMap((row) => row.policy_id ?? []));
    return (row) => ({ partner_code: codes.get(row.partner_id) ?? "", insurer_policy_number: row.policy_id === null ? null : (numbers.get(row.policy_id) ?? null) });
  };
  subscribeCommission({ events, jobs, entries, booking, company });
  // AP-13: the doc 14 §5 events it handles, once every unit the messages read from is built.
  registerEventNotifications(notify, notificationLookups({ partners, booking, entries, payouts, users }));
  return { exporter: statements.exporter, routes: [...taxRateRoutes(db), ...taxProfileRoutes({ db, partners, sectionExists }), ...ruleRoutes({ db, rules, booking, partners }), ...entryRoutes({ db, entries, company, describe }), ...payoutRoutes({ db, payouts, partners, company: companyDetails, worksheet: { columns: statements.worksheetColumns, rows: statements.worksheet } }), ...statements.routes] };
}
