// WEB-10 admin (specs/19 "## WEB-10"; doc 13 §5 "Operations / finance board"): the `admin` card
// type. Its full view holds the administration views, each shown only to the roles the API allows.
// (confirm: doc 13 §5 makes `admin` a child of `board` (WEB-08, not built yet); `allowedParents` is
// left open until `board` exists, and at most one admin card sits under a parent.)
import type { CardTypeDef } from "@chlorofil-os/core";
import { t } from "../../strings";
import { ADMIN_TYPE, type AdminData, isAdminData } from "./data";

export function adminType(): CardTypeDef<AdminData> {
  return {
    type: ADMIN_TYPE,
    label: t("admin.label"),
    icon: { name: "shield" },
    defaultData: () => ({}),
    isValid: isAdminData,
    acceptsChildren: false,
    maxPerParent: 1,
    suggestTitle: () => t("admin.label"),
    summarize: () => ({ text: t("admin.summary") }),
    describe: () => "Administration: users and roles, sign-in policies, settings, insurers, audit log, dashboards and reports.",
    controls: { copy: "never" },
    views: {
      thumbnail: () => import("../../views/admin/Thumbnail"),
      full: () => import("../../views/admin/AdminView"),
    },
  };
}
