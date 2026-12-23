// CAT-01 catalog: public interface (specs/17 "## CAT-01"). Insurers, the nine vehicle classes,
// the lookup sets and the class schema endpoint. Holds no rates. Other units import from here only.
export {
  LINES_OF_BUSINESS,
  assertVehicleClass,
  createInsurer,
  findInsurer,
  getInsurer,
  getInsurerBySlug,
  isVehicleClass,
  listInsurers,
  listVehicleClasses,
  resolveInsurerAlias,
  setInsurerLogo,
  updateInsurer,
} from "./service.js";
export type { Insurer, InsurerCreate, InsurerPatch, LineOfBusiness, VehicleClassEntry } from "./service.js";
export { LOOKUP_SETS, getLookup, isLookupSet } from "./lookups.js";
export type { LookupSet } from "./lookups.js";
export { DEFAULT_OPTION_LISTS, bundleClassSchema, classSchemas, getClassSchema } from "./schema-endpoint.js";
export type { ClassSchemaEntry, PublishedOptions } from "./schema-endpoint.js";
export { catalogRoutes } from "./routes.js";
export type { CatalogRoutesDeps } from "./routes.js";
