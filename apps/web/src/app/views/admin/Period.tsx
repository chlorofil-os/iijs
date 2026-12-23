// WEB-10 admin (specs/19 "## WEB-10" behaviour 6): the one period selector every dashboard tile and
// report reads. IST calendar dates; presets this month, last month, this financial year (April to
// March) and a custom range.
import { t } from "../../strings";
import { SelectField, TextField } from "../common";
import type { Period } from "./api";

export type Preset = "this-month" | "last-month" | "this-fy" | "custom";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${String(y)}-${pad(m)}-${pad(d)}`;

/** Today in IST as [year, month 1-12, day]. */
function istToday(): [number, number, number] {
  const ist = new Date(Date.now() + 330 * 60_000);
  return [ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate()];
}

export function presetPeriod(preset: Exclude<Preset, "custom">): Period {
  const [y, m, d] = istToday();
  const today = ymd(y, m, d);
  if (preset === "this-month") return { from: ymd(y, m, 1), to: today };
  if (preset === "last-month") {
    const ly = m === 1 ? y - 1 : y;
    const lm = m === 1 ? 12 : m - 1;
    const last = new Date(Date.UTC(ly, lm, 0)).getUTCDate();
    return { from: ymd(ly, lm, 1), to: ymd(ly, lm, last) };
  }
  const fy = m >= 4 ? y : y - 1;
  return { from: ymd(fy, 4, 1), to: today };
}

export function PeriodPicker({ preset, period, onChange }: { preset: Preset; period: Period; onChange: (preset: Preset, period: Period) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-48">
        <SelectField<Preset>
          label={t("admin.period.label")}
          value={preset}
          options={[
            { value: "this-month", label: t("admin.period.thisMonth") },
            { value: "last-month", label: t("admin.period.lastMonth") },
            { value: "this-fy", label: t("admin.period.thisFy") },
            { value: "custom", label: t("admin.period.custom") },
          ]}
          onChange={(next) => onChange(next, next === "custom" ? period : presetPeriod(next))}
        />
      </div>
      {preset === "custom" ? (
        <>
          <TextField label={t("admin.period.from")} type="date" value={period.from} onChange={(from) => onChange("custom", { ...period, from })} />
          <TextField label={t("admin.period.to")} type="date" value={period.to} onChange={(to) => onChange("custom", { ...period, to })} />
        </>
      ) : (
        <p className="pb-3 text-sm text-muted-foreground">
          {period.from} – {period.to}
        </p>
      )}
    </div>
  );
}
