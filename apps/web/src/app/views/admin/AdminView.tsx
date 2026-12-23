// WEB-10 admin (specs/19 "## WEB-10"; doc 07 §2 "Admin console", §6): the full view of the `admin`
// card. The views shown are those the signed-in user's roles (`/me`) allow (behaviour 7); a view
// whose API answers `403` is hidden as well (Errors). Step-ups go through WEB-06 (WEB-02 handler).
// Dashboards and reports share one period selector (behaviour 6).
import type { FullContext } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { useCallback, useState } from "react";
import { getMe } from "../../auth-ui";
import { t } from "../../strings";
import { type AdminData, type AdminView as View, viewsFor } from "../../types/admin/data";
import { isForbidden, Loading, Notice, ProblemBanner, Tabs, useLoad } from "../common";
import type { Period } from "./api";
import { AuditLog } from "./AuditLog";
import { AuthPolicies } from "./AuthPolicies";
import { Dashboards } from "./Dashboards";
import { Insurers } from "./Insurers";
import { type Preset, PeriodPicker, presetPeriod } from "./Period";
import { Reports } from "./Reports";
import { Settings } from "./Settings";
import { Users } from "./Users";

function AdminView({ ctx }: { ctx: FullContext<AdminData> }) {
  const [me] = useLoad((signal) => getMe(signal), "me");
  const [hidden, setHidden] = useState<ReadonlySet<View>>(new Set());
  const [preset, setPreset] = useState<Preset>("this-month");
  const [period, setPeriod] = useState<Period>(() => presetPeriod("this-month"));
  const [local, setLocal] = useState<View | undefined>(ctx.data.view);

  const views = me.status === "ok" ? viewsFor(me.data.roles).filter((v) => !hidden.has(v)) : [];
  const active = local !== undefined && views.includes(local) ? local : views[0];

  const choose = (view: View) => {
    setLocal(view);
    if (!ctx.readOnly) ctx.setData({ view });
  };
  /** Hides `view` when `error` is a 403; true when it did. */
  const forbiddenIn = useCallback(
    (view: View) => (error: unknown) => {
      if (!isForbidden(error)) return false;
      setHidden((prev) => (prev.has(view) ? prev : new Set([...prev, view])));
      return true;
    },
    [],
  );

  if (me.status === "loading") return <Loading />;
  if (me.status === "error") return <div className="p-4"><ProblemBanner error={me.error} /></div>;
  if (active === undefined) return <div className="p-4"><Notice>{t("admin.noViews")}</Notice></div>;

  return (
    <div className="space-y-4 p-4">
      <Tabs label={t("admin.label")} tabs={views.map((v) => ({ key: v, label: t(`admin.view.${v}`) }))} active={active} onChange={choose} />
      {active === "dashboards" || active === "reports" ? (
        <PeriodPicker
          preset={preset}
          period={period}
          onChange={(nextPreset, nextPeriod) => {
            setPreset(nextPreset);
            setPeriod(nextPeriod);
          }}
        />
      ) : null}
      {active === "users" ? <Users ctx={ctx as FullContext<unknown>} onForbidden={forbiddenIn("users")} /> : null}
      {active === "auth-policies" ? <AuthPolicies readOnly={ctx.readOnly} onForbidden={forbiddenIn("auth-policies")} /> : null}
      {active === "settings" ? <Settings readOnly={ctx.readOnly} onForbidden={forbiddenIn("settings")} /> : null}
      {active === "insurers" ? <Insurers readOnly={ctx.readOnly} onForbidden={forbiddenIn("insurers")} /> : null}
      {active === "audit-log" ? <AuditLog onForbidden={forbiddenIn("audit-log")} /> : null}
      {active === "dashboards" ? <Dashboards period={period} /> : null}
      {active === "reports" ? <Reports period={period} onForbidden={forbiddenIn("reports")} /> : null}
    </div>
  );
}

export default fromReact(AdminView);
