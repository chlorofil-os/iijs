// TAR-03 serialise: the three shapes of an override's rows. The API and the tables use the database names
// (snake case), the service the LLD interfaces (camel case), and calc-core its own document form (CC-04
// `parseInsurerOverride`, the interface itself as JSON).
import type { Header } from "../card-lifecycle/index.js";
import { todayIst } from "../card-lifecycle/index.js";
import type { OdOverrideRecord, ParameterOverrideRecord } from "./repository.js";
import type { OdOverrideRow, OverrideRows, ParameterOverrideRow } from "./service.js";

/** The request body of `PUT …/{id}/rows`, after its schema. */
export interface RowsBody {
  od: OdOverrideRecord[];
  parameters: ParameterOverrideRecord[];
}

export function rowsFromBody(body: RowsBody): OverrideRows {
  return {
    od: body.od.map(r => ({
      vehicleClassCode: r.vehicle_class_code, registrationZone: r.registration_zone, powertrain: r.powertrain,
      tariffSubclass: r.tariff_subclass, vehicleAgeSlab: r.vehicle_age_slab, bandCode: r.band_code,
      overrideMode: r.override_mode as OdOverrideRow["overrideMode"], overrideValue: r.override_value,
    })),
    parameters: body.parameters.map(r => ({
      vehicleClassCode: r.vehicle_class_code, parameterKey: r.parameter_key, parameterValue: r.parameter_value, valueUnit: r.value_unit,
    })),
  };
}

export function odRecord(r: OdOverrideRow): OdOverrideRecord {
  return {
    vehicle_class_code: r.vehicleClassCode, registration_zone: r.registrationZone, powertrain: r.powertrain,
    tariff_subclass: r.tariffSubclass, vehicle_age_slab: r.vehicleAgeSlab, band_code: r.bandCode,
    override_mode: r.overrideMode, override_value: r.overrideValue,
  };
}

export function parameterRecord(r: ParameterOverrideRow): ParameterOverrideRecord {
  return { vehicle_class_code: r.vehicleClassCode, parameter_key: r.parameterKey, parameter_value: r.parameterValue, value_unit: r.valueUnit };
}

/**
 * The stored card as the calc-core document. A card that is not published has no validity yet: today stands in
 * for `validFrom` and "draft" for the checksum; neither is part of the canonical form the checksum is taken over.
 */
export function overrideJson(doc: Header, rows: { od: readonly OdOverrideRecord[]; parameters: readonly ParameterOverrideRecord[] },
  guidelineCode: string) {
  return {
    overrideCode: doc.code, insurerId: doc.insurer_id, guidelineCode,
    validFrom: doc.valid_from ?? todayIst(), validTo: doc.valid_to ?? null, checksum: doc.checksum ?? "draft",
    ownDamageOverrides: rows.od.map(r => ({
      vehicleClass: r.vehicle_class_code, zone: r.registration_zone, powertrain: r.powertrain, subclass: r.tariff_subclass,
      ageSlab: r.vehicle_age_slab, bandCode: r.band_code, mode: r.override_mode, value: r.override_value,
    })),
    parameterOverrides: rows.parameters.map(r => ({
      vehicleClass: r.vehicle_class_code, parameterKey: r.parameter_key, value: r.parameter_value, unit: r.value_unit,
    })),
  };
}
