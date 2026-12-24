// TAR-03 row types, shared by the service and its serialisers (kept apart so neither imports the other).

/** One OD override row. `'-'` in a key dimension is a wildcard / not applicable. */
export interface OdOverrideRow {
  vehicleClassCode: string; registrationZone: string; powertrain: string; tariffSubclass: string;
  vehicleAgeSlab: string; bandCode: string;
  overrideMode: "rate_percent" | "discount_percent";
  /** numeric(7,3) as a decimal string. */
  overrideValue: string;
}
export interface ParameterOverrideRow { vehicleClassCode: string | "*"; parameterKey: string; parameterValue: string; valueUnit: string }
export interface OverrideRows { od: OdOverrideRow[]; parameters: ParameterOverrideRow[] }
