// WEB-05 quoting: the premium rounding under the total, the same in the quote and the comparison.
// Agents, partners and customers see the policy that applies, read-only, with where it comes from
// (staff override → insurer default → tariff default → standard; calc-core `resolveRounding`).
// Only a tariff admin or super admin gets the override list under it (user decision); the API
// refuses `rounding` from every other role.
import { ROUNDING_POLICIES, type RoundingPolicyCode, type TariffBundle } from "@calc-v2/calc-core";
import { fill, INPUT_CLASS } from "../../../schema-form";
import { t } from "../../../strings";

export type RoundingSource = "override" | "insurer" | "rate_card" | "standard";

/** Where the policy of a calculation on `bundle` comes from (the order of `resolveRounding`). */
export function roundingSource(explicit: RoundingPolicyCode | undefined, bundle: TariffBundle | undefined): RoundingSource | undefined {
  if (explicit !== undefined) return "override";
  if (bundle === undefined) return undefined;
  if (bundle.insurerOverride !== undefined && bundle.insurerRounding !== undefined) return "insurer";
  if (bundle.rateCardRounding !== undefined) return "rate_card";
  return "standard";
}

/** "Rounding: whole rupees · insurer default"; without a known source, the policy alone. */
export function RoundingNote({ policy, source }: { policy: RoundingPolicyCode; source?: RoundingSource | undefined }) {
  const name = t(`quote.rounding.${policy}`);
  return (
    <p className="text-xs text-muted-foreground" data-rounding={policy}>
      {source === undefined
        ? fill(t("quote.rounding.noteSaved"), { policy: name })
        : fill(t("quote.rounding.note"), { policy: name, source: t(`quote.rounding.source.${source}`) })}
    </p>
  );
}

/** The staff override: the published policy (no override) or one of the declared policies. */
export function RoundingOverride({
  id,
  label,
  value,
  published,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: RoundingPolicyCode | undefined;
  /** The policy that applies without an override, when the tariff is known. */
  published: RoundingPolicyCode | undefined;
  disabled: boolean;
  onChange: (value: RoundingPolicyCode | null) => void;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        className={INPUT_CLASS}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(ROUNDING_POLICIES.find((code) => code === event.target.value) ?? null)}
      >
        <option value="">
          {published === undefined
            ? t("quote.rounding.published")
            : fill(t("quote.rounding.usePublished"), { policy: t(`quote.rounding.${published}`) })}
        </option>
        {ROUNDING_POLICIES.map((code) => (
          <option key={code} value={code}>
            {t(`quote.rounding.option.${code}`)}
          </option>
        ))}
      </select>
    </div>
  );
}
