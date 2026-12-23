// WEB-10 admin (specs/19 "## WEB-10" Errors): "`403` hides the view". A view tells the admin card
// after rendering (an effect), so no state of another component changes during a render.
import { useEffect } from "react";
import { isForbidden, type Loaded } from "../common";

/** True while `state` is a `403`; reports it once through `onForbidden`. */
export function useHideOnForbidden(state: Loaded<unknown>, onForbidden: (error: unknown) => boolean): boolean {
  const error = state.status === "error" ? state.error : undefined;
  const forbidden = isForbidden(error);
  useEffect(() => {
    if (forbidden) onForbidden(error);
  }, [forbidden, error, onForbidden]);
  return forbidden;
}
