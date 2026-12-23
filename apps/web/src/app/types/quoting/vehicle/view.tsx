// WEB-05 quoting: the `vehicle` card's views: its tile, and a full view with the vehicle's details
// (options from the class capability), "Add quote for this vehicle", "Compare insurers" and the
// grid of its quotes and comparisons.
import { useEffect, useId, useState } from "react";
import { getCapability } from "@calc-v2/calc-core";
import { type FullContext, isRefusal, type JsonValue } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { humanise, labelText } from "../../../schema-form";
import { INPUT_CLASS } from "../../../schema-form";
import { t } from "../../../strings";
import { getBundle } from "../../../tariff-cache";
import { ClassPicker } from "../calculator/pickers";
import { COMPARISON_TYPE, comparisonForVehicle } from "../comparison/data";
import { AddChild, ChildGrid } from "../parts";
import { QUOTE_TYPE } from "../quote";
import { bandChoices } from "../quote/bands";
import { ContainerTile } from "../tile";
import { AGES, quoteForVehicle, type VehicleData } from "./data";
import { ageLabel } from "./summarize";

function Select({
  id,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string | number | undefined;
  options: readonly { value: string | number; label: string }[];
  disabled: boolean;
  onChange: (value: string | number | null) => void;
}) {
  const index = options.findIndex((o) => o.value === value);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        className={INPUT_CLASS}
        value={index < 0 ? "" : String(index)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? null : (options[Number(e.target.value)]?.value ?? null))}
      >
        <option value="">{t("form.choose")}</option>
        {options.map((o, i) => (
          <option key={String(o.value)} value={String(i)}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function VehicleView({ ctx }: { ctx: FullContext<VehicleData> }) {
  const id = useId();
  const data = ctx.data;
  const capability = getCapability(data.vehicleClass);
  const [regNo, setRegNo] = useState(data.regNo ?? "");
  const [error, setError] = useState<string | undefined>();
  useEffect(() => setRegNo(data.regNo ?? ""), [data.regNo]);

  const set = (args: { [key: string]: JsonValue }) => {
    const result = ctx.callAction("setVehicle", args);
    setError(isRefusal(result) ? result.reason : undefined);
  };
  const ro = ctx.readOnly;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ClassPicker id={`${id}-class`} value={data.vehicleClass} disabled={ro} onChange={(cls) => set({ vehicleClass: cls })} />
        <div className="min-w-0">
          <label htmlFor={`${id}-reg`} className="mb-1 block text-sm font-medium">
            {t("quote.vehicleNo")}
          </label>
          <input
            id={`${id}-reg`}
            className={INPUT_CLASS}
            autoComplete="off"
            autoCapitalize="characters"
            disabled={ro}
            value={regNo}
            onChange={(e) => setRegNo(e.target.value.toUpperCase().replace(/[\s-]+/g, ""))}
            onBlur={() => {
              if (regNo !== (data.regNo ?? "")) set({ regNo: regNo === "" ? null : regNo });
            }}
          />
        </div>
        {capability.fuels.length === 0 ? null : (
          <Select
            id={`${id}-fuel`}
            label={t("form.field.inputs.fuel")}
            value={data.fuel}
            options={capability.fuels.map((f) => ({ value: f, label: labelText(`form.option.inputs.fuel.${f}`, humanise(f)) }))}
            disabled={ro}
            onChange={(v) => set({ fuel: v })}
          />
        )}
        <Select
          id={`${id}-age`}
          label={t("form.field.inputs.vehicle_age")}
          value={data.ageCode}
          options={AGES.map((a) => ({ value: a, label: ageLabel(a) ?? String(a) }))}
          disabled={ro}
          onChange={(v) => set({ ageCode: v })}
        />
        <Select
          id={`${id}-zone`}
          label={t("form.field.inputs.zone")}
          value={data.zone}
          options={capability.zones.map((z) => ({ value: z, label: z }))}
          disabled={ro}
          onChange={(v) => set({ zone: v })}
        />
        {capability.subclass === null ? null : (
          <Select
            id={`${id}-sub`}
            label={t("form.field.inputs.subclass")}
            value={data.subclass}
            options={capability.subclass.options.map((s) => ({ value: s, label: labelText(`form.value.${s}`, humanise(s)) }))}
            disabled={ro}
            onChange={(v) => set({ subclass: v })}
          />
        )}
        {capability.band === null ? null : (
          <Select
            id={`${id}-band`}
            label={t(data.fuel === "ev" ? "form.field.inputs.kw_band" : "form.field.inputs.cc_band")}
            value={data.band}
            options={
              bandChoices(getBundle(), data.vehicleClass, data.fuel === "ev" ? "power_output" : "engine_capacity") ??
              Array.from({ length: capability.band.count }, (_, i) => ({ value: i + 1, label: String(i + 1) }))
            }
            disabled={ro}
            onChange={(v) => set({ band: v })}
          />
        )}
      </div>
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <AddChild ctx={ctx} type={QUOTE_TYPE} data={quoteForVehicle(data)} open primary>
          {t("vehicle.newQuote")}
        </AddChild>
        <AddChild ctx={ctx} type={COMPARISON_TYPE} data={comparisonForVehicle(data)} open>
          {t("vehicle.compare")}
        </AddChild>
      </div>
      <ChildGrid ctx={ctx} />
    </div>
  );
}

export const vehicleThumbnail = fromReact(ContainerTile);
export const vehicleFull = fromReact(VehicleView);
