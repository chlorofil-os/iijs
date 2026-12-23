/** The overview: the dashboards and reports of the administration views, for the roles each is meant for. */
import { useState } from "react";
import { t } from "../../strings";
import { Dashboards, type Period, PeriodPicker, type Preset, presetPeriod, Reports } from "../admin";
import { Tabs } from "../common";

const REPORT_ROLES = {
  "business-summary": ["operations", "finance", "super_admin", "partner"], "commission-register": ["finance", "super_admin", "partner"], "tds-register": ["finance", "super_admin"], "gst-register": ["finance", "super_admin"],
  "kyc-expiry": ["operations", "finance", "super_admin"], "renewals-due": ["operations", "finance", "super_admin", "partner"], "quote-funnel": ["operations", "finance", "tariff_admin", "super_admin"], "duplicate-policies": ["operations", "finance", "super_admin"],
} as const;
type ReportName = keyof typeof REPORT_ROLES;

export function Overview({ roles }: { roles: readonly string[] }) {
  const [view, setView] = useState<"dashboards" | "reports">("dashboards");
  const [preset, setPreset] = useState<Preset>("this-month");
  const [period, setPeriod] = useState<Period>(() => presetPeriod("this-month"));
  const names = (Object.keys(REPORT_ROLES) as ReportName[]).filter((name) => (REPORT_ROLES[name] as readonly string[]).some((role) => roles.includes(role)));
  return (
    <div className="space-y-4">
      <Tabs label={t("console.tab.overview")} tabs={(["dashboards", "reports"] as const).map((key) => ({ key, label: t(`overview.${key}`) }))} active={view} onChange={setView} />
      <PeriodPicker preset={preset} period={period} onChange={(nextPreset, nextPeriod) => {
        setPreset(nextPreset);
        setPeriod(nextPeriod);
      }} />
      {view === "dashboards" ? <Dashboards period={period} /> : <Reports period={period} names={names} onForbidden={() => false} />}
    </div>
  );
}
