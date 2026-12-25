// AP-11 settings, the typed registry (specs/16 "## AP-11", behaviour 1 and 2). One definition per
// key: the Zod schema of its value, the default used while no row exists, and whether
// `/app-config` may expose it. A key not in this registry cannot be written. Every key here is
// also registered in platform.setting_definitions (migrations 0009 and 0013) with the matching
// JSON type; the database refuses an unregistered key or a value of another JSON type.
//
// Secrets never live here (they are AP-01 config). Tax rates are never settings (they are
// commission.tax_rates) and are never exposed. The default CPA amount of behaviour 1 is not a
// setting: 0009 places it in tariff.parameters.
//
// Defaults the specs give are cited; every other default is the smallest safe value (off, empty
// or unset) and marked (confirm).
import { z } from "zod";

/**
 * One setting. `schema` validates a value to be written (never JSON null: the column refuses
 * it); `fallback` is what a read returns while no row exists, which may be null for keys that
 * have no sensible default (legal details, for example).
 * (confirm: the LLD names the field `default`; `fallback` avoids the reserved word in
 * destructuring and is otherwise the same.)
 */
export interface SettingDef<V, D extends V | null = V> {
  readonly key: string;
  readonly jsonType: "string" | "number" | "boolean" | "array" | "object";
  readonly schema: z.ZodType<V>;
  readonly fallback: D;
  /** True when `/app-config` and the manifest may expose the value (behaviour 4). */
  readonly public: boolean;
}

function define<V, D extends V | null = V>(def: SettingDef<V, D>): SettingDef<V, D> {
  return Object.freeze(def);
}

const httpsUrl = z.url({ protocol: /^https$/ });
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const semver = z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/);
const domain = z.string().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);

// ---------------------------------------------------------------- company legal details

export const supplierLegalName = define<string, string | null>({
  key: "supplier.legal_name",
  jsonType: "string",
  schema: z.string().trim().min(1).max(200),
  fallback: null, // (confirm: no default; required before the first invoice)
  public: false,
});

export const supplierGstin = define<string, string | null>({
  key: "supplier.gstin",
  jsonType: "string",
  schema: z.string().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/),
  fallback: null,
  public: false,
});

export const supplierPan = define<string, string | null>({
  key: "supplier.pan",
  jsonType: "string",
  schema: z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/),
  fallback: null,
  public: false,
});

export const supplierStateCode = define<string>({
  key: "supplier.state_code",
  jsonType: "string",
  schema: z.string().regex(/^[0-9]{2}$/),
  fallback: "21", // Odisha (doc 04 §5, CA sign-off pending)
  public: false,
});

export const supplierSacCode = define<string>({
  key: "supplier.sac_code",
  jsonType: "string",
  schema: z.string().regex(/^[0-9]{6}$/),
  fallback: "997161", // doc 04 §5
  public: false,
});

export const supplierIsReverseCharge = define<boolean>({
  key: "supplier.is_reverse_charge",
  jsonType: "boolean",
  schema: z.boolean(),
  fallback: false, // forward charge (doc 04 §5, OQ-19)
  public: false,
});

/** Prefix of the invoice number: at most 3 letters or digits (doc 04 §5; AP-12 checks the total length). */
export const invoicePrefix = define<string, string | null>({
  key: "invoice.prefix",
  jsonType: "string",
  schema: z.string().regex(/^[A-Za-z0-9]{1,3}$/),
  fallback: null, // (confirm: doc 04 shows "CM" as an example only)
  public: false,
});

// ---------------------------------------------------------------- authentication

export const staffOauthDomains = define<string[]>({
  key: "auth.staff_oauth_domains",
  jsonType: "array",
  schema: z.array(domain).max(50),
  fallback: [], // no staff OAuth sign-in until configured
  public: false,
});

const oauthProviderSchema = z
  .object({
    enabled: z.boolean(),
    issuer: httpsUrl.optional(),
    tenant: z.string().min(1).max(200).optional(),
  })
  .strict();

