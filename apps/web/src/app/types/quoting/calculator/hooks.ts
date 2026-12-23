// WEB-05 quoting: what the calculator views read besides the card: the tariff status (WEB-03)
// and the insurer list (`GET /insurers`, through WEB-02). A list that cannot be fetched leaves
// only the base tariff to choose; the calculator still works.
import { useEffect, useState } from "react";
import type { Insurer } from "@calc-v2/domain-types";
import { api, ProblemError } from "../../../api-client";
import { getMe } from "../../../auth-ui";
import { type BundleStatus, getBundleStatus, onBundleStatus } from "../../../tariff-cache";
import { canSetRounding, setRoundingAccess } from "../access";

/** The tariff status, re-rendering on every change. */
export function useBundleStatus(): BundleStatus {
  const [status, setStatus] = useState(getBundleStatus);
  useEffect(() => onBundleStatus(setStatus), []);
  return status;
}

export interface InsurerList {
  readonly insurers: readonly Insurer[];
  readonly problem?: ProblemError;
  readonly loading: boolean;
}

let insurersPromise: Promise<readonly Insurer[]> | undefined;

/** The motor insurers of the master list, fetched once per session (all pages). */
export function loadInsurers(): Promise<readonly Insurer[]> {
  insurersPromise ??= (async () => {
    const out: Insurer[] = [];
    let after: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const response = await api.get("/insurers", {
        query: { "page[size]": 100, ...(after === undefined ? {} : { "page[after]": after }) },
      });
      out.push(...response.data.data.filter((i) => i.lobs.includes("motor")));
      const next = response.data.meta.next;
      if (next === null || next === "") break;
      after = next;
    }
    return out;
  })().catch((error: unknown) => {
    insurersPromise = undefined;
    throw error;
  });
  return insurersPromise;
}

/** The insurer list for a picker. */
export function useInsurers(): InsurerList {
  const [state, setState] = useState<InsurerList>({ insurers: [], loading: true });
  useEffect(() => {
    let live = true;
    loadInsurers().then(
      (insurers) => {
        if (live) setState({ insurers, loading: false });
      },
      (error: unknown) => {
        if (!live) return;
        const problem =
          error instanceof ProblemError ? error : new ProblemError({ status: 0, code: "network", title: String(error) });
        setState({ insurers: [], loading: false, problem });
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return state;
}

let rolesPromise: Promise<readonly string[]> | undefined;

/** The signed-in user's roles (`GET /me`), fetched once per session; they set the rounding access. */
function loadRoles(): Promise<readonly string[]> {
  rolesPromise ??= getMe().then(
    (me) => {
      setRoundingAccess(me.roles);
      return me.roles;
    },
    (error: unknown) => {
      rolesPromise = undefined;
      throw error;
    },
  );
  return rolesPromise;
}

/**
 * Whether the signed-in user may override the premium rounding (tariff_admin, super_admin).
 * False until the roles are known and when they cannot be fetched: the published policy applies.
 */
export function useMaySetRounding(): boolean {
  const [may, setMay] = useState(canSetRounding);
  useEffect(() => {
    let live = true;
    loadRoles().then(
      () => {
        if (live) setMay(canSetRounding());
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return may;
}
