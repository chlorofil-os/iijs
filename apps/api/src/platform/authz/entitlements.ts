// TEN-01 and ENT-01. Inputs are server-resolved snapshots. Never bind request JSON
// directly to these types. Route permissions and record ownership still apply.
export const MODULES = [
  "calculator", "quotations", "partners", "policies", "commissions", "payouts",
  "renewals", "crm", "extraction", "reporting", "billing",
] as const;
export type ModuleName = typeof MODULES[number];

export interface AccessSnapshot {
  tenantId: string;
  epoch: number;
  revision: number;
  active: boolean;
  installed: ReadonlySet<ModuleName>;
  included: ReadonlySet<ModuleName>;
  enabled: ReadonlySet<ModuleName>;
  ready: ReadonlySet<ModuleName>;
}
export interface BusinessSession {
  tenantId: string;
  epoch: number;
  activeMember: boolean;
}

const dependencies: Record<ModuleName, readonly ModuleName[]> = {
  calculator: [], quotations: ["calculator"], partners: [], policies: [],
  commissions: ["partners", "policies"], payouts: ["commissions"],
  renewals: ["policies"], crm: [], extraction: ["policies"], reporting: [], billing: [],
};

export function canStart(snapshot: AccessSnapshot, session: BusinessSession, feature: ModuleName): boolean {
  if (!snapshot.active || !session.activeMember || !snapshot.tenantId || !Number.isSafeInteger(snapshot.epoch) || snapshot.epoch < 1 ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1 ||
      session.tenantId !== snapshot.tenantId || session.epoch !== snapshot.epoch) return false;
  const visiting = new Set<ModuleName>();
  function allowed(name: ModuleName): boolean {
    if (!MODULES.includes(name) || visiting.has(name) || !snapshot.installed.has(name) ||
        !snapshot.included.has(name) || !snapshot.enabled.has(name) || !snapshot.ready.has(name)) return false;
    visiting.add(name);
    const result = dependencies[name].every(allowed);
    visiting.delete(name);
    return result;
  }
  return allowed(feature);
}