/** Non-secret provider settings; client secrets are AP-01 config (`OAUTH_<NAME>_CLIENT_SECRET`). */
export const oauthProviders = define<Record<string, z.infer<typeof oauthProviderSchema>>>({
  key: "auth.oauth_providers",
  jsonType: "object",
  schema: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), oauthProviderSchema),
  fallback: {},
  public: false,
});

// ---------------------------------------------------------------- notifications

const providerSelectionSchema = z
  .object({
    /** Adapter name; must be a driver AP-01 config holds credentials for. */
    provider: z.string().regex(/^[a-z][a-z0-9_]*$/),
    sender: z.string().min(1).max(200).optional(),
    /** Template id per message kind (for example `otp_login`); provider-side ids, not content. */
    templates: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), z.string().min(1).max(200)).default({}),
  })
  .strict();

type ProviderSelection = z.output<typeof providerSelectionSchema>;

export const otpProvider = define<ProviderSelection>({
  key: "notifications.otp_provider",
  jsonType: "object",
  schema: providerSelectionSchema,
  fallback: { provider: "console", templates: {} }, // (confirm: the console driver of AP-01 until configured)
  public: false,
});

export const emailProvider = define<ProviderSelection>({
  key: "notifications.email_provider",
  jsonType: "object",
  schema: providerSelectionSchema,
  fallback: { provider: "console", templates: {} }, // (confirm)
  public: false,
});

/**
 * Email OTP, the optional fallback of OQ-38 (AP-13 behaviour 4): off unless enabled here; for
 * primary sign-in only. Registered by migration 0020. (confirm: key name)
 */
export const emailOtpEnabled = define<boolean>({
  key: "notifications.email_otp_enabled",
  jsonType: "boolean",
  schema: z.boolean(),
  fallback: false,
  public: true, // a sign-in page offers e-mail codes only when they are on (GET /app-config),
});

// ---------------------------------------------------------------- branding and client (public)

const contactSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    email: z.email().optional(),
    phone: z.string().regex(/^\+?[0-9 -]{6,20}$/).optional(),
    hours: z.string().max(200).optional(),
  })
  .strict();

/** The fields of `GET /app-config` (doc 06 §2). Public by definition: no PII beyond the published contacts. */
export const appConfigSchema = z
  .object({
    site_name: z.string().min(1).max(100),
    theme_color: color,
    background_color: color,
    logo_url: httpsUrl.nullable(),
    icon_urls: z.array(httpsUrl).max(10),
    banner_url: httpsUrl.nullable(),
    support: contactSchema,
    grievance_officer: contactSchema,
    irdai_license: z.string().max(500).nullable(),
    terms_url: httpsUrl.nullable(),
    privacy_url: httpsUrl.nullable(),
    notice_version: z.string().min(1).max(50),
    min_client_version: semver,
    force_reload: z.boolean(),
  })
  .strict();

export type AppConfigSettings = z.output<typeof appConfigSchema>;

export const appConfig = define<AppConfigSettings>({
  key: "branding.app_config",
  jsonType: "object",
  schema: appConfigSchema,
  // (confirm: every value; the specs name the fields, not the brand)
  fallback: {
    site_name: "calc-v2",
    theme_color: "#0f766e",
    background_color: "#ffffff",
    logo_url: null,
    icon_urls: [],
    banner_url: null,
    support: {},
    grievance_officer: {},
    irdai_license: null,
    terms_url: null,
    privacy_url: null,
    notice_version: "1",
    min_client_version: "0.0.0",
    force_reload: false,
  },
  public: true,
});

const landingSchema = z.object({ enabled: z.boolean(), url: httpsUrl.nullable() }).strict();

export const landingConfig = define<z.output<typeof landingSchema>>({
  key: "branding.landing_config",
  jsonType: "object",
  schema: landingSchema,
  fallback: { enabled: false, url: null }, // off by default (behaviour 1)
  public: true,
});

const localeTag = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/);
const localeSchema = z
  .object({ default_locale: localeTag, active_locales: z.array(localeTag).min(1).max(20) })
  .strict()
  .refine((value) => value.active_locales.includes(value.default_locale), {
    message: "default_locale must be one of active_locales",
    path: ["default_locale"],
  });

