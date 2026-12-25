// DT-01 domain-types: GENERATED from contract-domain/openapi.yaml. Never edit by hand.
// Regenerate with `npm run gen -w packages/domain-types` in the dev environment; the drift
// check of `npm run check` fails when this file differs from the contract.

export interface paths {
    "/me/capabilities": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read effective modules for the current business
         * @description Returns the effective modules and current policy revision for this session.
         */
        get: operations["authGetMyCapabilities"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Delete my account by anonymisation
         * @description Anonymises the caller in place (DPDP); every session ends and the session cookies are cleared. The personal workspaces are archived. What is kept is listed in the answer.
         */
        delete: operations["authDeleteMe"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/me/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Export my data
         * @description The caller's data as JSON, one part per module (profile, consents, partner, policyholders of the partner's own book, quotes, statement, workspaces with their cards). The request and its completion are audited.
         */
        get: operations["authExportMe"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/me/consents/{purpose}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Consent purpose key. */
                purpose: string;
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * Withdraw my consent to a purpose
         * @description Sets the withdrawal time of every consent of the caller to the purpose still in force; nothing else of the record changes. Withdrawing a consent not in force changes nothing.
         */
        delete: operations["authWithdrawConsent"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/modules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read configured and effective modules
         * @description Lists preferences alongside modules whose prerequisites are satisfied.
         */
        get: operations["adminGetModuleSettings"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Preview or apply module preferences with step-up
         * @description Checks the revision and prerequisites. A preview reports affected modules without writing preferences.
         */
        patch: operations["adminUpdateModuleSettings"];
        trace?: never;
    };
    "/app-config": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Public application configuration
         * @description Branding, legal links and the client version gate, read from the site settings (`OQ-30`).
         *     Tax rates are server-side only and never appear here.
         *
         */
        get: operations["authGetAppConfig"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/insurers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List active insurers
         * @description Active insurers only. Staff may ask for inactive ones too.
         */
        get: operations["catalogListInsurers"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/vehicle-classes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List the vehicle classes
         * @description The nine vehicle classes in display order.
         */
        get: operations["catalogListVehicleClasses"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/vehicle-classes/{slug}/schema": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Capability schema of one vehicle class
         * @description The capability schema that drives the form and request validation (doc 03 §3): field
         *     definitions, options, limits, dependencies, defaults. The option lists and the capabilities
         *     follow the rate card and guideline published on `on`; when none is in force on that date the
         *     schema is served from the constant option lists. Cacheable by `ETag` (engine version, class
         *     and the `/tariff/bundle` tag of the date).
         *
         */
        get: operations["catalogGetVehicleClassSchema"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/lookups/{set}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * One lookup set
         * @description Zones, fuels, NCB options, loading options, cover types, document types, states (with
         *     their GST state code). Served from the engine and code constants; the NCB and loading
         *     lists come from the rate card published on `on`.
         *
         */
        get: operations["catalogGetLookup"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/rate-cards": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List rate cards
         * @description Lists headers in descending creation ID order, optionally filtered by lifecycle status.
         */
        get: operations["adminListRateCards"];
        put?: never;
        /**
         * Create a rate card draft
         * @description Fix the code, source and options for a new draft. The signed-in user is its creator.
         */
        post: operations["adminCreateRateCard"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/rate-cards/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read a rate card
         * @description Read its header, derived state and all content tables.
         */
        get: operations["adminGetRateCard"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/rate-cards/{id}/validate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Validate the rate card
         * @description Refuse incomplete content with field findings. Freeze a valid draft and return its checksum and warnings.
         */
        post: operations["adminValidateRateCard"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/rate-cards/{id}/publish": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Publish a validated rate card
         * @description A second administrator with fresh verification publishes the approved version and closes any open predecessor in the same transaction.
         */
        post: operations["adminPublishRateCard"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/rate-cards/published": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Find the published rate card
         * @description Return the rate card effective on an IST calendar date, defaulting to today.
         */
        get: operations["adminGetPublishedRateCard"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/rate-cards/{id}/diff": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Compare two rate cards
         * @description The referenced card is the baseline. Changes include a percentage when the old value is non-zero and numeric.
         */
        get: operations["adminCompareRateCards"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/rate-cards/{id}/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Import a draft rate card
         * @description CSV or first worksheet of an XLSX workbook. Each row names its content table. A rejected upload leaves the draft unchanged.
         */
        post: operations["adminImportRateCard"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/guidelines": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List guidelines
         * @description Lists headers in descending creation ID order, optionally filtered by lifecycle status.
         */
        get: operations["adminListGuidelines"];
        put?: never;
        /**
         * Create a guideline draft
         * @description Fix the code, source and options for a new draft. The signed-in user is its creator.
         */
        post: operations["adminCreateGuideline"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/guidelines/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read a guideline
         * @description Read its header, derived state and all content tables.
         */
        get: operations["adminGetGuideline"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/guidelines/{id}/validate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Validate the guideline
         * @description Refuse incomplete content with field findings. Freeze a valid draft and return its checksum and warnings.
         */
        post: operations["adminValidateGuideline"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/guidelines/{id}/publish": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Publish a validated guideline
         * @description A second administrator with fresh verification publishes the approved version and closes any open predecessor in the same transaction.
         */
        post: operations["adminPublishGuideline"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/guidelines/{id}/rules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Replace guideline rules
         * @description Replace the entire contents of a draft atomically. Published and validated versions stay frozen.
         */
        put: operations["adminUpdateGuidelineRules"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/insurer-overrides": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List insurer overrides
         * @description Lists headers in descending creation ID order, optionally filtered by lifecycle status.
         */
        get: operations["adminListInsurerOverrides"];
        put?: never;
        /**
         * Create an insurer override draft
         * @description Fix the code, source and options for a new draft. The signed-in user is its creator.
         */
        post: operations["adminCreateInsurerOverride"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/insurer-overrides/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read an insurer override
         * @description Read its header, derived state and all content tables.
         */
        get: operations["adminGetInsurerOverride"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/insurer-overrides/{id}/validate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Validate the insurer override
         * @description Refuse incomplete content with field findings. Freeze a valid draft and return its checksum and warnings.
         */
        post: operations["adminValidateInsurerOverride"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/insurer-overrides/{id}/publish": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Publish a validated insurer override
         * @description A second administrator with fresh verification publishes the approved version and closes any open predecessor in the same transaction.
         */
        post: operations["adminPublishInsurerOverride"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/insurer-overrides/{id}/rows": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Replace insurer override rows
         * @description Replace the entire contents of a draft atomically. Published and validated versions stay frozen.
         */
        put: operations["adminUpdateInsurerOverrideRows"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tariff/bundle": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Published tariff on a date, for the client preview
         * @description The published rate card, the published regulatory guideline and the published insurer
         *     override cards valid on the IST date, as one document. This is the only tariff read the
         *     client needs. `ETag` is a hash of the three checksum sets; the client revalidates with
         *     `If-None-Match`.
         *
         */
        get: operations["catalogGetTariffBundle"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/calculate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Calculate a premium without saving it
         * @description Stateless calculation on the server. Nothing is persisted. Only `tariff_admin` and
         *     `super_admin` may send `rounding`; from any other role it is refused with `403` and
         *     `errors.rounding`. Without it the published policy applies (insurer, then rate card, then
         *     `LINE_HALF_UP`).
         *
         */
        post: operations["quotesCalculateQuote"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List quotes
         * @description The caller's own quotes (staff, all quotes). Hidden quotes are left out.
         */
        get: operations["quotesListQuotes"];
        put?: never;
        /**
         * Save a quote
         * @description Recalculates on the server and stores the immutable quote; totals or lines sent by the
         *     client are not part of the body. A repeat of the same `client_request_id` by the same
         *     owner returns the original quote. The `Idempotency-Key` header is accepted and is the
         *     `client_request_id`.
         *     Only `tariff_admin` and `super_admin` may send `rounding`; from any other role a new save
         *     is refused with `403` and `errors.rounding` (a repeat still returns the original quote).
         *
         */
        post: operations["quotesCreateQuote"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/verify": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Check a quote PDF's QR token
         * @description Signed verification of a quote PDF's QR code (`OQ-33`). Only when enabled in the site
         *     settings; otherwise `404`. Never returns personal data. A bad token answers `200` with
         *     `valid: false`.
         *
         */
        get: operations["quotesVerifyQuote"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        /**
         * Read a quote
         * @description The full stored snapshot. A quote of another user answers `404`.
         */
        get: operations["quotesGetQuote"];
        put?: never;
        post?: never;
        /**
         * Hide a quote from history
         * @description The quote is immutable and is never deleted; it only leaves the list.
         */
        delete: operations["quotesHideQuote"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/{id}/pdf": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        /**
         * Signed link to the quote PDF
         * @description A signed URL valid for 10 minutes, or `202` while the PDF is being generated. Staff may open the PDF of any quote. `409` `pdf_failed` when it could not be made.
         */
        get: operations["quotesGetQuotePdf"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/{id}/share": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Share a quote by WhatsApp or e-mail
         * @description `whatsapp` returns a deep link for the device to open; `email` sends the message. The
         *     message carries a share link to the quote, not the 10-minute signed PDF URL.
         *
         */
        post: operations["quotesShareQuote"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/{id}/shares": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        /**
         * List the live links of a quote
         * @description For the owner of the quote and staff.
         */
        get: operations["quotesListShares"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/{id}/shares/{share}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
                /** @description The link. */
                share: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /**
         * End a shared link
         * @description The link opens nothing from then on.
         */
        delete: operations["quotesWithdrawShare"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/shared/open": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Open the PDF of a shared quote
         * @description Takes the secret of a shared link and answers a short-lived address of the PDF. `410` when the link is over.
         */
        post: operations["quotesOpenShared"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/quotes/{id}/convert": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Prefill a policy booking from a quote
         * @description Returns a booking draft (FR-Q6); nothing is written. The booking itself is a later
         *     `POST /policies`, which stores the quote id. A quote past its validity answers `409`
         *     (`quote_expired`); when conversion is switched off the answer is `403`.
         *
         */
        post: operations["quotesConvertQuote"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/comparisons/calculate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Calculate two to four columns side by side
         * @description Each column is one independent calculation of the shared request with the column's
         *     insurer and overrides. Nothing is persisted: a column is saved through `POST /quotes`.
         *     A column that fails validation carries its own problem object in place of a result; the
         *     other columns are still returned.
         *     Only `tariff_admin` and `super_admin` may send `rounding`, at the top level or in a column;
         *     from any other role the request is refused with `403` and `errors.rounding` or
         *     `errors.columns.<n>.rounding`.
         *
         */
        post: operations["quotesCalculateComparison"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List partners
         * @description Newest first. `filter[q]` matches the start of the partner code. `403` `module_unavailable`
         *     when the partners module is off.
         *
         */
        get: operations["partnersListPartners"];
        put?: never;
        /**
         * Create a partner and send the invite
         * @description Creates an `invited` user with the partner role, its partner in `draft`, and sends the
         *     invite (doc 06 §2). A mobile or e-mail that cannot be used answers `422` with
         *     `errors.contact`.
         *
         */
        post: operations["partnersCreatePartner"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        /**
         * Read a partner
         * @description A partner reads only itself; another partner's id answers `404`.
         */
        get: operations["partnersGetPartner"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Change a partner's profile
         * @description A partner may change `organisation_name` and `pin_code` of itself; any other member from
         *     a partner answers `403` with the members in `errors`. Only `super_admin` sets
         *     `parent_partner_id`; with the hierarchy switched off a parent answers `409`, a parent
         *     that would make a loop `422` `hierarchy_cycle`.
         *
         */
        patch: operations["partnersUpdatePartner"];
        trace?: never;
    };
    "/partners/{id}/status": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Move a partner through its status machine
         * @description Doc 04 §1.1. A move the machine does not allow answers `409` `invalid_transition`;
         *     `pending_kyc → active` with a required KYC document not verified answers `409`
         *     `kyc_gate_not_met`. The move is written to the audit log with its reason.
         *
         */
        post: operations["partnersChangePartnerStatus"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners/{id}/invite": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Send a new invite
         * @description A new magic link for a partner who has not accepted yet; one who has answers `409`.
         */
        post: operations["partnersSendInvite"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners/{id}/kyc": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        /**
         * Read a partner's KYC, masked
         * @description PAN and bank account come masked; never cached. The gates say which KYC proofs stand verified.
         *     A partner with no KYC recorded yet answers `kyc: null` with its gates; `404` is an unknown partner.
         *
         */
        get: operations["partnersGetKyc"];
        /**
         * Record a partner's KYC
         * @description The first record needs every required field (missing ones answer `422` with `Required`).
         *     A malformed or duplicate PAN answers the same generic `422` (`errors.pan`). A full
         *     Aadhaar number in any text field is refused. Changing a field withdraws the verification
         *     of the document that proved it.
         *     A verified licence whose number or expiry changes keeps the authority to solicit until it
         *     expires or a licence document is verified for the new details (OQ-83).
         *
         */
        put: operations["partnersPutKyc"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners/{id}/documents": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        /**
         * List a partner's KYC documents
         * @description Every version, newest first. A partner lists only its own.
         */
        get: operations["partnersListDocuments"];
        put?: never;
        /**
         * Upload a KYC document
         * @description One PDF, JPEG or PNG file of at most 5 MB, a new version of its type. Aadhaar only as a
         *     masked copy. A terminated partner answers `409`. The malware scan runs after the upload.
         *
         */
        post: operations["partnersUploadDocument"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners/{id}/documents/{doc}/verify": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
                /** @description The document. */
                doc: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Verify or reject a KYC document
         * @description Verifying needs a clean malware scan (`409` `scan_not_clean`) and the details the
         *     document proves recorded first (`409` `kyc_field_missing`); rejecting needs a reason.
         *
         */
        post: operations["partnersVerifyDocument"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners/{id}/tax-profile": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        /**
         * Read a partner's tax profiles
         * @description Every dated profile, latest first.
         */
        get: operations["partnersListTaxProfiles"];
        /**
         * Add a tax profile from a date
         * @description Closes the open profile at `valid_from` and adds the new one. A start not after the
         *     current one answers `409` `profile_overlap`; a TDS section with no rate on that date
         *     `422` `unknown_tds_section`.
         *
         */
        put: operations["partnersAddTaxProfile"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/partners/{id}/statement": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        /**
         * A partner's commission statement for a period
         * @description Sums over the ledger and the payouts paid in the period, as JSON, as a CSV or XLSX
         *     file of its entries, or as a PDF the worker prints. More than 20 000 entries (2 000
         *     in a PDF) answer `422` (`errors.to`). A partner reads only its own.
         *
         */
        get: operations["partnersGetStatement"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policies/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The policy list as a file
         * @description The policies the filters of `GET /policies` choose, newest first, as an XLSX or CSV file
         *     with the partner code, the insurer and the customer by name. A partner exports its own.
         *     More than 50 000 policies answer `422` (`errors.filter[report_from]`). Audited.
         *
         */
        get: operations["policiesExportPolicies"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policies": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List policies
         * @description Newest first; a partner sees its own. `report_*` filter on the reporting date
         *     (`coalesce(issued_on, policy_start_on)`), `start_*` on the start. `filter[q]` matches
         *     the policy number, the registration or the policyholder.
         *
         */
        get: operations["policiesListPolicies"];
        put?: never;
        /**
         * Book a policy
         * @description Doc 04 §2.2. Staff name the partner; a partner books for itself, only when self booking is
         *     enabled globally and for it (`403` `booking_not_allowed`). Broken booking rules answer
         *     `422` with field errors (an unknown partner `404`); a policy number this partner already booked `409`
         *     `duplicate_policy_number`; one booked by another partner the generic `422`
         *     `booking_rejected`; a policy already renewed `409` `already_renewed`. A booking never
         *     repeats: the partner, insurer and policy number are unique (doc 06 §1). A repeat of a
         *     booking that was made, with or without the same `Idempotency-Key`, answers `409`
         *     `duplicate_policy_number`, not the first policy; the client reads that one back from
         *     `GET /policies` with `filter[q]` set to the policy number. *(confirm)* OQ-71: POL-02
         *     rule 5 asks for the first result.
         *
         */
        post: operations["policiesBookPolicy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policies/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * The import template
         * @description An empty CSV file with the column headers the import reads.
         */
        get: operations["policiesGetImportTemplate"];
        put?: never;
        /**
         * Import policies from a CSV or XLSX file
         * @description Books each row through the rules of a single booking, each in its own transaction. A dry
         *     run (the default) makes the same bookings and rolls each back. Unknown or missing columns,
         *     an unreadable file, no rows or more than 5000 answer `422` (`errors.file`). The row report
         *     is read from `GET /import-jobs/{id}`.
         *
         */
        post: operations["policiesImportPolicies"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/import-jobs/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description The `job_id` of the import. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        /**
         * State and row report of an import
         * @description The result is kept for 30 days. A job that is not kept, or a caller who is not operations, answers `404`.
         */
        get: operations["policiesGetImportJob"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/extract/policy": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Read a stored policy file into a booking draft
         * @description Starts the job that reads a policy file (a `current_policy` or `prior_policy` document of a policy, scanned clean) into a booking draft for a person to check (AI-1). Nothing is booked. Off by default: `403` `feature_disabled` while AI-1 is off or not configured; a file not scanned clean yet is `409` `document_not_scanned`; another document is `422`. The draft is read from `GET /extract/policy/{id}`. A partner may when booking is enabled for it.
         */
        post: operations["policiesExtractPolicy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/extract/policy/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description The `job_id` of the extraction. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        /**
         * State and draft of a policy file extraction
         * @description For the user who started it; the draft is kept for 24 hours, then `404`. A job that ended without a draft answers its problem: `502` `extraction_failed` when the file or the model could not be read, `403` `feature_disabled` when AI-1 was switched off first.
         */
        get: operations["policiesGetPolicyExtraction"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policies/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        /**
         * Read a policy
         * @description The policy with its policyholder. A partner reads its own.
         */
        get: operations["policiesGetPolicy"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Correct a policy
         * @description Audited; partner, insurer and line of business stay as booked. A cancelled policy answers
         *     `409` `invalid_transition`; broken rules `422`; a number booked by another partner the
         *     generic `422` `booking_rejected`. Commission follows the change.
         *
         */
        patch: operations["policiesCorrectPolicy"];
        trace?: never;
    };
    "/policies/{id}/endorse": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Endorse a policy from a date
         * @description The same changes and refusals as a correction, with an effective date and a reason (doc 04 §3.5).
         */
        post: operations["policiesEndorsePolicy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policies/{id}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Cancel a policy
         * @description The date must lie within the policy period (`422` `errors.cancelled_on`); an already
         *     cancelled policy answers `409` `invalid_transition`. Commission follows as a reversal.
         *
         */
        post: operations["policiesCancelPolicy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policies/{id}/documents": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        /**
         * List a policy's documents
         * @description Every version, newest first.
         */
        get: operations["policiesListDocuments"];
        put?: never;
        /**
         * Upload a policy document
         * @description One PDF, JPEG or PNG file of at most 5 MB. `rc` and `vehicle_photo` belong to a motor
         *     policy only. A partner adds to its own policies while it may book (`403`
         *     `booking_not_allowed`).
         *
         */
        post: operations["policiesUploadDocument"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policyholders": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List policyholders
         * @description Newest first, anonymised ones left out. A partner sees its own.
         */
        get: operations["policiesListPolicyholders"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/policyholders/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policyholder id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        /**
         * Read a policyholder
         * @description A partner reads its own.
         */
        get: operations["policiesGetPolicyholder"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/renewals": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List policies that end
         * @description By end date, then id. Without dates: what ended in the last 30 days and what ends in the
         *     next 60. `open` is `due` or `quoted`. `403` `module_unavailable` when renewals are off.
         *
         */
        get: operations["financeListRenewals"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/renewals/totals": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Count renewals by state
         * @description The same window as the list; lost ones also by reason.
         */
        get: operations["financeGetRenewalTotals"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/renewals/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        /**
         * Read the renewal of a policy
         * @description The state of one policy that ends.
         */
        get: operations["financeGetRenewal"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/renewals/{id}/quote": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Link a saved quote to a renewal
         * @description The quote must be the caller's own saved quote (staff: any), else `422`
         *     `errors.quote_id`. A renewed policy answers `409` `already_renewed`.
         *
         */
        post: operations["financeQuoteRenewal"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/renewals/{id}/lost": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Mark a renewal lost
         * @description A reason from the list; `other` needs a note. A renewed policy answers `409` `already_renewed`.
         */
        post: operations["financeMarkRenewalLost"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/renewals/{id}/reopen": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Reopen a renewal
         * @description Clears the linked quote and the lost reason. A renewed policy answers `409` `already_renewed`.
         */
        post: operations["financeReopenRenewal"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-rules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List commission rule versions
         * @description Newest first, at most 500. `403` `module_unavailable` when commissions are off.
         */
        get: operations["financeListCommissionRules"];
        put?: never;
        /**
         * Propose a commission rule version
         * @description A new series, or a new version in `rule_series_id`, valid from a date. It changes nothing
         *     until another person approves it. Partner and kind of partner exclude each other; vehicle
         *     dimensions are for motor only; the percentages must fit the basis.
         *
         */
        post: operations["financeCreateCommissionRule"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-rules/{id}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Rule version id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Approve a commission rule version
         * @description Maker ≠ checker (`409` `maker_checker_violation`); needs step-up `rule_approve`. The
         *     version in force ends where this one starts; an approved version covering the date
         *     answers `409` `rule_overlap`, an approved rule `409` `conflict`.
         *
         */
        post: operations["financeApproveCommissionRule"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-rules/resolve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Which rule applies to a policy (dry run)
         * @description The winning rule, no rule with its reason, or the two rules that tie on scope,
         *     specificity and priority, with up to 20 candidates best first. Nothing is posted.
         *
         */
        post: operations["financeResolveCommissionRule"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-entries": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List ledger entries
         * @description Newest first; a partner sees its own, without the reason. `filter[fy]` is the financial
         *     year of the commission period (`2026-27`); `filter[state]` the settlement state.
         *
         */
        get: operations["financeListCommissionEntries"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-entries/adjustments": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post an adjustment entry
         * @description A signed, non-zero amount with a reason; TDS and GST are worked out as for an accrual.
         *     No tax profile or rate on the day answers `409` `tax_profile_missing` or
         *     `tax_rate_missing`.
         *
         */
        post: operations["financePostAdjustment"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-recoverables": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List what cut and pay left owing
         * @description Newest first; a partner sees its own. A positive amount is owed by the partner, a negative one to it.
         */
        get: operations["financeListRecoverables"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-recoverables/{id}/settle": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Recoverable id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Record that a receivable was paid outside the payouts
         * @description Once per receivable (`409` again); `settled_on` lies between the day it was owed and today
         *     (`422`). An amount taken off a payout is settled by that payout (`409`). No money is moved.
         *
         */
        post: operations["financeSettleRecoverable"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/commission-entries/{id}/recompute": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Entry id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Work out the commission of an entry's policy again
         * @description Posts a reversal and a new accrual where the result differs; entries are never updated.
         *     An adjustment has no policy (`409`); a tie of rules answers `409` `rule_tie`; no tax
         *     profile or rate `409` `tax_profile_missing` or `tax_rate_missing`.
         *
         */
        post: operations["financeRecomputeEntry"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List payouts
         * @description Newest first. `403` `module_unavailable` when payouts are off.
         */
        get: operations["financeListPayoutBatches"];
        put?: never;
        /**
         * Create a draft payout
         * @description Takes the partner's unbatched `payout` entries up to the end of the period. A payout
         *     already in progress answers `409`; nothing payable `422` `nothing_payable`; a partner
         *     that is not active `409` `partner_on_hold`. An entry is paid in one payout only (the
         *     unique entry of each item, doc 06 §1). A repeat of a create that was made, with or
         *     without the same `Idempotency-Key`, answers `409` `conflict` (the payout in progress), not
         *     the first draft; the client reads that one back from `GET /payout-batches` with
         *     `filter[partner]` and `filter[status]=draft`. *(confirm)* OQ-71.
         *     A partner whose bank account is not verified answers `409` `bank_not_verified` (OQ-83).
         *
         */
        post: operations["financeCreatePayoutBatch"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        /**
         * Read a payout
         * @description The payout with its frozen invoice (null before approval) and its entries.
         */
        get: operations["financeGetPayoutBatch"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches/{id}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Approve a payout
         * @description Maker ≠ checker; needs step-up `payout_approve`. Freezes the total, draws the gapless
         *     invoice number and stores the invoice. Refusals: `409` `invalid_transition`,
         *     `maker_checker_violation`, `bank_not_verified`, `settings_incomplete`,
         *     `tax_profile_missing`; `422` `nothing_payable`.
         *
         */
        post: operations["financeApprovePayoutBatch"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches/{id}/reference": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Record the reference of the payment
         * @description The payment was made in another system; this settles an approved payout. Needs step-up
         *     `payout_approve`. `paid_on` lies between the approval and today (`422`); the reference
         *     already recorded for another payout of the partner answers `409` `duplicate_reference`.
         *     A reference used for another partner is a warning.
         *
         */
        post: operations["financeRecordPayoutReference"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches/{id}/clear-reference": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Clear the reference of a payment
         * @description Opens a settled payout again, back to `approved`. Needs step-up `payout_approve`; a payout with no reference answers `409` `invalid_transition`.
         */
        post: operations["financeClearPayoutReference"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches/{id}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Cancel a draft payout
         * @description Draft only (`409` `invalid_transition`); its entries go back to waiting.
         */
        post: operations["financeCancelPayoutBatch"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches/{id}/export": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        /**
         * The worksheet of a payout
         * @description One row per entry of the payout, as an XLSX or CSV file. Audited.
         */
        get: operations["financeExportPayoutBatch"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/payout-batches/{id}/invoice": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        /**
         * Signed link to the invoice PDF of a payout
         * @description Rendered from the frozen invoice of an approved payout; there is no separate invoice
         *     resource. `202` while it is being made; a payout not approved yet answers `409`, one
         *     whose document could not be made `409` `pdf_failed`.
         *
         */
        get: operations["financeGetPayoutInvoice"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tax-rates": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List TDS and commission-GST rates
         * @description Every dated row, by key and latest first. A key that does not apply is `-`.
         */
        get: operations["financeListTaxRates"];
        put?: never;
        /**
         * Add a dated tax rate
         * @description Closes the open row of the same key at `valid_from` and adds the new one; rows are never
         *     edited in place. Needs step-up `rule_approve`. A rate already covering that date answers
         *     `409` `rate_overlap`.
         *
         */
        post: operations["financeAddTaxRate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tax-rates/{id}/close": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Tax rate row id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Close an open tax rate
         * @description Ends an open row on a date after its start; any other row answers `409`.
         */
        post: operations["financeCloseTaxRate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/reports/{name}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description The report. */
                name: components["schemas"]["ReportName"];
            };
            cookie?: never;
        };
        /**
         * Run a report for a period
         * @description Role-scoped: each report names the roles that may run it (`403` otherwise); a partner
         *     gets its own rows. JSON pages, or the whole report as a CSV or XLSX file (at most
         *     50 000 rows, else `422` `errors.to`; audited). The period is at most three years.
         *
         */
        get: operations["financeGetReport"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/dashboard/{name}": {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description The dashboard. */
                name: components["schemas"]["DashboardName"];
            };
            cookie?: never;
        };
        /**
         * KPI tiles and a trend for a period
         * @description Role-scoped like the reports; a partner gets its own figures. The trend has one point per
         *     day up to two months, per calendar month beyond. The period is at most three years.
         *
         */
        get: operations["adminGetDashboard"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** @enum {string} */
        ModuleName: "calculator" | "quotations" | "partners" | "policies" | "commissions" | "payouts" | "renewals" | "crm" | "extraction" | "reporting" | "billing";
        Modules: components["schemas"]["ModuleName"][];
        ModuleSettings: {
            revision: number;
            configured: components["schemas"]["Modules"];
            effective: components["schemas"]["Modules"];
            affected?: components["schemas"]["Modules"];
        };
        /**
         * Format: uuid
         * @description UUID (v7 for server-minted ids).
         */
        Uuid: string;
        /**
         * Format: date
         * @description Calendar date, `YYYY-MM-DD`.
         */
        IsoDate: string;
        /**
         * Format: date-time
         * @description Instant in UTC, ISO-8601 with `Z`.
         */
        Timestamp: string;
        /** @description Amount in INR with exactly 2 decimal places. Never a JSON number. */
        Money: string;
        /** @description Percentage with exactly 3 decimal places. Never a JSON number. */
        Percent: string;
        /** @description Amount in INR entered by the user, a decimal string with at most 2 decimal places. */
        MoneyInput: string;
        /** @description Percentage entered by the user, a decimal string with at most 3 decimal places. */
        PercentInput: string;
        /** @description RFC 9457 problem details with the extension members `code`, `errors` and `request_id`.
         *      */
        Problem: {
            /** @description URI reference that identifies the problem type; `about:blank` when none. */
            type: string;
            /** @description Short summary of the problem type. */
            title: string;
            /** @description The HTTP status of this response. */
            status: number;
            /** @description Explanation specific to this occurrence. Never internal detail. */
            detail?: string;
            /** @description Stable machine-readable code, for example `validation_failed`, `not_found`,
             *     `step_up_required`, `no_active_rate_card`.
             *      */
            code: string;
            /** @description Field errors, field path to messages (for example `inputs.zone`). */
            errors?: {
                [key: string]: string[];
            };
            /** @description Id of the request, also in the server logs. */
            request_id: string;
        };
        /** @description Paging information of a list. */
        ListMeta: {
            /** @description Cursor for `page[after]`; null on the last page. */
            next: string | null;
            /** @description Total number of matching items, where the list can give it. */
            total?: number;
        };
        /**
         * @description Vehicle class slug.
         * @enum {string}
         */
        VehicleClassCode: "two-wheeler" | "two-wheeler-pcv" | "private-car" | "pcv-taxi" | "pcv-three-wheeler" | "pcv-bus" | "gcv-three-wheeler" | "gcv-four-wheeler" | "misc-d";
        /**
         * @description Policy variant of the engine; the cover type of a stored quote has the same values.
         * @enum {string}
         */
        PolicyVariant: "comprehensive" | "liability_only" | "own_damage_only";
        /**
         * @description Declared rounding policy of a calculation.
         * @enum {string}
         */
        RoundingPolicy: "LINE_HALF_UP" | "END_HALF_UP" | "WHOLE_RUPEE_HALF_UP";
        /**
         * @description Name of a lookup set.
         * @enum {string}
         */
        LookupSet: "zones" | "fuels" | "ncb-options" | "loading-options" | "cover-types" | "document-types" | "states";
        /** @description Public application configuration from the site settings. */
        AppConfig: {
            /** @description A client older than this reloads to the current build. */
            min_client_version: string;
            /** @description When true every client reloads to the current build. */
            force_reload: boolean;
            /** @description Banner image. */
            banner_url?: string | null;
            /** @description Brand name. */
            site_name: string;
            /** @description Theme colour of the PWA. */
            theme_color: string;
            /** @description Background colour of the PWA. */
            background_color?: string;
            /** @description Brand logo. */
            logo_url?: string | null;
            /** @description PWA icons. */
            icon_urls: string[];
            /** @description Support contact. */
            support?: {
                [key: string]: unknown;
            };
            /** @description Grievance redressal officer contact. */
            grievance_officer?: {
                [key: string]: unknown;
            };
            /** @description IRDAI licence disclosure. */
            irdai_license?: string | null;
            /** @description Terms and conditions. */
            terms_url?: string | null;
            /** @description Privacy notice. */
            privacy_url?: string | null;
            /** @description Version of the privacy notice that consent is tied to. */
            notice_version?: string;
            /** @description Whether a sign-in code may be sent by e-mail (`notifications.email_otp_enabled`); the sign-in page offers it only then. */
            email_otp_enabled?: boolean;
            /** @description Locale the client starts in (`i18n.locale_config`), one of `active_locales`. */
            default_locale?: string;
            /** @description Locales the client offers (`i18n.locale_config`). */
            active_locales?: string[];
            /** @description Optional landing page (`branding.landing_config`). */
            landing?: {
                /** @description Whether the landing page is shown. */
                enabled: boolean;
                /** @description Address of the landing page; null when there is none. */
                url: string | null;
            };
        };
        /** @description An insurer of the master list. */
        Insurer: {
            id: components["schemas"]["Uuid"];
            /** @description Display name. */
            name: string;
            /** @description Stable code; it never changes when the insurer is renamed. */
            slug: string;
            /** @description Short-lived signed URL of the logo. */
            logo_url?: string;
            /** @description Lines of business the insurer serves. */
            lobs: ("motor" | "health" | "non_motor")[];
            /** @description Sent only when staff ask with `include_inactive=true`. */
            is_active?: boolean;
        };
        /** @description One page of insurers. */
        InsurerList: {
            data: components["schemas"]["Insurer"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description One of the nine vehicle classes. */
        VehicleClass: {
            code: components["schemas"]["VehicleClassCode"];
            /** @description Display label. */
            label: string;
            /** @description Display order. */
            sort: number;
        };
        /** @description One page of vehicle classes. */
        VehicleClassList: {
            data: components["schemas"]["VehicleClass"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description Capability schema of a vehicle class (doc 03 §3): field definitions, options, limits,
         *     dependencies, defaults.
         *      */
        VehicleClassSchema: {
            [key: string]: unknown;
        };
        /** @description One lookup set. */
        Lookup: {
            /** @description The values of the set; the shape depends on the set. */
            data: unknown;
        };
        /** @description The tariff in force on one IST date: rate card, regulatory guideline and insurer override
         *     cards, all published. Amounts and rates inside are decimal strings.
         *      */
        TariffBundle: {
            on: components["schemas"]["IsoDate"];
            /** @description Allow explicit no-claim bonus transfer for eligible new vehicles. */
            ncb_transfer_enabled: boolean;
            rate_card_rounding: components["schemas"]["RoundingPolicy"];
            /** @description Rounding by insurer ID for applicable published overrides only. */
            insurer_rounding: {
                [key: string]: components["schemas"]["RoundingPolicy"];
            };
            /** @description The published rate card valid on the date. */
            rate_card: {
                [key: string]: unknown;
            };
            /** @description The published regulatory guideline with its override and disclosure rules. */
            guideline: {
                [key: string]: unknown;
            };
            /** @description Published insurer override cards valid on the date, keyed by insurer id. */
            insurer_overrides: {
                [key: string]: {
                    [key: string]: unknown;
                };
            };
        };
        /** @description One add-on; exactly one of the three members is given. */
        AddonInput: {
            amount?: components["schemas"]["MoneyInput"];
            pct_of_idv?: components["schemas"]["PercentInput"];
            pct_of_od?: components["schemas"]["PercentInput"];
        };
        /** @description Engine inputs (doc 03 §2). Which members a vehicle class and policy variant accept comes
         *     from the capability schema; a member the class does not offer is refused, not dropped.
         *      */
        QuoteInputs: {
            /**
             * @description Tariff zone.
             * @enum {string}
             */
            zone?: "A" | "B" | "C";
            /**
             * @description Fuel of the request vocabulary.
             * @enum {string}
             */
            fuel?: "non-ev" | "ev" | "bio-fuel";
            /**
             * @description Age rounded up to whole years; `new` is a vehicle not yet registered.
             * @enum {unknown}
             */
            vehicle_age: "new" | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | "over10";
            /** @description Engine capacity band, for a non-electric vehicle. */
            cc_band?: number;
            /** @description Power output band, for an electric vehicle. */
            kw_band?: number;
            /** @description Subclass of the vehicle class, where the class has one. */
            subclass?: string;
            /** @description Gross vehicle weight in kilograms. */
            gvw_kg?: number;
            /** @description Type of miscellaneous vehicle. */
            miscd_type?: string;
            insured_value?: components["schemas"]["MoneyInput"];
            /** @description Explicit transfer on an eligible new vehicle. Omit unless enabled by the tariff. */
            ncb_transfer?: boolean;
            /** @description No-claim bonus, one of the rate card's options. */
            ncb_pct?: number;
            /** @description Loading or discount on own damage. */
            adjustment?: {
                /** @enum {string} */
                type: "loading" | "discount";
                pct: components["schemas"]["PercentInput"];
            };
            /** @description Voluntary deductible, one of the rate card's options. */
            voluntary_deductible?: number;
            /** @description Add-on covers by code. */
            addons?: {
                zero_dep?: components["schemas"]["AddonInput"];
                engine_protector?: components["schemas"]["AddonInput"];
                consumable?: components["schemas"]["AddonInput"];
                rti?: components["schemas"]["AddonInput"];
                towing_rsa?: components["schemas"]["AddonInput"];
                ncb_protect?: components["schemas"]["AddonInput"];
                ev_battery_protect?: components["schemas"]["AddonInput"];
            };
            accessories_value?: components["schemas"]["MoneyInput"];
            /** @description CNG or LPG kit. */
            cng_lpg_kit?: {
                /** @enum {string} */
                type: "none" | "inbuilt" | "external";
                kit_value?: components["schemas"]["MoneyInput"];
            };
            cpa_amount?: components["schemas"]["MoneyInput"];
            /** @description Personal accident cover for the pillion rider. */
            pillion_pa?: boolean;
            /** @description Legal liability to a paid driver (IMT 28). */
            paid_driver?: boolean;
            /** @description Passenger cover; the members used depend on the vehicle class. */
            passenger_cover?: {
                required?: boolean;
                count?: number;
                /** @description Sum insured per passenger, one of the rate card's options. */
                pa_sum_insured?: number;
            };
            /** @description Number of paid drivers, conductors, cleaners or employees covered. */
            ll_employees?: number;
            /** @description Geographical area extension (IMT 1). */
            geo_extension?: boolean;
            /** @description IMT 23 cover. */
            imt23?: boolean;
            /** @description Endorsements of miscellaneous vehicles. */
            miscd_imt?: {
                /** @enum {string} */
                imt34?: "od" | "net" | "tp";
                imt44?: boolean;
                imt46?: {
                    passengers: number;
                };
                imt47?: boolean;
            };
        };
        /** @description A calculation request. */
        CalculateRequest: {
            vehicle_class: components["schemas"]["VehicleClassCode"];
            policy_variant: components["schemas"]["PolicyVariant"];
            insurer_id?: components["schemas"]["Uuid"];
            rounding?: components["schemas"]["RoundingPolicy"];
            as_of?: components["schemas"]["IsoDate"];
            inputs: components["schemas"]["QuoteInputs"];
        };
        /** @description A calculation request plus the identifiers of a saved quote. Client totals are not part
         *     of it: the server recalculates.
         *      */
        QuoteCreateRequest: {
            vehicle_class: components["schemas"]["VehicleClassCode"];
            policy_variant: components["schemas"]["PolicyVariant"];
            insurer_id?: components["schemas"]["Uuid"];
            rounding?: components["schemas"]["RoundingPolicy"];
            as_of?: components["schemas"]["IsoDate"];
            inputs: components["schemas"]["QuoteInputs"];
            client_request_id: components["schemas"]["Uuid"];
            source_workspace_id: components["schemas"]["Uuid"];
            source_card_id: components["schemas"]["Uuid"];
            /** @description Name of the insured, for the quote document. */
            insured_name?: string;
            /** @description Vehicle registration number, for the quote document. */
            vehicle_no?: string;
        };
        /** @description One premium line. */
        Line: {
            /** @description Line code. */
            code: string;
            /** @description English default label of the line code. */
            label?: string;
            /**
             * @description Own damage, third party or other.
             * @enum {string}
             */
            section: "OD" | "TP" | "OTHER";
            /** @description Code of the guideline's disclosure section the line is shown under; `payable` on the `round_off` line, which adjusts the payable total and is in no disclosure section total. */
            disclosure_section: string;
            base?: components["schemas"]["Money"];
            rate?: components["schemas"]["Percent"];
            amount: components["schemas"]["Money"];
            /** @description Tax group of the line. */
            tax_group?: string;
            /** @description The rate cell used is flagged for review. */
            is_review_required?: boolean;
        };
        /** @description Total of one disclosure section of the regulatory guideline. */
        DisclosureSectionTotal: {
            code: string;
            label: string;
            amount: components["schemas"]["Money"];
            is_mandatory: boolean;
            is_option_form_required?: boolean;
        };
        /** @description GST of one tax group. */
        TaxGroupTotal: {
            group: string;
            base: components["schemas"]["Money"];
            rate: components["schemas"]["Percent"];
            amount: components["schemas"]["Money"];
        };
        /** @description Totals of a calculation; exact sums of the lines. */
        Totals: {
            total_od: components["schemas"]["Money"];
            total_tp: components["schemas"]["Money"];
            disclosure_sections: components["schemas"]["DisclosureSectionTotal"][];
            net_premium: components["schemas"]["Money"];
            gst: components["schemas"]["TaxGroupTotal"][];
            gst_total: components["schemas"]["Money"];
            final_premium: components["schemas"]["Money"];
        };
        /** @description What a calculation was priced with. */
        CalcMeta: {
            /** @description Engine version. */
            engine: string;
            /** @description Code of the rate card. */
            rate_card: string;
            rate_card_checksum: string;
            /** @description Code of the regulatory guideline. */
            guideline: string;
            guideline_checksum: string;
            insurer_id: components["schemas"]["Uuid"] | null;
            /** @description Code of the insurer override card used, if any. */
            insurer_override: string | null;
            insurer_override_checksum?: string | null;
            /** @enum {string} */
            pricing_source: "base_tariff" | "insurer_override";
            as_of: components["schemas"]["IsoDate"];
            rounding: components["schemas"]["RoundingPolicy"];
            /** @constant */
            currency: "INR";
        };
        /** @description Result of a calculation (doc 03 §8). */
        CalcResult: {
            meta: components["schemas"]["CalcMeta"];
            /** @description Echo of the validated request. */
            inputs: {
                [key: string]: unknown;
            };
            lines: components["schemas"]["Line"][];
            totals: components["schemas"]["Totals"];
            /** @description Non-blocking notes only; an invalid combination is an error. */
            warnings: string[];
        };
        /** @description A shared calculation request and two to four columns. */
        ComparisonRequest: {
            vehicle_class: components["schemas"]["VehicleClassCode"];
            policy_variant: components["schemas"]["PolicyVariant"];
            rounding?: components["schemas"]["RoundingPolicy"];
            as_of?: components["schemas"]["IsoDate"];
            inputs: components["schemas"]["QuoteInputs"];
            columns: {
                rounding?: components["schemas"]["RoundingPolicy"];
                insurer_id?: components["schemas"]["Uuid"];
                /** @description Cover and add-on inputs of this column, merged over `inputs`. */
                overrides?: {
                    [key: string]: unknown;
                };
            }[];
        };
        /** @description One entry per requested column, in request order. */
        ComparisonResult: {
            columns: (components["schemas"]["CalcResult"] | components["schemas"]["Problem"])[];
        };
        /** @description A saved quote; an immutable snapshot of the server's calculation. */
        Quote: {
            id: components["schemas"]["Uuid"];
            rate_card_id: components["schemas"]["Uuid"];
            rate_card_checksum: string;
            guideline_id: components["schemas"]["Uuid"];
            guideline_checksum?: string;
            insurer_id?: components["schemas"]["Uuid"];
            insurer_override_id?: components["schemas"]["Uuid"];
            insurer_override_checksum?: string;
            engine_version: string;
            rounding_policy: components["schemas"]["RoundingPolicy"];
            as_of?: components["schemas"]["IsoDate"];
            lines: components["schemas"]["Line"][];
            total_od: components["schemas"]["Money"];
            total_tp: components["schemas"]["Money"];
            disclosure_sections: components["schemas"]["DisclosureSectionTotal"][];
            net_premium: components["schemas"]["Money"];
            /** @description Tax groups frozen on the saved quote, when available. */
            gst?: components["schemas"]["TaxGroupTotal"][];
            gst_total: components["schemas"]["Money"];
            final_premium: components["schemas"]["Money"];
            /** @description State of the quote PDF. */
            pdf: {
                /** @enum {string} */
                status: "pending" | "ready" | "failed";
            };
            created_at?: components["schemas"]["Timestamp"];
        };
        /** @description A quote in the history list. */
        QuoteSummary: {
            id: components["schemas"]["Uuid"];
            vehicle_class: components["schemas"]["VehicleClassCode"];
            cover_type: components["schemas"]["PolicyVariant"];
            insurer_id?: components["schemas"]["Uuid"];
            insured_name?: string;
            vehicle_no?: string;
            final_premium: components["schemas"]["Money"];
            created_at: components["schemas"]["Timestamp"];
            valid_until: components["schemas"]["IsoDate"];
            /** @description Who saved the quote; for staff only. */
            owner?: {
                user_id: components["schemas"]["Uuid"];
                full_name: string | null;
            };
        };
        /** @description One page of quotes. */
        QuoteList: {
            data: components["schemas"]["QuoteSummary"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description Signed link to the quote PDF. */
        QuotePdfLink: {
            /** @description Signed URL, valid for 10 minutes. */
            url: string;
            expires_at: components["schemas"]["Timestamp"];
        };
        /** @description Result of a QR verification. Never holds personal data. */
        QuoteVerification: {
            valid: boolean;
            expired?: boolean;
            quote_date?: components["schemas"]["IsoDate"];
            valid_until?: components["schemas"]["IsoDate"];
            vehicle_class?: components["schemas"]["VehicleClassCode"];
            rate_card_checksum?: string;
            final_premium?: components["schemas"]["Money"];
        };
        /** @description Where to share the quote. */
        QuoteShareRequest: {
            /** @enum {string} */
            channel: "whatsapp" | "email" | "link";
            /** @description Indian mobile number or e-mail address of the recipient; not for `link`. */
            to?: string;
            /** @description Days the link works, up to the maximum of the site settings. The default of the settings when absent. */
            expires_in_days?: number;
        };
        /** @description Outcome of a share. */
        QuoteShareResult: {
            /** @description Link for the device to open (`whatsapp`). */
            deep_link?: string;
            /** @description The message was handed to the mail channel (`email`). */
            sent?: boolean;
            /** @description The link itself (`link`). */
            url?: string;
            expires_at?: components["schemas"]["Timestamp"];
        };
        /** @description The links of a quote that work now, and how long a link may last. */
        QuoteShareList: {
            data: {
                id: components["schemas"]["Uuid"];
                /** @enum {string} */
                channel: "whatsapp" | "email" | "link";
                created_at: components["schemas"]["Timestamp"];
                expires_at: components["schemas"]["Timestamp"];
                opened_count: number;
            }[];
            limits: {
                default_days: number;
                max_days: number;
            };
        };
        /** @description Draft of a policy booking prefilled from a quote. Nothing is booked by it. */
        PolicyPrefill: {
            source_quote_id: components["schemas"]["Uuid"];
            vehicle_class: components["schemas"]["VehicleClassCode"];
            cover_type: components["schemas"]["PolicyVariant"];
            insurer_id?: components["schemas"]["Uuid"];
            total_od: components["schemas"]["Money"];
            total_tp: components["schemas"]["Money"];
            net_premium: components["schemas"]["Money"];
            insured_name?: string;
            vehicle_no?: string;
        };
        /**
         * @description Stored lifecycle status. `draft → validated → published`, no way back.
         * @enum {string}
         */
        TariffStatus: "draft" | "validated" | "published";
        /** @description Unique code of a tariff document, fixed at creation. */
        TariffCode: string;
        /** @description Header of a rate card, guideline or insurer override. `state` is derived from
         *     `valid_during` against the IST date: `scheduled`, `active` and `retired` are published cards.
         *      */
        TariffHeader: {
            id: components["schemas"]["Uuid"];
            code: components["schemas"]["TariffCode"];
            status: components["schemas"]["TariffStatus"];
            /**
             * @description Derived state on today's IST date.
             * @enum {string}
             */
            state: "draft" | "validated" | "scheduled" | "active" | "retired";
            created_by_user_id: components["schemas"]["Uuid"];
            approved_by_user_id?: components["schemas"]["Uuid"];
            valid_from?: components["schemas"]["IsoDate"];
            valid_to?: components["schemas"]["IsoDate"];
            /** @description SHA-256 of the canonical content, set at validation. */
            checksum?: string;
            /** @description Where the content comes from (circular, filing, workbook). */
            source_reference?: string;
            insurer_id?: components["schemas"]["Uuid"];
            guideline_id?: components["schemas"]["Uuid"];
            rounding_policy?: components["schemas"]["RoundingPolicy"];
            /** @description Rate cards only. Allows an explicit NCB transfer on an eligible new vehicle. */
            ncb_transfer_enabled?: boolean;
        };
        /** @description One page of tariff document headers. */
        TariffHeaderPage: {
            data: components["schemas"]["TariffHeader"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description A header with every content table of the document, in stored column names. */
        TariffDocument: {
            /** @description Rate card: `bands`, `own_damage_rates`, `third_party_amounts`, `parameters`, `tax_rules`.
             *     Guideline: `override`, `disclosure`. Insurer override: `od`, `parameters`.
             *      */
            content: {
                [key: string]: Record<string, never>[];
            };
        } & components["schemas"]["TariffHeader"];
        /** @description Where the content comes from (circular, filing, workbook). */
        TariffSource: string;
        /** @description A new rate card draft. Options are fixed for the life of the card. */
        RateCardDraft: {
            rate_card_code: components["schemas"]["TariffCode"];
            source_reference?: components["schemas"]["TariffSource"];
            /**
             * @description Allow an explicit NCB transfer on an eligible new vehicle.
             * @default false
             */
            ncb_transfer_enabled: boolean;
            rounding_policy?: components["schemas"]["RoundingPolicy"];
        };
        /** @description A new regulatory guideline draft. */
        GuidelineDraft: {
            guideline_code: components["schemas"]["TariffCode"];
            source_reference?: components["schemas"]["TariffSource"];
        };
        /** @description A new insurer override draft for an active motor insurer and a published guideline. */
        InsurerOverrideDraft: {
            override_code: components["schemas"]["TariffCode"];
            source_reference?: components["schemas"]["TariffSource"];
            insurer_id: components["schemas"]["Uuid"];
            guideline_id: components["schemas"]["Uuid"];
            rounding_policy?: components["schemas"]["RoundingPolicy"];
        };
        /** @description A code or key of a content row. */
        TariffKey: string;
        /** @description A vehicle class code, or `*` for every class. */
        TariffClassOrAny: string;
        /** @description Decimal bound with at most 3 decimal places. */
        TariffBound: string | null;
        /** @description The complete override and disclosure rules of a draft guideline. */
        GuidelineRules: {
            override: {
                vehicle_class_code: components["schemas"]["TariffClassOrAny"];
                /** @enum {string} */
                target_kind: "own_damage_rate" | "od_discount_percent" | "third_party_amount" | "parameter" | "tax_rule" | "capability";
                target_key: components["schemas"]["TariffKey"];
                /** @enum {string} */
                mutability: "locked" | "bounded" | "overridable";
                min_value?: components["schemas"]["TariffBound"];
                max_value?: components["schemas"]["TariffBound"];
                rule_note?: string | null;
            }[];
            disclosure: {
                vehicle_class_code: components["schemas"]["TariffClassOrAny"];
                premium_line_code: components["schemas"]["TariffKey"];
                disclosure_section_code: components["schemas"]["TariffKey"];
                disclosure_section_label: components["schemas"]["TariffKey"];
                sort_order: number;
                is_mandatory: boolean;
                is_option_form_required: boolean;
            }[];
        };
        /** @description The complete own-damage and parameter rows of a draft insurer override. `-` matches any value. */
        OverrideRows: {
            od: {
                vehicle_class_code: components["schemas"]["VehicleClassCode"];
                /**
                 * @default -
                 * @enum {string}
                 */
                registration_zone: "-" | "A" | "B" | "C";
                /**
                 * @default -
                 * @enum {string}
                 */
                powertrain: "-" | "electric" | "non_electric" | "bio_fuel";
                tariff_subclass?: components["schemas"]["TariffKey"];
                vehicle_age_slab?: components["schemas"]["TariffKey"];
                band_code?: components["schemas"]["TariffKey"];
                /** @enum {string} */
                override_mode: "rate_percent" | "discount_percent";
                /** @description Percentage with at most 3 decimal places. */
                override_value: string;
            }[];
            parameters: {
                vehicle_class_code: components["schemas"]["TariffClassOrAny"];
                parameter_key: components["schemas"]["TariffKey"];
                parameter_value: string;
                /** @enum {string} */
                value_unit: "rupees" | "percent" | "count" | "kg";
            }[];
        };
        /** @description Empty body. Validation reads the stored draft. */
        TariffReview: Record<string, never>;
        /** @description One validation finding. */
        TariffFinding: {
            rule: string;
            /** @enum {string} */
            severity: "error" | "warning";
            table: string;
            key: string;
            message: string;
        };
        /** @description Result of a successful validation: the draft is now `validated` with this checksum.
         *     A draft with errors is refused with `validation_failed` instead; warnings never block.
         *      */
        TariffValidation: {
            errors: components["schemas"]["TariffFinding"][];
            warnings: components["schemas"]["TariffFinding"][];
            checksum: string;
        };
        /** @description First IST date on which the document applies. It closes the open predecessor at that date. */
        TariffPublication: {
            valid_from: components["schemas"]["IsoDate"];
        };
        /** @description IST validity of an insurer override, `[valid_from, valid_to)`; open ended without `valid_to`. */
        OverridePublication: {
            valid_from: components["schemas"]["IsoDate"];
            valid_to?: components["schemas"]["IsoDate"];
        };
        /** @description One cell that differs, keyed by table and primary key. */
        TariffDiffCell: {
            table: string;
            key: string;
            from?: string;
            to?: string;
            /** @description (to − from) / from × 100 at 3 dp, when both are numbers and `from` is not zero. */
            change_percent?: string;
        };
        /** @description Cells added, removed and changed against the baseline card, for human sign-off. */
        TariffDiff: {
            added: components["schemas"]["TariffDiffCell"][];
            removed: components["schemas"]["TariffDiffCell"][];
            changed: components["schemas"]["TariffDiffCell"][];
        };
        /** @description A CSV or XLSX file. One row per content row; a `table` column names its content table. */
        TariffImport: {
            /** @description The spreadsheet. */
            file: string;
        };
        /** @description Number of content rows now stored in the draft. */
        TariffImportResult: {
            rows: number;
        };
        /**
         * Format: binary
         * @description The bytes of a generated file; `Content-Disposition` names it.
         */
        FileBytes: string;
        /** @description Timestamp as the database prints it (`2026-12-22 04:30:00.123+00`). (confirm) Some MIS
         *     answers return the stored text, not the UTC `Z` form of convention 1.
         *      */
        StoredTimestamp: string;
        /** @description Amount in INR with exactly 2 decimal places, not negative. */
        AmountInput: string;
        /** @description Percentage from 0 to 100 with at most 3 decimal places (`12.5`). */
        RateInput: string;
        /**
         * @description Line of business of a policy or rule.
         * @enum {string}
         */
        LineOfBusiness: "motor" | "health" | "non_motor";
        /**
         * @description Fuel of a vehicle.
         * @enum {string}
         */
        FuelType: "petrol" | "diesel" | "cng_lpg" | "electric";
        /** @description A body with no members. */
        EmptyRequest: Record<string, never>;
        /** @description The reason of an action, kept in the audit log. */
        ReasonRequest: {
            reason: string;
        };
        /** @description Short-lived signed link to a stored document. */
        SignedDownload: {
            /** @description Signed URL. */
            url: string;
            expires_at: components["schemas"]["Timestamp"];
        };
        /** @description The document is still being made. */
        DocumentRendering: {
            /** @enum {string} */
            status: "rendering";
        };
        /** @description A stored document version (AP-10). Never its storage key. */
        DocumentRef: {
            document_id: components["schemas"]["Uuid"];
            owner: {
                /** @enum {string} */
                kind: "partner" | "policy" | "quote" | "batch";
                id: components["schemas"]["Uuid"];
            };
            document_type: string;
            version_number: number;
            media_type: string;
            size_bytes: number;
            content_sha256: string;
            /** @enum {string} */
            virus_scan_status: "pending" | "clean" | "infected" | "error";
            /** @enum {string} */
            status: "pending" | "verified" | "rejected";
            /** Format: uuid */
            verified_by_user_id: string | null;
            verified_at: components["schemas"]["StoredTimestamp"] | null;
            rejection_reason: string | null;
            /** Format: date */
            expires_on: string | null;
            uploaded_by_user_id: components["schemas"]["Uuid"];
            created_at: components["schemas"]["StoredTimestamp"];
        };
        /** @description The documents of one owner, newest version first. */
        DocumentList: {
            data: components["schemas"]["DocumentRef"][];
        };
        /** @description Verify a document, or reject it with a reason. */
        DocumentDecision: {
            /** @constant */
            status: "verified";
        } | {
            /** @constant */
            status: "rejected";
            reason: string;
        };
        /**
         * @description Kind of partner.
         * @enum {string}
         */
        PartnerType: "sales_person" | "dealer" | "advisor";
        /**
         * @description Status of the partner state machine (doc 04 §1.1).
         * @enum {string}
         */
        PartnerStatus: "draft" | "pending_kyc" | "rejected" | "active" | "inactive" | "suspended" | "terminated";
        /** @description A partner with the profile of its user. */
        Partner: {
            partner_id: components["schemas"]["Uuid"];
            partner_code: string;
            partner_type: components["schemas"]["PartnerType"];
            status: components["schemas"]["PartnerStatus"];
            /** Format: uuid */
            parent_partner_id: string | null;
            is_self_booking_enabled: boolean;
            is_solicitation_authorised: boolean;
            full_name: string | null;
            email_address: string | null;
            mobile_number: string | null;
            organisation_name: string | null;
            pin_code: string | null;
            user_status: string | null;
            created_at: components["schemas"]["Timestamp"];
            updated_at: components["schemas"]["Timestamp"];
        };
        /** @description One page of partners. */
        PartnerList: {
            data: components["schemas"]["Partner"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description The new partner and whether its invite was sent. */
        PartnerCreated: components["schemas"]["Partner"] & {
            invite_sent: boolean;
        };
        /** @description Whether the invite was sent. */
        InviteResult: {
            invite_sent: boolean;
        };
        /** @description A new partner; its user is created `invited`. */
        PartnerCreateRequest: {
            full_name: string;
            /** Format: email */
            email_address: string;
            mobile_number: string;
            pin_code: string;
            /**
             * @default sales_person
             * @enum {string}
             */
            partner_type: "sales_person" | "dealer" | "advisor";
        };
        /** @description Members to change. A partner may send `organisation_name` and `pin_code` only;
         *     `parent_partner_id` is for `super_admin`.
         *      */
        PartnerUpdateRequest: {
            organisation_name?: string | null;
            pin_code?: string;
            full_name?: string;
            partner_type?: components["schemas"]["PartnerType"];
            is_self_booking_enabled?: boolean;
            /** Format: uuid */
            parent_partner_id?: string | null;
        };
        /** @description The target status and the reason of the move. */
        PartnerStatusChange: {
            to: components["schemas"]["PartnerStatus"];
            reason: string;
        };
        /** @description KYC of a partner. PAN and bank account are masked; Aadhaar is the last four digits only. */
        PartnerKyc: {
            pan_masked: string;
            aadhaar_last_four_digits: string | null;
            bank_account_masked: string;
            ifsc_code: string;
            bank_name: string;
            account_holder_name: string;
            address_line_1: string;
            address_line_2: string | null;
            city: string;
            state_code: string;
            pin_code: string;
            licence_number: string | null;
            /** Format: date */
            licence_expires_on: string | null;
        };
        /** @description The masked KYC, `null` while none is recorded, and which proofs stand verified. */
        PartnerKycWithGates: {
            kyc: components["schemas"]["PartnerKyc"] | null;
            gates: {
                pan: boolean;
                bank: boolean;
                authority_to_solicit: boolean;
            };
        };
        /** @description KYC members to record. The first record needs `pan`, `bank_account_number`, `ifsc_code`,
         *     `bank_name`, `account_holder_name`, `address_line_1`, `city`, `state_code` and `pin_code`.
         *     No text member may hold a full Aadhaar number.
         *      */
        PartnerKycRequest: {
            pan?: string;
            aadhaar_last_four_digits?: string | null;
            bank_account_number?: string;
            ifsc_code?: string;
            bank_name?: string;
            account_holder_name?: string;
            address_line_1?: string;
            address_line_2?: string | null;
            city?: string;
            /** @description Two-digit GST state code. */
            state_code?: string;
            pin_code?: string;
            licence_number?: string | null;
            /** Format: date */
            licence_expires_on?: string | null;
        };
        /** @description One KYC file (PDF, JPEG or PNG, at most 5 MB) and its type. */
        PartnerDocumentUpload: {
            file: string;
            /** @enum {string} */
            document_type: "aadhaar" | "pan" | "licence" | "bank_passbook";
            expires_on?: components["schemas"]["IsoDate"];
        };
        /** @description A dated tax profile of a partner (`valid_to` exclusive, null while open). */
        TaxProfile: {
            tax_profile_id: components["schemas"]["Uuid"];
            /** @enum {string} */
            tax_category: "individual" | "company" | "huf" | "other";
            /** @enum {string} */
            pan_status: "valid" | "invalid" | "missing";
            tds_section: string;
            is_gst_registered: boolean;
            gstin: string | null;
            state_code: string;
            lower_deduction_certificate_number: string | null;
            lower_deduction_rate_percent: components["schemas"]["Percent"] | null;
            lower_deduction_limit_amount: components["schemas"]["Money"] | null;
            valid_from: components["schemas"]["IsoDate"];
            /** Format: date */
            valid_to: string | null;
            /** Format: date */
            lower_deduction_valid_from: string | null;
            /** Format: date */
            lower_deduction_valid_to: string | null;
        };
        /** @description The tax profiles of a partner, latest first. */
        TaxProfileList: {
            data: components["schemas"]["TaxProfile"][];
        };
        /** @description A new profile from `valid_from`. `gstin` is required exactly when `is_gst_registered`, its
         *     check character must match and its first two digits are `state_code`. A lower deduction
         *     lies within one tax year and has a limit above zero.
         *      */
        TaxProfileRequest: {
            valid_from: components["schemas"]["IsoDate"];
            /** @enum {string} */
            tax_category: "individual" | "company" | "huf" | "other";
            /** @enum {string} */
            pan_status: "valid" | "invalid" | "missing";
            tds_section: string;
            state_code: string;
            is_gst_registered: boolean;
            gstin?: string | null;
            lower_deduction?: {
                certificate_number: string;
                rate_percent: components["schemas"]["RateInput"];
                valid_from: components["schemas"]["IsoDate"];
                valid_to: components["schemas"]["IsoDate"];
                limit_amount: components["schemas"]["AmountInput"];
            } | null;
        };
        /** @description Statement of a partner for a period (COM-06). `totals` sum the entries of the period;
         *     `paid_amount` the payouts paid in it; `outstanding_amount` everything not yet paid.
         *      */
        PartnerStatement: {
            partner: {
                partner_id: components["schemas"]["Uuid"];
                partner_code: string;
                full_name: string | null;
            };
            period: {
                from: components["schemas"]["IsoDate"];
                to: components["schemas"]["IsoDate"];
            };
            totals: {
                commission_amount: components["schemas"]["Money"];
                gst_amount: components["schemas"]["Money"];
                tds_amount: components["schemas"]["Money"];
                payable_amount: components["schemas"]["Money"];
                cut_and_pay_commission_amount: components["schemas"]["Money"];
                owed_again_amount: components["schemas"]["Money"];
                paid_amount: components["schemas"]["Money"];
                outstanding_amount: components["schemas"]["Money"];
            };
            entries: {
                entry_id: components["schemas"]["Uuid"];
                posted_on: components["schemas"]["IsoDate"];
                commission_period_on: components["schemas"]["IsoDate"];
                /** @enum {string} */
                entry_kind: "accrual" | "no_rule" | "reversal" | "adjustment" | "owed_again" | "cut_and_pay_recovery";
                /** @enum {string} */
                settlement_method: "payout" | "cut_and_pay";
                insurer_policy_number: string | null;
                commission_amount: components["schemas"]["Money"];
                gst_amount: components["schemas"]["Money"];
                tds_amount: components["schemas"]["Money"];
                payable_amount: components["schemas"]["Money"];
            }[];
            payments: {
                batch_id: components["schemas"]["Uuid"];
                paid_on: components["schemas"]["IsoDate"];
                reference: string | null;
                invoice_number: string | null;
                paid_amount: components["schemas"]["Money"] | null;
                status: components["schemas"]["PayoutStatus"];
            }[];
        };
        /** @description The vehicle of a motor policy. */
        PolicyMotor: {
            cover_type: components["schemas"]["PolicyVariant"];
            vehicle_class_code: components["schemas"]["VehicleClassCode"];
            vehicle_subtype: string | null;
            fuel_type: components["schemas"]["FuelType"];
            vehicle_registration_number: string;
            vehicle_make: string;
            vehicle_model: string;
            seat_count: number;
            engine_capacity_cc: number | null;
            own_damage_premium_amount: components["schemas"]["Money"];
            third_party_premium_amount: components["schemas"]["Money"];
        };
        /** @description A booked policy. `motor` is null for health and non-motor policies. */
        Policy: {
            policy_id: components["schemas"]["Uuid"];
            partner_id: components["schemas"]["Uuid"];
            insurer_id: components["schemas"]["Uuid"];
            policyholder_id: components["schemas"]["Uuid"];
            insurer_policy_number: string;
            line_of_business: components["schemas"]["LineOfBusiness"];
            product: string | null;
            net_premium_amount: components["schemas"]["Money"];
            /** @enum {string} */
            payment_type: "online" | "cut_and_pay";
            policy_start_on: components["schemas"]["IsoDate"];
            policy_end_on: components["schemas"]["IsoDate"];
            /** Format: date */
            issued_on: string | null;
            reporting_on: components["schemas"]["IsoDate"];
            sum_insured_amount: components["schemas"]["Money"] | null;
            /** @enum {string} */
            status: "booked" | "cancelled";
            /** Format: date */
            cancelled_on: string | null;
            /** Format: uuid */
            source_quote_id: string | null;
            /** Format: uuid */
            renewal_of_policy_id: string | null;
            created_at: components["schemas"]["Timestamp"];
            updated_at: components["schemas"]["Timestamp"];
            motor: components["schemas"]["PolicyMotor"] | null;
        };
        /** @description One page of policies. */
        PolicyList: {
            data: components["schemas"]["Policy"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description A policy with its policyholder. */
        PolicyDetail: components["schemas"]["Policy"] & {
            policyholder: {
                policyholder_id: components["schemas"]["Uuid"];
                full_name: string;
                mobile_number: string;
                email_address: string | null;
                postal_address: string | null;
            };
        };
        /** @description The booked policy and the warnings of the booking. */
        PolicyBooked: components["schemas"]["PolicyDetail"] & {
            warnings: ("quote_expired" | "policyholder_name_differs")[];
        };
        /** @description The insured person, found again by mobile within the partner. `full_name` holds letters,
         *     spaces, hyphens and full stops only.
         *      */
        PolicyholderInput: {
            full_name: string;
            mobile_number: string;
            /** Format: email */
            email_address?: string | null;
            postal_address?: string | null;
        };
        /** @description The vehicle of a motor policy. The registration is read without spaces and hyphens, in
         *     capitals. Own damage plus third party is the net premium.
         *      */
        PolicyMotorInput: {
            cover_type: components["schemas"]["PolicyVariant"];
            vehicle_class_code: components["schemas"]["VehicleClassCode"];
            vehicle_subtype?: string | null;
            fuel_type: components["schemas"]["FuelType"];
            vehicle_registration_number: string;
            vehicle_make: string;
            vehicle_model: string;
            seat_count: number;
            engine_capacity_cc?: number | null;
            own_damage_premium_amount: components["schemas"]["AmountInput"];
            third_party_premium_amount: components["schemas"]["AmountInput"];
        };
        /** @description A booking (doc 04 §2.2). `partner_id` is for staff; a partner books for itself. `motor` is
         *     required for a motor policy and refused for any other.
         *      */
        PolicyCreateRequest: {
            insurer_policy_number: string;
            line_of_business: components["schemas"]["LineOfBusiness"];
            product?: string | null;
            net_premium_amount: components["schemas"]["AmountInput"];
            /**
             * @default online
             * @enum {string}
             */
            payment_type: "online" | "cut_and_pay";
            policy_start_on: components["schemas"]["IsoDate"];
            policy_end_on: components["schemas"]["IsoDate"];
            /** Format: date */
            issued_on?: string | null;
            sum_insured_amount?: components["schemas"]["AmountInput"] | null;
            motor?: components["schemas"]["PolicyMotorInput"];
            partner_id?: components["schemas"]["Uuid"];
            insurer_id: components["schemas"]["Uuid"];
            source_quote_id?: components["schemas"]["Uuid"];
            renewal_of_policy_id?: components["schemas"]["Uuid"];
            policyholder: components["schemas"]["PolicyholderInput"];
        };
        /** @description Members to correct. Partner, insurer and line of business cannot change. */
        PolicyPatchRequest: {
            insurer_policy_number?: string;
            product?: string | null;
            net_premium_amount?: components["schemas"]["AmountInput"];
            /** @enum {string} */
            payment_type?: "online" | "cut_and_pay";
            policy_start_on?: components["schemas"]["IsoDate"];
            policy_end_on?: components["schemas"]["IsoDate"];
            /** Format: date */
            issued_on?: string | null;
            sum_insured_amount?: components["schemas"]["AmountInput"] | null;
            /** @description Vehicle members to correct. */
            motor?: {
                cover_type?: components["schemas"]["PolicyVariant"];
                vehicle_class_code?: components["schemas"]["VehicleClassCode"];
                vehicle_subtype?: string | null;
                fuel_type?: components["schemas"]["FuelType"];
                vehicle_registration_number?: string;
                vehicle_make?: string;
                vehicle_model?: string;
                seat_count?: number;
                engine_capacity_cc?: number | null;
                own_damage_premium_amount?: components["schemas"]["AmountInput"];
                third_party_premium_amount?: components["schemas"]["AmountInput"];
            };
            /** @description Policyholder members to correct. */
            policyholder?: {
                full_name?: string;
                mobile_number?: string;
                /** Format: email */
                email_address?: string | null;
                postal_address?: string | null;
            };
        };
        /** @description An endorsement from a date, with at least one change. */
        PolicyEndorseRequest: {
            effective_on: components["schemas"]["IsoDate"];
            reason: string;
            changes: components["schemas"]["PolicyPatchRequest"];
        };
        /** @description The cancellation date, within the policy period, and its reason. */
        PolicyCancelRequest: {
            cancelled_on: components["schemas"]["IsoDate"];
            reason: string;
        };
        /** @description One policy file (PDF, JPEG or PNG, at most 5 MB) and its type. */
        PolicyDocumentUpload: {
            file: string;
            /** @enum {string} */
            document_type: "current_policy" | "prior_policy" | "rc" | "vehicle_photo";
        };
        /** @description A CSV file or an XLSX workbook, one policy per row, headers as in the template. */
        PolicyImportUpload: {
            file: string;
        };
        /** @description The import job and the number of rows read. */
        PolicyImportAccepted: {
            job_id: components["schemas"]["Uuid"];
            rows: number;
        };
        /** @description State of an import; `result` once it is `completed`. */
        PolicyImportJob: {
            /** @enum {string} */
            state: "pending" | "completed" | "failed";
            result?: {
                dry_run: boolean;
                total_count: number;
                booked_count: number;
                already_present_count: number;
                failed_count: number;
                errors: {
                    row: number;
                    field: string;
                    message: string;
                }[];
            };
        };
        /** @description A policy file stored for a policy that has passed the malware scan. */
        PolicyExtractionRequest: {
            document_id: components["schemas"]["Uuid"];
        };
        /** @description The extraction job. */
        PolicyExtractionAccepted: {
            job_id: components["schemas"]["Uuid"];
        };
        /** @description State of an extraction; `draft` once it is `completed`. */
        PolicyExtractionJob: {
            /** @enum {string} */
            state: "pending" | "completed";
            draft?: components["schemas"]["BookingDraft"];
        };
        /** @description One field of a booking draft: the value as the booking takes it, the model's confidence from 0 to 1 (`0.00` when empty) and the page it was read on. No `value` when the file did not give one that checks. */
        DraftField: {
            value?: string;
            confidence: string;
            source_page?: number;
        };
        /** @description A prefilled booking for a person to check and submit through `POST /policies`. `warnings` name the fields left out and the consistency hints, never a value. */
        BookingDraft: {
            insurer_slug: components["schemas"]["DraftField"];
            insurer_policy_number: components["schemas"]["DraftField"];
            line_of_business: components["schemas"]["DraftField"];
            policy_start_on: components["schemas"]["DraftField"];
            policy_end_on: components["schemas"]["DraftField"];
            issued_on: components["schemas"]["DraftField"];
            net_premium_amount: components["schemas"]["DraftField"];
            own_damage_premium_amount: components["schemas"]["DraftField"];
            third_party_premium_amount: components["schemas"]["DraftField"];
            motor?: {
                cover_type: components["schemas"]["DraftField"];
                vehicle_class_code: components["schemas"]["DraftField"];
                fuel_type: components["schemas"]["DraftField"];
                vehicle_registration_number: components["schemas"]["DraftField"];
                vehicle_make: components["schemas"]["DraftField"];
                vehicle_model: components["schemas"]["DraftField"];
            };
            policyholder: {
                full_name: components["schemas"]["DraftField"];
                mobile_number: components["schemas"]["DraftField"];
            };
            warnings: string[];
        };
        /** @description A policyholder of one partner. */
        Policyholder: {
            policyholder_id: components["schemas"]["Uuid"];
            partner_id: components["schemas"]["Uuid"];
            full_name: string;
            mobile_number: string;
            email_address: string | null;
            postal_address: string | null;
            is_anonymised: boolean;
            created_at: components["schemas"]["Timestamp"];
        };
        /** @description One page of policyholders. */
        PolicyholderList: {
            data: components["schemas"]["Policyholder"][];
            meta: components["schemas"]["ListMeta"];
        };
        /**
         * @description Why a renewal was lost.
         * @enum {string}
         */
        LostReason: "price" | "other_agent" | "insurer_direct" | "vehicle_sold" | "not_reachable" | "other";
        /** @description A policy that ends and what became of it. `days_left` is negative once it has ended. */
        Renewal: {
            policy_id: components["schemas"]["Uuid"];
            partner_id: components["schemas"]["Uuid"];
            insurer_id: components["schemas"]["Uuid"];
            insurer_policy_number: string;
            line_of_business: components["schemas"]["LineOfBusiness"];
            net_premium_amount: components["schemas"]["Money"];
            policy_end_on: components["schemas"]["IsoDate"];
            vehicle_registration_number: string | null;
            /** @enum {string} */
            state: "due" | "quoted" | "renewed" | "lost";
            /** Format: uuid */
            quote_id: string | null;
            lost_reason: components["schemas"]["LostReason"] | null;
            lost_note: string | null;
            /** Format: uuid */
            renewed_by_policy_id: string | null;
            renewed_by_policy_number: string | null;
            days_left: number;
            partner_code: string | null;
        };
        /** @description One page of renewals. */
        RenewalList: {
            data: components["schemas"]["Renewal"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description Renewals by state, and lost ones by reason. */
        RenewalTotals: {
            due: number;
            quoted: number;
            renewed: number;
            lost: number;
            lost_reasons: {
                [key: string]: number;
            };
        };
        /** @description The saved quote that renews the policy. */
        RenewalQuoteRequest: {
            quote_id: components["schemas"]["Uuid"];
        };
        /** @description Why the renewal was lost; `other` needs a note. */
        RenewalLostRequest: {
            reason: components["schemas"]["LostReason"];
            note?: string;
        };
        /** @description `[from, to)` of whole numbers; `to` null is open. "Up to 1000" is `[0, 1001]`. */
        CountRange: [
            number,
            number | null
        ];
        /** @description A commission rule version. `valid_to` is exclusive and null while open; ranges are as the
         *     database prints them (`[0,1001)`). Proposed until `approved_at` is set.
         *      */
        CommissionRule: {
            rule_id: components["schemas"]["Uuid"];
            rule_series_id: components["schemas"]["Uuid"];
            /** Format: uuid */
            partner_id: string | null;
            partner_type: components["schemas"]["PartnerType"] | null;
            /** Format: uuid */
            insurer_id: string | null;
            line_of_business: components["schemas"]["LineOfBusiness"];
            vehicle_class_code: string | null;
            vehicle_subtype: string | null;
            fuel_type: components["schemas"]["FuelType"] | null;
            cover_type: components["schemas"]["PolicyVariant"] | null;
            vehicle_make: string | null;
            /** @enum {string} */
            commission_basis: "own_damage_third_party" | "net_premium";
            own_damage_commission_percent: components["schemas"]["Percent"];
            third_party_commission_percent: components["schemas"]["Percent"];
            net_premium_commission_percent: components["schemas"]["Percent"];
            flat_commission_amount: components["schemas"]["Money"];
            priority: number;
            created_by_user_id: components["schemas"]["Uuid"];
            /** Format: uuid */
            approved_by_user_id: string | null;
            approved_at: components["schemas"]["StoredTimestamp"] | null;
            scope_rank: number;
            specificity_count: number;
            valid_from: components["schemas"]["IsoDate"];
            /** Format: date */
            valid_to: string | null;
            engine_capacity_cc_range: string | null;
            seat_count_range: string | null;
        };
        /** @description Commission rule versions, newest first (at most 500). */
        CommissionRuleList: {
            data: components["schemas"]["CommissionRule"][];
        };
        /** @description A rule version. Name a partner or a kind of partner, not both. Vehicle members are for
         *     motor only. On the `net_premium` basis the own-damage and third-party percentages are 0;
         *     on `own_damage_third_party` (motor only) the net-premium percentage is 0.
         *      */
        CommissionRuleRequest: {
            rule_series_id?: components["schemas"]["Uuid"];
            valid_from: components["schemas"]["IsoDate"];
            partner_id?: components["schemas"]["Uuid"];
            partner_type?: components["schemas"]["PartnerType"];
            insurer_id?: components["schemas"]["Uuid"];
            line_of_business: components["schemas"]["LineOfBusiness"];
            vehicle_class_code?: string;
            vehicle_subtype?: string;
            fuel_type?: components["schemas"]["FuelType"];
            cover_type?: components["schemas"]["PolicyVariant"];
            engine_capacity_cc_range?: components["schemas"]["CountRange"];
            seat_count_range?: components["schemas"]["CountRange"];
            vehicle_make?: string;
            /** @enum {string} */
            commission_basis: "own_damage_third_party" | "net_premium";
            /** @default 0 */
            own_damage_commission_percent: components["schemas"]["RateInput"];
            /** @default 0 */
            third_party_commission_percent: components["schemas"]["RateInput"];
            /** @default 0 */
            net_premium_commission_percent: components["schemas"]["RateInput"];
            /** @default 0.00 */
            flat_commission_amount: components["schemas"]["AmountInput"];
            /** @default 0 */
            priority: number;
        };
        /** @description The policy to resolve a rule for. */
        CommissionResolveRequest: {
            policy_id: components["schemas"]["Uuid"];
        };
        /** @description The outcome of the resolver and the candidates, best first. */
        CommissionResolution: {
            resolution: {
                /** @constant */
                kind: "rule";
                rule: components["schemas"]["CommissionRule"];
            } | {
                /** @constant */
                kind: "no_rule";
                /** @enum {string} */
                reason: "no_match" | "not_authorised";
            } | {
                /** @constant */
                kind: "tie";
                rules: components["schemas"]["CommissionRule"][];
            };
            candidates: components["schemas"]["CommissionRule"][];
        };
        /**
         * @description Kind of ledger entry.
         * @enum {string}
         */
        CommissionEntryKind: "accrual" | "no_rule" | "reversal" | "adjustment";
        /**
         * @description Where a ledger entry stands in the payouts.
         * @enum {string}
         */
        CommissionSettlementState: "unbatched" | "in_batch" | "paid" | "reversed";
        /** @description A ledger entry. Signed amounts; a reversal mirrors the entry it reverses. */
        CommissionEntry: {
            entry_id: components["schemas"]["Uuid"];
            partner_id: components["schemas"]["Uuid"];
            /** Format: uuid */
            policy_id: string | null;
            entry_kind: components["schemas"]["CommissionEntryKind"];
            /** Format: uuid */
            reversed_entry_id: string | null;
            /** Format: uuid */
            rule_id: string | null;
            /** @enum {string} */
            settlement_method: "payout" | "cut_and_pay";
            commission_period_on: components["schemas"]["IsoDate"];
            financial_year: string;
            posted_on: components["schemas"]["IsoDate"];
            tax_year: string;
            own_damage_base_amount: components["schemas"]["Money"];
            third_party_base_amount: components["schemas"]["Money"];
            net_premium_base_amount: components["schemas"]["Money"];
            commission_amount: components["schemas"]["Money"];
            cgst_amount: components["schemas"]["Money"];
            sgst_amount: components["schemas"]["Money"];
            igst_amount: components["schemas"]["Money"];
            gst_rate_percent: components["schemas"]["Percent"] | null;
            tds_section: string | null;
            tds_rate_percent: components["schemas"]["Percent"];
            tds_base_amount: components["schemas"]["Money"];
            tds_amount: components["schemas"]["Money"];
            tds_cumulative_before_amount: components["schemas"]["Money"];
            payable_amount: components["schemas"]["Money"];
            entry_reason: string | null;
            /** @description The stored text on a posted entry, UTC with `Z` in the ledger list. */
            created_at: string;
        };
        /** @description A ledger entry as listed, with its settlement state and the names it is recognised by. `entry_reason` is null for a partner. */
        CommissionLedgerEntry: components["schemas"]["CommissionEntry"] & {
            settlement_state: components["schemas"]["CommissionSettlementState"];
            partner_code: string;
            insurer_policy_number: string | null;
            created_at: components["schemas"]["Timestamp"];
        };
        /** @description One page of ledger entries. */
        CommissionEntryList: {
            data: components["schemas"]["CommissionLedgerEntry"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description What a cut-and-pay entry leaves the partner owing (positive) or owed (negative), with its derived state. */
        CommissionRecoverable: {
            recoverable_id: components["schemas"]["Uuid"];
            partner_id: components["schemas"]["Uuid"];
            partner_code: string;
            source_entry_id: components["schemas"]["Uuid"];
            /** @enum {string} */
            recoverable_kind: "unpaid_tds" | "clawback" | "repriced";
            /** @enum {string} */
            recovery_mode: "offset" | "receivable";
            recoverable_amount: components["schemas"]["Money"];
            /**
             * Format: uuid
             * @description The payout entry that takes it off a payout; null for a receivable.
             */
            offset_entry_id: string | null;
            created_at: components["schemas"]["Timestamp"];
            /**
             * Format: date
             * @description IST date a receivable was paid; null until then, and for an offset.
             */
            settled_on: string | null;
            /** @enum {string} */
            state: "receivable" | "settled" | "unbatched" | "in_batch" | "recovered";
        };
        /** @description One page of what cut and pay left owing. */
        CommissionRecoverableList: {
            data: components["schemas"]["CommissionRecoverable"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description A receivable paid in another system, as finance records it. */
        CommissionRecoverableSettlement: {
            settled_on: components["schemas"]["IsoDate"];
            /** @description Reference of the payment in the other system. */
            reference: string;
        };
        /** @description A signed, non-zero adjustment for a partner and its reason. */
        CommissionAdjustmentRequest: {
            partner_id: components["schemas"]["Uuid"];
            reason: string;
            /** @description Signed amount in INR with 2 decimal places, not zero (`-250.00`). */
            amount: string;
        };
        /** @description What the ledger posted for the policy. */
        CommissionRecomputeResult: {
            /** @enum {string} */
            result: "accrued" | "no_rule" | "reversed" | "unchanged";
        };
        /**
         * @description Status of a payout. `reconciled`, `failed` and `reversed` are only read from older rows.
         * @enum {string}
         */
        PayoutStatus: "draft" | "approved" | "paid" | "reconciled" | "failed" | "reversed" | "cancelled";
        /** @description A payout of one partner for a period. `reference` is the payment reference recorded on it. */
        PayoutBatch: {
            batch_id: components["schemas"]["Uuid"];
            partner_id: components["schemas"]["Uuid"];
            period_start_on: components["schemas"]["IsoDate"];
            period_end_on: components["schemas"]["IsoDate"];
            status: components["schemas"]["PayoutStatus"];
            created_by_user_id: components["schemas"]["Uuid"];
            /** Format: uuid */
            approved_by_user_id: string | null;
            total_payable_amount: components["schemas"]["Money"];
            /** Format: date */
            paid_on: string | null;
            invoice_number: string | null;
            invoice_financial_year: string | null;
            created_at: components["schemas"]["Timestamp"];
            updated_at: components["schemas"]["Timestamp"];
            reference: string | null;
            partner_code: string | null;
        };
        /** @description One page of payouts. */
        PayoutBatchList: {
            data: components["schemas"]["PayoutBatch"][];
            meta: components["schemas"]["ListMeta"];
        };
        /** @description A payout with its frozen invoice (null before approval) and its entries. */
        PayoutBatchDetail: components["schemas"]["PayoutBatch"] & {
            /** @description The invoice frozen at approval (doc 04 §5), as stored. */
            invoice: Record<string, never> | null;
            items: components["schemas"]["CommissionEntry"][];
        };
        /** @description The paid payout and the warnings of the reference. */
        PayoutReferenceResult: components["schemas"]["PayoutBatch"] & {
            warnings: "reference_used_for_another_partner"[];
        };
        /** @description The partner and the period of a new payout. */
        PayoutBatchCreateRequest: {
            partner_id: components["schemas"]["Uuid"];
            period_from: components["schemas"]["IsoDate"];
            period_to: components["schemas"]["IsoDate"];
        };
        /** @description The reference of the payment made in another system, stored in capitals, and its date. */
        PayoutReferenceRequest: {
            reference: string;
            paid_on: components["schemas"]["IsoDate"];
        };
        /** @description A dated TDS or commission-GST rate (`valid_to` exclusive, null while open). A key member that does not apply is `-`. */
        TaxRate: {
            tax_rate_id: components["schemas"]["Uuid"];
            /** @enum {string} */
            tax_kind: "tds" | "commission_gst";
            tax_section: string;
            tax_category: string;
            pan_status: string;
            gst_component: string;
            rate_percent: components["schemas"]["Percent"];
            annual_threshold_amount: components["schemas"]["Money"] | null;
            is_catch_up_on_threshold: boolean;
            valid_from: components["schemas"]["IsoDate"];
            /** Format: date */
            valid_to: string | null;
        };
        /** @description Every tax rate row. */
        TaxRateList: {
            data: components["schemas"]["TaxRate"][];
        };
        /** @description A TDS rate for a section, tax category and PAN status. */
        TdsRateRequest: {
            /** @constant */
            tax_kind: "tds";
            tax_section: string;
            /** @enum {string} */
            tax_category: "individual" | "company" | "huf" | "other";
            /** @enum {string} */
            pan_status: "valid" | "invalid" | "missing";
            rate_percent: components["schemas"]["RateInput"];
            annual_threshold_amount: components["schemas"]["AmountInput"] | null;
            /** @default true */
            is_catch_up_on_threshold: boolean;
            valid_from: components["schemas"]["IsoDate"];
        };
        /** @description A commission-GST rate of one component. */
        GstRateRequest: {
            /** @constant */
            tax_kind: "commission_gst";
            /** @enum {string} */
            gst_component: "cgst" | "sgst" | "igst";
            rate_percent: components["schemas"]["RateInput"];
            valid_from: components["schemas"]["IsoDate"];
        };
        /** @description A new TDS or commission-GST row from a date. */
        TaxRateRequest: components["schemas"]["TdsRateRequest"] | components["schemas"]["GstRateRequest"];
        /** @description The id of the added row. */
        TaxRateCreated: {
            tax_rate_id: components["schemas"]["Uuid"];
        };
        /** @description The exclusive end of an open row, after its start. */
        TaxRateCloseRequest: {
            valid_to: components["schemas"]["IsoDate"];
        };
        /** @description The closed row and its end. */
        TaxRateClosed: {
            tax_rate_id: components["schemas"]["Uuid"];
            valid_to: components["schemas"]["IsoDate"];
        };
        /**
         * @description Name of a report.
         * @enum {string}
         */
        ReportName: "business-summary" | "commission-register" | "tds-register" | "gst-register" | "kyc-expiry" | "renewals-due" | "quote-funnel" | "duplicate-policies";
        /** @description The columns of a report and one page of its rows; every value is text or null. */
        ReportPage: {
            columns: {
                key: string;
                label: string;
            }[];
            data: {
                [key: string]: string | null;
            }[];
            meta: components["schemas"]["ListMeta"];
        };
        /**
         * @description Name of a dashboard.
         * @enum {string}
         */
        DashboardName: "business" | "quotes" | "finance";
        /** @description KPI tiles and trend series of a period. Values are decimal strings. */
        Dashboard: {
            tiles: {
                key: string;
                label: string;
                value: string;
                /** @enum {string} */
                unit: "amount" | "count" | "percent";
            }[];
            series: {
                key: string;
                label: string;
                /** @enum {string} */
                unit: "amount" | "count";
                points: {
                    /** @description `YYYY-MM-DD`, or `YYYY-MM` for a month. */
                    period: string;
                    value: string;
                }[];
            }[];
        };
    };
    responses: {
        /** @description The copy named by `If-None-Match` is current. No body. */
        NotModified: {
            headers: {
                ETag: components["headers"]["ETag"];
                [name: string]: unknown;
            };
            content?: never;
        };
        /** @description The request could not be read (for example malformed JSON). */
        BadRequest: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description No session, or the session has expired (`session_expired`). */
        Unauthorized: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description The caller's role may not do this (`forbidden`), a second factor is still required
         *     (`second_factor_required`), or the action needs a fresh step-up (`step_up_required`).
         *      */
        Forbidden: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description No such resource for this caller. */
        NotFound: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description The resource is not in a state that allows the request. */
        Conflict: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description The file or its format is unsupported. */
        UnsupportedMediaType: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description The body is larger than the request size cap. */
        ContentTooLarge: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description The request was read but refused: `validation_failed` (field errors keyed by the field
         *     names of the capability schema), `unsupported_combination`, `tariff_missing` or
         *     `guideline_violation`.
         *      */
        UnprocessableContent: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description Rate limit reached. `Retry-After` says when to try again. */
        TooManyRequests: {
            headers: {
                "Retry-After": components["headers"]["RetryAfter"];
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description Unexpected failure. No internal detail is returned. */
        InternalServerError: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description No published rate card or guideline covers the date (`no_active_rate_card`). */
        ServiceUnavailable: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
        /** @description A service the request depends on did not give a usable answer (`extraction_failed`). */
        BadGateway: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/problem+json": components["schemas"]["Problem"];
            };
        };
    };
    parameters: {
        /** @description ID of the tariff document. */
        TariffDocId: components["schemas"]["Uuid"];
        /** @description Baseline rate card ID. */
        AgainstRateCard: components["schemas"]["Uuid"];
        /** @description Restrict the results to this document status. */
        TariffStatusFilter: components["schemas"]["TariffStatus"];
        /** @description Number of items per page. */
        PageSize: number;
        /** @description Cursor from `meta.next` of the previous page. */
        PageAfter: string;
        /** @description IST calendar date the tariff is resolved for. Today when absent. */
        OnDate: components["schemas"]["IsoDate"];
        /** @description Quote id. */
        QuoteId: components["schemas"]["Uuid"];
        /** @description The `ETag` of the copy the client holds; an unchanged resource answers `304`. */
        IfNoneMatch: string;
        /** @description Client-minted key of a create that must not repeat. There is no key store: each create
         *     is kept from repeating by its business key (doc 06 §1). Each operation states what a
         *     repeat answers: the original record (`200`) or `409` (*(confirm)* OQ-71).
         *      */
        IdempotencyKey: string;
        /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
        CsrfToken: string;
        /** @description Partner id. */
        PartnerId: components["schemas"]["Uuid"];
        /** @description Policy id. */
        PolicyId: components["schemas"]["Uuid"];
        /** @description Id of the policy that ends. */
        RenewalId: components["schemas"]["Uuid"];
        /** @description Payout id. */
        PayoutBatchId: components["schemas"]["Uuid"];
        /** @description First day of the period. */
        PeriodFrom: components["schemas"]["IsoDate"];
        /** @description Last day of the period, not before `from`. */
        PeriodTo: components["schemas"]["IsoDate"];
        /** @description End date on or after; 30 days ago when absent. */
        RenewalsFrom: components["schemas"]["IsoDate"];
        /** @description End date on or before; 60 days ahead when absent. */
        RenewalsTo: components["schemas"]["IsoDate"];
        /** @description Only policies of this partner. */
        RenewalsPartner: components["schemas"]["Uuid"];
    };
    requestBodies: never;
    headers: {
        /** @description Entity tag of the returned representation. */
        ETag: string;
        /** @description Seconds to wait before the next attempt. */
        RetryAfter: number;
    };
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    authGetMyCapabilities: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Effective modules, subject to per-operation authorisation. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        revision: number;
                        modules: components["schemas"]["Modules"];
                        /** @description Whether this user may start a policy booking from a quote. */
                        quote_conversion: boolean;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    authDeleteMe: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The account is anonymised. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    /** @example {
                     *       "retained": [
                     *         "finance rows",
                     *         "invoice legal-name snapshot"
                     *       ]
                     *     } */
                    "application/json": {
                        /** @description What is kept, by statutory retention or in the archive, for example finance rows and the archived workspace. */
                        retained: string[];
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            /** @description Statutory retention does not allow anonymising a record now; `errors` names each module and its reason. */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": components["schemas"]["Problem"];
                };
            };
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    authExportMe: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The caller's data. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    authWithdrawConsent: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Consent purpose key. */
                purpose: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description No consent to the purpose is in force any more. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
        };
    };
    adminGetModuleSettings: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Current policy. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModuleSettings"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
        };
    };
    adminUpdateModuleSettings: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    revision: number;
                    reason: string;
                    /** @default false */
                    preview?: boolean;
                    changes: {
                        [key: string]: boolean;
                    };
                };
            };
        };
        responses: {
            /** @description Policy and affected modules. A preview keeps the original revision. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModuleSettings"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
        };
    };
    authGetAppConfig: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The configuration. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AppConfig"];
                };
            };
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    catalogListInsurers: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Staff only. Includes insurers that are not active. */
                include_inactive?: boolean;
            };
            header?: {
                /** @description The `ETag` of the copy the client holds; an unchanged resource answers `304`. */
                "If-None-Match"?: components["parameters"]["IfNoneMatch"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of insurers. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["InsurerList"];
                };
            };
            304: components["responses"]["NotModified"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    catalogListVehicleClasses: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
            };
            header?: {
                /** @description The `ETag` of the copy the client holds; an unchanged resource answers `304`. */
                "If-None-Match"?: components["parameters"]["IfNoneMatch"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of vehicle classes. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["VehicleClassList"];
                };
            };
            304: components["responses"]["NotModified"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    catalogGetVehicleClassSchema: {
        parameters: {
            query?: {
                /** @description IST calendar date the tariff is resolved for. Today when absent. */
                on?: components["parameters"]["OnDate"];
            };
            header?: {
                /** @description The `ETag` of the copy the client holds; an unchanged resource answers `304`. */
                "If-None-Match"?: components["parameters"]["IfNoneMatch"];
            };
            path: {
                /** @description Vehicle class code. */
                slug: components["schemas"]["VehicleClassCode"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The class schema. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["VehicleClassSchema"];
                };
            };
            304: components["responses"]["NotModified"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    catalogGetLookup: {
        parameters: {
            query?: {
                /** @description IST calendar date the tariff is resolved for. Today when absent. */
                on?: components["parameters"]["OnDate"];
            };
            header?: {
                /** @description The `ETag` of the copy the client holds; an unchanged resource answers `304`. */
                "If-None-Match"?: components["parameters"]["IfNoneMatch"];
            };
            path: {
                /** @description Name of the lookup set. */
                set: components["schemas"]["LookupSet"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The lookup set. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Lookup"];
                };
            };
            304: components["responses"]["NotModified"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminListRateCards: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Restrict the results to this document status. */
                "filter[status]"?: components["parameters"]["TariffStatusFilter"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description List rate cards. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeaderPage"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminCreateRateCard: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RateCardDraft"];
            };
        };
        responses: {
            /** @description Create a rate card draft. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeader"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminGetRateCard: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Read a rate card. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffDocument"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminValidateRateCard: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TariffReview"];
            };
        };
        responses: {
            /** @description Validate the rate card. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffValidation"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminPublishRateCard: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TariffPublication"];
            };
        };
        responses: {
            /** @description Publish a validated rate card. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeader"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminGetPublishedRateCard: {
        parameters: {
            query?: {
                /** @description IST calendar date the tariff is resolved for. Today when absent. */
                on?: components["parameters"]["OnDate"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Find the published rate card. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeader"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminCompareRateCards: {
        parameters: {
            query: {
                /** @description Baseline rate card ID. */
                against: components["parameters"]["AgainstRateCard"];
            };
            header?: never;
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Compare two rate cards. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffDiff"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminImportRateCard: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "multipart/form-data": components["schemas"]["TariffImport"];
            };
        };
        responses: {
            /** @description Import a draft rate card. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffImportResult"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            413: components["responses"]["ContentTooLarge"];
            415: components["responses"]["UnsupportedMediaType"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminListGuidelines: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Restrict the results to this document status. */
                "filter[status]"?: components["parameters"]["TariffStatusFilter"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description List guidelines. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeaderPage"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminCreateGuideline: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["GuidelineDraft"];
            };
        };
        responses: {
            /** @description Create a guideline draft. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeader"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminGetGuideline: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Read a guideline. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffDocument"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminValidateGuideline: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TariffReview"];
            };
        };
        responses: {
            /** @description Validate the guideline. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffValidation"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminPublishGuideline: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TariffPublication"];
            };
        };
        responses: {
            /** @description Publish a validated guideline. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeader"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminUpdateGuidelineRules: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["GuidelineRules"];
            };
        };
        responses: {
            /** @description Replace guideline rules. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminListInsurerOverrides: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Restrict the results to this document status. */
                "filter[status]"?: components["parameters"]["TariffStatusFilter"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description List insurer overrides. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeaderPage"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminCreateInsurerOverride: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["InsurerOverrideDraft"];
            };
        };
        responses: {
            /** @description Create an insurer override draft. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeader"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminGetInsurerOverride: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Read an insurer override. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffDocument"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminValidateInsurerOverride: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TariffReview"];
            };
        };
        responses: {
            /** @description Validate the insurer override. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffValidation"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminPublishInsurerOverride: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OverridePublication"];
            };
        };
        responses: {
            /** @description Publish a validated insurer override. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffHeader"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    adminUpdateInsurerOverrideRows: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description ID of the tariff document. */
                id: components["parameters"]["TariffDocId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OverrideRows"];
            };
        };
        responses: {
            /** @description Replace insurer override rows. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    catalogGetTariffBundle: {
        parameters: {
            query?: {
                /** @description IST calendar date the tariff is resolved for. Today when absent. */
                on?: components["parameters"]["OnDate"];
            };
            header?: {
                /** @description The `ETag` of the copy the client holds; an unchanged resource answers `304`. */
                "If-None-Match"?: components["parameters"]["IfNoneMatch"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The tariff bundle. */
            200: {
                headers: {
                    ETag: components["headers"]["ETag"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TariffBundle"];
                };
            };
            304: components["responses"]["NotModified"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    quotesCalculateQuote: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CalculateRequest"];
            };
        };
        responses: {
            /** @description The calculation result. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CalcResult"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            413: components["responses"]["ContentTooLarge"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    quotesListQuotes: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Only quotes of this vehicle class. */
                "filter[vehicle_class]"?: components["schemas"]["VehicleClassCode"];
                /** @description Only quotes of this cover type. */
                "filter[cover_type]"?: components["schemas"]["PolicyVariant"];
                /** @description Only quotes created on or after this date. */
                "filter[from]"?: components["schemas"]["IsoDate"];
                /** @description Only quotes created on or before this date. */
                "filter[to]"?: components["schemas"]["IsoDate"];
                /** @description Matches the insured name, the vehicle registration number or the last eight characters of the quote id. */
                "filter[q]"?: string;
                /** @description Only the caller's own quotes; for staff, who otherwise see all. */
                "filter[mine]"?: "true" | "false";
                /** @description Part of the name, mobile or e-mail of the person who saved the quote; for staff. */
                "filter[owner]"?: string;
                /** @description Only quotes of this insurer. */
                "filter[insurer]"?: components["schemas"]["Uuid"];
                /** @description Only quotes with at least this total. */
                "filter[premium_min]"?: components["schemas"]["Money"];
                /** @description Only quotes with at most this total. */
                "filter[premium_max]"?: components["schemas"]["Money"];
                /** @description Only quotes still valid today, or only expired ones. */
                "filter[validity]"?: "valid" | "expired";
                /** @description Ordering; a leading `-` means descending. Newest first by default. */
                sort?: "-created_at" | "created_at" | "-final_premium" | "final_premium";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of quotes. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["QuoteList"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    quotesCreateQuote: {
        parameters: {
            query?: never;
            header?: {
                /** @description Client-minted key of a create that must not repeat. There is no key store: each create
                 *     is kept from repeating by its business key (doc 06 §1). Each operation states what a
                 *     repeat answers: the original record (`200`) or `409` (*(confirm)* OQ-71).
                 *      */
                "Idempotency-Key"?: components["parameters"]["IdempotencyKey"];
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["QuoteCreateRequest"];
            };
        };
        responses: {
            /** @description The quote already saved for this `client_request_id` (idempotent repeat). */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Quote"];
                };
            };
            /** @description The saved quote. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Quote"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            413: components["responses"]["ContentTooLarge"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    quotesVerifyQuote: {
        parameters: {
            query: {
                /** @description The signed token from the QR code. */
                t: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The verification result. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["QuoteVerification"];
                };
            };
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    quotesGetQuote: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The quote. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Quote"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    quotesHideQuote: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Hidden. Repeating the call changes nothing. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    quotesGetQuotePdf: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The signed link. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["QuotePdfLink"];
                };
            };
            /** @description The PDF is still being generated. Ask again later. */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    quotesShareQuote: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["QuoteShareRequest"];
            };
        };
        responses: {
            /** @description The deep link, or the confirmation that the message was sent. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["QuoteShareResult"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            413: components["responses"]["ContentTooLarge"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    quotesListShares: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The links. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["QuoteShareList"];
                };
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    quotesWithdrawShare: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
                /** @description The link. */
                share: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The link is withdrawn. */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            401: components["responses"]["Unauthorized"];
            404: components["responses"]["NotFound"];
        };
    };
    quotesOpenShared: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    token: string;
                };
            };
        };
        responses: {
            /** @description The address of the PDF. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["QuotePdfLink"];
                };
            };
            400: components["responses"]["BadRequest"];
            410: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
        };
    };
    quotesConvertQuote: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Quote id. */
                id: components["parameters"]["QuoteId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The booking draft. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyPrefill"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    quotesCalculateComparison: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ComparisonRequest"];
            };
        };
        responses: {
            /** @description One entry per requested column, in the same order. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ComparisonResult"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            413: components["responses"]["ContentTooLarge"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            503: components["responses"]["ServiceUnavailable"];
        };
    };
    partnersListPartners: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Only partners in this status. */
                "filter[status]"?: components["schemas"]["PartnerStatus"];
                /** @description Only partners of this kind. */
                "filter[partner_type]"?: components["schemas"]["PartnerType"];
                /** @description The first digits of the partner code. */
                "filter[q]"?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of partners. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PartnerList"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersCreatePartner: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PartnerCreateRequest"];
            };
        };
        responses: {
            /** @description The partner, and whether the invite went out. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PartnerCreated"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersGetPartner: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The partner. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Partner"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersUpdatePartner: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PartnerUpdateRequest"];
            };
        };
        responses: {
            /** @description The partner as changed. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Partner"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersChangePartnerStatus: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PartnerStatusChange"];
            };
        };
        responses: {
            /** @description The partner in its new status. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Partner"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersSendInvite: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Whether the invite went out. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["InviteResult"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersGetKyc: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The masked KYC, or `null` when none is recorded, and its gates. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PartnerKycWithGates"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersPutKyc: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PartnerKycRequest"];
            };
        };
        responses: {
            /** @description The masked KYC as stored. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PartnerKyc"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersListDocuments: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The documents. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DocumentList"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersUploadDocument: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "multipart/form-data": components["schemas"]["PartnerDocumentUpload"];
            };
        };
        responses: {
            /** @description The stored document. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DocumentRef"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            413: components["responses"]["ContentTooLarge"];
            415: components["responses"]["UnsupportedMediaType"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersVerifyDocument: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
                /** @description The document. */
                doc: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["DocumentDecision"];
            };
        };
        responses: {
            /** @description The document with its decision. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DocumentRef"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersListTaxProfiles: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The profiles. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TaxProfileList"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersAddTaxProfile: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TaxProfileRequest"];
            };
        };
        responses: {
            /** @description The added profile. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TaxProfile"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    partnersGetStatement: {
        parameters: {
            query: {
                /** @description First day of the period. */
                from: components["parameters"]["PeriodFrom"];
                /** @description Last day of the period, not before `from`. */
                to: components["parameters"]["PeriodTo"];
                /** @description JSON, a file of the entries, or the printed statement. */
                format?: "json" | "xlsx" | "csv" | "pdf";
            };
            header?: never;
            path: {
                /** @description Partner id. */
                id: components["parameters"]["PartnerId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The statement, its entries as a file, or the statement as a printed page. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PartnerStatement"];
                    "application/pdf": components["schemas"]["FileBytes"];
                    "text/csv": components["schemas"]["FileBytes"];
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": components["schemas"]["FileBytes"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            /** @description A PDF needs the legal name of the company in the settings (`conflict`). */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": components["schemas"]["Problem"];
                };
            };
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            /** @description The worker did not print the PDF within 25 seconds (`pdf_not_ready`); ask again, or take a spreadsheet. */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": components["schemas"]["Problem"];
                };
            };
        };
    };
    policiesExportPolicies: {
        parameters: {
            query?: {
                /** @description Only policies of this partner. */
                "filter[partner]"?: components["schemas"]["Uuid"];
                /** @description Only policies of this insurer. */
                "filter[insurer]"?: components["schemas"]["Uuid"];
                /** @description Only policies of this line of business. */
                "filter[lob]"?: components["schemas"]["LineOfBusiness"];
                /** @description Only motor policies of this vehicle class. */
                "filter[vehicle_class]"?: components["schemas"]["VehicleClassCode"];
                /** @description Only motor policies of this cover type. */
                "filter[cover_type]"?: components["schemas"]["PolicyVariant"];
                /** @description Only booked or only cancelled policies. */
                "filter[status]"?: "booked" | "cancelled";
                /** @description Reporting date on or after. */
                "filter[report_from]"?: components["schemas"]["IsoDate"];
                /** @description Reporting date on or before. */
                "filter[report_to]"?: components["schemas"]["IsoDate"];
                /** @description Start on or after. */
                "filter[start_from]"?: components["schemas"]["IsoDate"];
                /** @description Start on or before. */
                "filter[start_to]"?: components["schemas"]["IsoDate"];
                /** @description Part of the policy number, registration or policyholder. */
                "filter[q]"?: string;
                /** @description The file format. */
                format?: "xlsx" | "csv";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The policies as a file. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/csv": components["schemas"]["FileBytes"];
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": components["schemas"]["FileBytes"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesListPolicies: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Only policies of this partner. */
                "filter[partner]"?: components["schemas"]["Uuid"];
                /** @description Only policies of this insurer. */
                "filter[insurer]"?: components["schemas"]["Uuid"];
                /** @description Only policies of this line of business. */
                "filter[lob]"?: components["schemas"]["LineOfBusiness"];
                /** @description Only motor policies of this vehicle class. */
                "filter[vehicle_class]"?: components["schemas"]["VehicleClassCode"];
                /** @description Only motor policies of this cover type. */
                "filter[cover_type]"?: components["schemas"]["PolicyVariant"];
                /** @description Only booked or only cancelled policies. */
                "filter[status]"?: "booked" | "cancelled";
                /** @description Reporting date on or after. */
                "filter[report_from]"?: components["schemas"]["IsoDate"];
                /** @description Reporting date on or before. */
                "filter[report_to]"?: components["schemas"]["IsoDate"];
                /** @description Start on or after. */
                "filter[start_from]"?: components["schemas"]["IsoDate"];
                /** @description Start on or before. */
                "filter[start_to]"?: components["schemas"]["IsoDate"];
                /** @description Part of the policy number, registration or policyholder. */
                "filter[q]"?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of policies. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyList"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesBookPolicy: {
        parameters: {
            query?: never;
            header?: {
                /** @description Client-minted key of a create that must not repeat. There is no key store: each create
                 *     is kept from repeating by its business key (doc 06 §1). Each operation states what a
                 *     repeat answers: the original record (`200`) or `409` (*(confirm)* OQ-71).
                 *      */
                "Idempotency-Key"?: components["parameters"]["IdempotencyKey"];
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PolicyCreateRequest"];
            };
        };
        responses: {
            /** @description The booked policy and any warnings. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyBooked"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesGetImportTemplate: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The template. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/csv": components["schemas"]["FileBytes"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesImportPolicies: {
        parameters: {
            query?: {
                /** @description `true` reports what would happen and books nothing. */
                dry_run?: "true" | "false";
            };
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "multipart/form-data": components["schemas"]["PolicyImportUpload"];
            };
        };
        responses: {
            /** @description The job that books the rows. */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyImportAccepted"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            413: components["responses"]["ContentTooLarge"];
            415: components["responses"]["UnsupportedMediaType"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesGetImportJob: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description The `job_id` of the import. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The state, and the result once the job is done. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyImportJob"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesExtractPolicy: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PolicyExtractionRequest"];
            };
        };
        responses: {
            /** @description The job that reads the file. */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyExtractionAccepted"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesGetPolicyExtraction: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description The `job_id` of the extraction. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The state, and the draft once the job is done. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyExtractionJob"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
            502: components["responses"]["BadGateway"];
        };
    };
    policiesGetPolicy: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The policy. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyDetail"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesCorrectPolicy: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PolicyPatchRequest"];
            };
        };
        responses: {
            /** @description The policy as corrected. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyDetail"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesEndorsePolicy: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PolicyEndorseRequest"];
            };
        };
        responses: {
            /** @description The policy as endorsed. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyDetail"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesCancelPolicy: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PolicyCancelRequest"];
            };
        };
        responses: {
            /** @description The cancelled policy. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyDetail"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesListDocuments: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The documents. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DocumentList"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesUploadDocument: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Policy id. */
                id: components["parameters"]["PolicyId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "multipart/form-data": components["schemas"]["PolicyDocumentUpload"];
            };
        };
        responses: {
            /** @description The stored document. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DocumentRef"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            413: components["responses"]["ContentTooLarge"];
            415: components["responses"]["UnsupportedMediaType"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesListPolicyholders: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Only policyholders of this partner. */
                "filter[partner]"?: components["schemas"]["Uuid"];
                /** @description Part of the name or mobile number. */
                "filter[q]"?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of policyholders. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PolicyholderList"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    policiesGetPolicyholder: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Policyholder id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The policyholder. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Policyholder"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeListRenewals: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description End date on or after; 30 days ago when absent. */
                "filter[from]"?: components["parameters"]["RenewalsFrom"];
                /** @description End date on or before; 60 days ahead when absent. */
                "filter[to]"?: components["parameters"]["RenewalsTo"];
                /** @description Only policies of this partner. */
                "filter[partner]"?: components["parameters"]["RenewalsPartner"];
                /** @description Only renewals in this state; `open` is due or quoted. */
                "filter[state]"?: "due" | "quoted" | "renewed" | "lost" | "open";
                /** @description Part of the policy number, registration or policyholder name. */
                "filter[q]"?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of renewals. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RenewalList"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeGetRenewalTotals: {
        parameters: {
            query?: {
                /** @description End date on or after; 30 days ago when absent. */
                "filter[from]"?: components["parameters"]["RenewalsFrom"];
                /** @description End date on or before; 60 days ahead when absent. */
                "filter[to]"?: components["parameters"]["RenewalsTo"];
                /** @description Only policies of this partner. */
                "filter[partner]"?: components["parameters"]["RenewalsPartner"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The counts. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RenewalTotals"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeGetRenewal: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The renewal. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Renewal"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeQuoteRenewal: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RenewalQuoteRequest"];
            };
        };
        responses: {
            /** @description The renewal, now quoted. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Renewal"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeMarkRenewalLost: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RenewalLostRequest"];
            };
        };
        responses: {
            /** @description The renewal, now lost. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Renewal"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeReopenRenewal: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Id of the policy that ends. */
                id: components["parameters"]["RenewalId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["EmptyRequest"];
            };
        };
        responses: {
            /** @description The renewal, open again. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Renewal"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeListCommissionRules: {
        parameters: {
            query?: {
                /** @description Only rules of this partner. */
                "filter[partner]"?: components["schemas"]["Uuid"];
                /** @description Only rules of this line of business. */
                "filter[lob]"?: components["schemas"]["LineOfBusiness"];
                /** @description Only rules whose validity holds this date. */
                "filter[on]"?: components["schemas"]["IsoDate"];
                /** @description Only proposed or only approved rules. */
                "filter[state]"?: "proposed" | "approved";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The rules. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionRuleList"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeCreateCommissionRule: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CommissionRuleRequest"];
            };
        };
        responses: {
            /** @description The proposed rule. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionRule"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeApproveCommissionRule: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Rule version id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The approved rule. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionRule"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeResolveCommissionRule: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CommissionResolveRequest"];
            };
        };
        responses: {
            /** @description The resolution and the candidates. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionResolution"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeListCommissionEntries: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Only entries of this partner. */
                "filter[partner]"?: components["schemas"]["Uuid"];
                /** @description Only entries of this policy. */
                "filter[policy]"?: components["schemas"]["Uuid"];
                /** @description Only entries of this kind. */
                "filter[kind]"?: components["schemas"]["CommissionEntryKind"];
                /** @description Only entries in this settlement state. */
                "filter[state]"?: components["schemas"]["CommissionSettlementState"];
                /** @description Financial year of the commission period, `YYYY-YY`. */
                "filter[fy]"?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of entries. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionEntryList"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financePostAdjustment: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CommissionAdjustmentRequest"];
            };
        };
        responses: {
            /** @description The posted entry. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionEntry"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeListRecoverables: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Only amounts of this partner. */
                "filter[partner]"?: components["schemas"]["Uuid"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of amounts. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionRecoverableList"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeSettleRecoverable: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Recoverable id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CommissionRecoverableSettlement"];
            };
        };
        responses: {
            /** @description The settled receivable. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionRecoverable"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeRecomputeEntry: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Entry id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description What the ledger did. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CommissionRecomputeResult"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeListPayoutBatches: {
        parameters: {
            query?: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description Only payouts of this partner. */
                "filter[partner]"?: components["schemas"]["Uuid"];
                /** @description Only payouts in this status. */
                "filter[status]"?: components["schemas"]["PayoutStatus"];
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of payouts. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PayoutBatchList"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeCreatePayoutBatch: {
        parameters: {
            query?: never;
            header?: {
                /** @description Client-minted key of a create that must not repeat. There is no key store: each create
                 *     is kept from repeating by its business key (doc 06 §1). Each operation states what a
                 *     repeat answers: the original record (`200`) or `409` (*(confirm)* OQ-71).
                 *      */
                "Idempotency-Key"?: components["parameters"]["IdempotencyKey"];
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PayoutBatchCreateRequest"];
            };
        };
        responses: {
            /** @description The draft payout. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PayoutBatch"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeGetPayoutBatch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The payout. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PayoutBatchDetail"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeApprovePayoutBatch: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The approved payout. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PayoutBatch"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeRecordPayoutReference: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PayoutReferenceRequest"];
            };
        };
        responses: {
            /** @description The paid payout and any warnings. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PayoutReferenceResult"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeClearPayoutReference: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ReasonRequest"];
            };
        };
        responses: {
            /** @description The payout, approved again. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PayoutBatch"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeCancelPayoutBatch: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ReasonRequest"];
            };
        };
        responses: {
            /** @description The cancelled payout. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PayoutBatch"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeExportPayoutBatch: {
        parameters: {
            query?: {
                /** @description The file format. */
                format?: "xlsx" | "csv";
            };
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The worksheet. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/csv": components["schemas"]["FileBytes"];
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": components["schemas"]["FileBytes"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeGetPayoutInvoice: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                /** @description Payout id. */
                id: components["parameters"]["PayoutBatchId"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The signed link. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SignedDownload"];
                };
            };
            /** @description The document is being made. Ask again after `Retry-After`. */
            202: {
                headers: {
                    "Retry-After": components["headers"]["RetryAfter"];
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DocumentRendering"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeListTaxRates: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The rates. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TaxRateList"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeAddTaxRate: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TaxRateRequest"];
            };
        };
        responses: {
            /** @description The id of the new row. */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TaxRateCreated"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeCloseTaxRate: {
        parameters: {
            query?: never;
            header?: {
                /** @description CSRF token. Required with the cookie session, not used with a bearer token. */
                "X-XSRF-TOKEN"?: components["parameters"]["CsrfToken"];
            };
            path: {
                /** @description Tax rate row id. */
                id: components["schemas"]["Uuid"];
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TaxRateCloseRequest"];
            };
        };
        responses: {
            /** @description The closed row. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TaxRateClosed"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            409: components["responses"]["Conflict"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    financeGetReport: {
        parameters: {
            query: {
                /** @description Number of items per page. */
                "page[size]"?: components["parameters"]["PageSize"];
                /** @description Cursor from `meta.next` of the previous page. */
                "page[after]"?: components["parameters"]["PageAfter"];
                /** @description First day of the period. */
                from: components["parameters"]["PeriodFrom"];
                /** @description Last day of the period, not before `from`. */
                to: components["parameters"]["PeriodTo"];
                /** @description JSON pages, or a file of the whole report. */
                format?: "json" | "xlsx" | "csv";
            };
            header?: never;
            path: {
                /** @description The report. */
                name: components["schemas"]["ReportName"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One page of the report, or the report as a file. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ReportPage"];
                    "text/csv": components["schemas"]["FileBytes"];
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": components["schemas"]["FileBytes"];
                };
            };
            400: components["responses"]["BadRequest"];
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
    adminGetDashboard: {
        parameters: {
            query: {
                /** @description First day of the period. */
                from: components["parameters"]["PeriodFrom"];
                /** @description Last day of the period, not before `from`. */
                to: components["parameters"]["PeriodTo"];
            };
            header?: never;
            path: {
                /** @description The dashboard. */
                name: components["schemas"]["DashboardName"];
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The dashboard. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Dashboard"];
                };
            };
            401: components["responses"]["Unauthorized"];
            403: components["responses"]["Forbidden"];
            404: components["responses"]["NotFound"];
            422: components["responses"]["UnprocessableContent"];
            429: components["responses"]["TooManyRequests"];
            500: components["responses"]["InternalServerError"];
        };
    };
}
