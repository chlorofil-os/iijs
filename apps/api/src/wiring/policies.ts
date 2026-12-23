/** AP-00 wiring: policyholders and booking (POL-01, POL-02). */
import type { Partners } from "../partners/partners/index.js";
import type { Route } from "../platform/http/index.js";
import { cutAndPayConfig, cutAndPayPartners, featureFlags, quoteValidityDays, renewalReminders } from "../platform/settings/index.js";
import { bookingRoutes, createBooking, policyDocumentPolicy } from "../policies/booking/index.js";
import type { Booking } from "../policies/booking/index.js";
import { createPolicyImport } from "../policies/policy-import/index.js";
import { defineRenewals, renewalRoutes } from "../policies/renewals/index.js";
import { policyholderRoutes } from "../policies/policyholders/index.js";
import type { PlatformUnits } from "./platform.js";

export interface PolicyUnits {
  booking: Booking;
  routes: Route[];
}

/** Constructs the units (no I/O). Called in both process roles, before `jobs.start()`. */
export function buildPolicies({ db, documents, events, jobs, notify, settings, storage }: PlatformUnits, partners: Partners): PolicyUnits {
  const booking = createBooking({ partners, events });
  documents.registerOwnerPolicy("policy", policyDocumentPolicy);
  const rulesInForce = async () => ({
    selfBooking: await partners.selfBookingEnabled(),
    cutAndPay: (await settings.getSetting(cutAndPayConfig)).enabled,
    cutAndPayPartners: await settings.getSetting(cutAndPayPartners),
    quoteConversion: (await settings.getSetting(featureFlags)).quote_conversion,
    quoteValidityDays: await settings.getSetting(quoteValidityDays),
  });
  defineRenewals({ jobs, booking, partners, notify, reminders: () => settings.getSetting(renewalReminders) });
  const imports = createPolicyImport({ db, jobs, storage, documents, booking, partners, rulesInForce });
  return {
    booking,
    routes: [...policyholderRoutes(db), ...bookingRoutes({ db, booking, partners, documents, rulesInForce }), ...imports.routes, ...renewalRoutes({ db, partners })],
  };
}