export const localeConfig = define<z.output<typeof localeSchema>>({
  key: "i18n.locale_config",
  jsonType: "object",
  schema: localeSchema,
  fallback: { default_locale: "en", active_locales: ["en"] }, // en only (behaviour 1, OQ-31)
  public: true,
});

// ---------------------------------------------------------------- quotes

export const quoteValidityDays = define<number>({
  key: "quotes.validity_days",
  jsonType: "number",
  schema: z.number().int().min(1).max(365),
  fallback: 15, // behaviour 1
  public: false,
});

const shareLinksSchema = z
  .object({ default_days: z.number().int().min(1).max(365), max_days: z.number().int().min(1).max(365) })
  .strict()
  .refine((value) => value.default_days <= value.max_days, { path: ["default_days"], message: "Must not exceed max_days" });

/** How many days a shared quote link lasts, and the longest a user may ask for. */
export const quoteShareLinks = define<z.output<typeof shareLinksSchema>>({
  key: "quotes.share_links",
  jsonType: "object",
  schema: shareLinksSchema,
  fallback: { default_days: 7, max_days: 30 },
  public: false,
});

export const qrVerificationEnabled = define<boolean>({
  key: "quotes.qr_verification_enabled",
  jsonType: "boolean",
  schema: z.boolean(),
  fallback: false, // behaviour 1, OQ-33
  public: false,
});

// ---------------------------------------------------------------- MIS

const cutAndPaySchema = z
  .object({
    enabled: z.literal(false, "Not available: switched on only with written advice from counsel (OQ-40)"),
    /**
     * How TDS and clawbacks of a cut-and-pay policy are recovered (COM-04): `next_payout` takes them off the partner's next
     * payouts, `manual` flags them as owed by the partner. (confirm: the modes; the specs name the setting, not its values)
     */
    offset_mode: z.enum(["next_payout", "manual"]),
  })
  .strict();

export const cutAndPayConfig = define<z.output<typeof cutAndPaySchema>>({
  key: "mis.cut_and_pay_config",
  jsonType: "object",
  schema: cutAndPaySchema,
  fallback: { enabled: false, offset_mode: "next_payout" }, // off by default (OQ-40)
  public: false,
});

/**
 * The partners allowed cut and pay (doc 04 §2.2, OQ-21), each with the most it may owe from cut and pay (COM-04 recoverables
 * not yet recovered) before a new cut-and-pay booking is refused. Empty by default: nobody. (confirm: the cap is on what the
 * partner owes, not on what it may keep)
 */
export const cutAndPayPartners = define<Record<string, { cap_amount: string }>>({
  key: "mis.cut_and_pay_partners",
  jsonType: "object",
  schema: z.record(z.uuid(), z.strictObject({ cap_amount: z.string().regex(/^(0|[1-9]\d{0,9})\.\d{2}$/, "Expected an amount like 5000.00").refine((value) => !/^0\.00$/.test(value), "Must be more than zero") })),
  fallback: {},
  public: false,
});

export const reportingDateBasis = define<"coalesce_issued_start" | "policy_start_on">({
  key: "mis.reporting_date_basis",
  jsonType: "string",
  schema: z.enum(["coalesce_issued_start", "policy_start_on"]),
  fallback: "coalesce_issued_start", // (confirm)
  public: false,
});

export const virtualHierarchyEnabled = define<boolean>({
  key: "mis.virtual_hierarchy_enabled",
  jsonType: "boolean",
  schema: z.boolean(),
  fallback: false, // (confirm)
  public: false,
});

const partnerTypes = ["sales_person", "dealer", "advisor"] as const;
const partnerDocumentType = z.enum(["aadhaar", "pan", "licence", "bank_passbook"]);
const kycGatesSchema = z
  .object({
    /** Documents that must be verified before a partner of the type can be activated. */
    required_documents: z.partialRecord(z.enum(partnerTypes), z.array(partnerDocumentType)),
    /** Whether inactive and suspended partners keep read-only access to their statements. */
    inactive_statement_access: z.boolean(),
  })
  .strict();

