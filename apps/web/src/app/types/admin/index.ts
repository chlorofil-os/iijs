// WEB-10 admin (specs/19 "## WEB-10"): the public interface: the `admin` card type and its
// registration with the host (WEB-01 `registerType`), done once before the mount.
import { registerType } from "../../host";
import { adminType } from "./types";

export { ADMIN_TYPE, ADMIN_VIEWS, type AdminData, type AdminView, viewsFor } from "./data";
export { adminType } from "./types";

let registered = false;

/** Registers `admin`. Call before `mountApp`. */
export function registerAdminTypes(): void {
  if (registered) return;
  registerType(adminType());
  registered = true;
}
