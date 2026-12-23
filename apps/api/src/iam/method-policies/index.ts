// IAM-02 method-policies: public interface (specs/16 "## IAM-02"). `effectivePolicy(roles)`
// (strictest over the roles) and `actionPolicy(action)` on the MethodPolicies instance AP-00
// builds with createMethodPolicies(db); routes `GET/PATCH /auth-policies`.
export {
  PRIMARY_METHODS,
  PolicyNotFoundError,
  PolicyValidationError,
  SECOND_FACTORS,
  createMethodPolicies,
  strictest,
} from "./policies.js";
export type {
  ActionPolicy,
  Duration,
  MethodPolicies,
  PolicyPatch,
  PolicyRow,
  PrimaryMethod,
  RolePolicy,
  SecondFactor,
} from "./policies.js";
export { methodPolicyRoutes, policyRowJson, rolePolicyJson } from "./routes.js";
