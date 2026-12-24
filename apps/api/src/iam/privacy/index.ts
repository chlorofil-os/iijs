// IAM-10 privacy: public interface (specs/16 "## IAM-10"; doc 08 §4; NFR-5, FR-A5). DPDP
// readiness: the consent log `iam.consents` (`recordConsent`, `withdrawConsent`, and
// `prepareRegistrationConsent`, which AP-00 hands to IAM-05 as `prepareRegistration`), the data export
// (`exportUserData`, a merge of every registered `DataExporter`) and deletion by anonymisation
// (`anonymiseUser`, which calls every registered `Anonymiser`); routes `DELETE /me`, `GET /me/export`
// and `DELETE /me/consents/:purpose`; event `UserAnonymised`. The ports are declared here and
// implemented by PRT-01, PRT-02, POL-01, QUO-02, COM-06, WS-05 and WS-07; AP-00 registers them (wiring/privacy.ts).
//
// Open (confirm):
//  - `GET /me/export` and `DELETE /me/consents/:purpose` are not in doc 06; the export is answered
//    inline as JSON, not as an asynchronous job (doc 06 §"jobs"), and the delivery format beyond
//    JSON is open (behaviour 4).
//  - consent is recorded for an OTP self-registration only; an invited user (partner, staff) gets
//    none when the invite is accepted.
export { AnonymisationRefusedError, REGISTRATION_CONSENT_PURPOSE, createPrivacy } from "./privacy.js";
export type { Anonymiser, DataExporter, Privacy, PrivacyDeps } from "./privacy.js";
export { recordConsent, withdrawConsent } from "./consents.js";
export type { ConsentJson } from "./consents.js";
export { privacyRoutes } from "./routes.js";
export type { PrivacyRoutesDeps } from "./routes.js";
