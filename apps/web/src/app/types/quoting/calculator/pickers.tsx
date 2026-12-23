// WEB-05 quoting: the class choice above the form (doc 07 §3 item 1; quote-flow-rules §1.2) and
// the tariff badge (WEB-03 behaviour 4). The insurer is chosen with InsurerSearch (optional: without
// one, or with one that has no published override card, the base tariff prices the quote).
import type { VehicleClass } from "@calc-v2/calc-core";
import { fill } from "../../../schema-form";
import { INPUT_CLASS } from "../../../schema-form";
import { t } from "../../../strings";
import type { BundleStatus } from "../../../tariff-cache";
import { classLabel } from "../quote/summarize";
import { VEHICLE_CLASSES } from "../quote/data";

export function ClassPicker({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: VehicleClass;
  disabled: boolean;
  onChange: (cls: VehicleClass) => void;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {t("quote.vehicleClass")}
      </label>
      <select
        id={id}
        className={INPUT_CLASS}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const next = VEHICLE_CLASSES.find((c) => c === e.target.value);
          if (next !== undefined) onChange(next);
        }}
      >
        {VEHICLE_CLASSES.map((cls) => (
          <option key={cls} value={cls}>
            {classLabel(cls)}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The tariff badge: preview, out of date, offline, or unavailable with the problem's title. */
export function TariffBadge({ status }: { status: BundleStatus }) {
  if (status.state === "loading") {
    return <span className="text-xs text-muted-foreground">{t("tariff.loading")}</span>;
  }
  if (status.state === "unavailable") {
    return (
      <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
        <p className="font-medium">{t("tariff.unavailable")}</p>
        {status.problem === undefined ? null : <p className="text-xs">{status.problem.message}</p>}
      </div>
    );
  }
  const notes: string[] = [];
  if (status.state === "cached") notes.push(t("tariff.offline"));
  if (status.outOfDate && status.asOf !== undefined) notes.push(fill(t("tariff.outOfDate"), { date: status.asOf }));
  if (notes.length === 0) return null;
  return (
    <p role="status" className="rounded-md bg-chlorofil-warning/10 px-2 py-1 text-xs text-chlorofil-warning">
      {notes.join(" ")}
    </p>
  );
}