export const partnerKycGates = define<z.output<typeof kycGatesSchema>>({
  key: "mis.partner_kyc_gates",
  jsonType: "object",
  schema: kycGatesSchema,
  // (confirm: the specs make the gates configurable without naming the defaults)
  fallback: {
    required_documents: { sales_person: ["pan", "bank_passbook"], dealer: ["pan", "bank_passbook"], advisor: ["pan", "bank_passbook"] },
    inactive_statement_access: true,
  },
  public: false,
});

const renewalRemindersSchema = z
  .object({
    enabled: z.boolean(),
    days_before: z.array(z.number().int().min(1).max(365)).min(1).max(10),
  })
  .strict();

export const renewalReminders = define<z.output<typeof renewalRemindersSchema>>({
  key: "mis.renewal_reminders_config",
  jsonType: "object",
  schema: renewalRemindersSchema,
  fallback: { enabled: false, days_before: [45, 30, 15, 7] }, // cadence: behaviour 1; enabled: (confirm)
  public: false,
});

export const partnerSelfBookingEnabled = define<boolean>({
  key: "mis.partner_self_booking_enabled",
  jsonType: "boolean",
  schema: z.boolean(),
  fallback: false, // (confirm)
  public: false,
});

// ---------------------------------------------------------------- platform

const featureFlagsSchema = z
  .object({
    idv_helper: z.boolean(),
    quote_conversion: z.boolean(),
    renewal_reminders: z.boolean(),
    ai_features: z.boolean(),
  })
  .strict();

/** Feature flags of doc 02 (QR verification has its own key). AI stays off until OQ-47 is settled. */
export const featureFlags = define<z.output<typeof featureFlagsSchema>>({
  key: "features.flags",
  jsonType: "object",
  schema: featureFlagsSchema,
  fallback: { idv_helper: false, quote_conversion: false, renewal_reminders: false, ai_features: false },
  public: false, // (confirm: the client may need idv_helper; not in the doc 06 /app-config list)
});

/**
 * AI-1, reading a policy file into a booking draft (POL-04): a gate of its own beside `features.flags.ai_features`,
 * off until counsel approves processing for the configured provider and location (OQ-47). (confirm: OQ-94)
 */
export const aiPolicyExtraction = define<boolean>({
  key: "ai.policy_extraction",
  jsonType: "boolean",
  schema: z.boolean(),
  fallback: false,
  public: false,
});

const encryptionConfigSchema = z
  .object({
    /** Public key fingerprints and key versions only: private keys are never stored (OQ-46). */
    public_key_fingerprints: z.record(z.string().regex(/^[0-9]+$/), z.string().min(1).max(200)),
  })
  .strict();

export const encryptionConfig = define<z.output<typeof encryptionConfigSchema>>({
  key: "security.encryption_config",
  jsonType: "object",
  schema: encryptionConfigSchema,
  fallback: { public_key_fingerprints: {} }, // (confirm: shape; the key material itself is AP-01 config)
  public: false,
});

/** Every registered key. Order is the order of `GET /settings`. */
export const SETTINGS: readonly SettingDef<any, any>[] = Object.freeze([
  appConfig,
  landingConfig,
  localeConfig,
  supplierLegalName,
  supplierGstin,
  supplierPan,
  supplierStateCode,
  supplierSacCode,
  supplierIsReverseCharge,
  invoicePrefix,
  staffOauthDomains,
  oauthProviders,
  otpProvider,
  emailProvider,
  emailOtpEnabled,
  quoteValidityDays,
  quoteShareLinks,
  qrVerificationEnabled,
  cutAndPayConfig,
  cutAndPayPartners,
  reportingDateBasis,
  virtualHierarchyEnabled,
  partnerKycGates,
  renewalReminders,
  partnerSelfBookingEnabled,
  featureFlags,
  aiPolicyExtraction,
  encryptionConfig,
]);

const BY_KEY: ReadonlyMap<string, SettingDef<any, any>> = new Map(SETTINGS.map((def) => [def.key, def]));

export function settingDef(key: string): SettingDef<any, any> | undefined {
  return BY_KEY.get(key);
}
